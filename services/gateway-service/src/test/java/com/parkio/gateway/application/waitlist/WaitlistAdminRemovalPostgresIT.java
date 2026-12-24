package com.parkio.gateway.application.waitlist;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.gateway.infrastructure.persistence.waitlist.JdbcWaitlistAdminActionRepository;
import com.parkio.gateway.infrastructure.persistence.waitlist.JdbcWaitlistInterestRepository;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.jdbc.support.JdbcTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/**
 * Taking an entry off the waiting list on the real schema (PG-20): two administrators, or an administrator
 * and the person's own link, at the same moment remove it once, and the audit row names who did.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
class WaitlistAdminRemovalPostgresIT {

    private static final Instant NOW = Instant.parse("2026-12-24T09:00:00Z");
    private static final String EMAIL = "removal-race@parkio.dev";
    private static final String CURRENT_SECRET = "test-only-waitlist-hash-secret-0123456789";
    private static final String PREVIOUS_SECRET = "test-only-waitlist-previous-secret-012345";
    private static final String TOKEN_SECRET = "test-only-waitlist-token-secret-012345678";

    @Container
    static final PostgreSQLContainer<?> POSTGRES =
            new PostgreSQLContainer<>(DockerImageName.parse("postgres:16-alpine"))
                    .withDatabaseName("parkio_gateway")
                    .withUsername("parkio_gateway")
                    .withPassword("parkio_gateway");

    private static JdbcTemplate jdbc;
    private static JdbcWaitlistInterestRepository repository;
    private static WaitlistHasher hasher;
    private static WaitlistAdminRemovalService service;

    @BeforeAll
    static void migrate() {
        DriverManagerDataSource dataSource = new DriverManagerDataSource(
                POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword());
        Flyway.configure().dataSource(dataSource).locations("classpath:db/migration").load().migrate();
        jdbc = new JdbcTemplate(dataSource);
        repository = new JdbcWaitlistInterestRepository(jdbc);
        hasher = hasher(PREVIOUS_SECRET);
        service = new WaitlistAdminRemovalService(
                repository,
                new JdbcWaitlistAdminActionRepository(jdbc),
                hasher,
                new TransactionTemplate(new JdbcTransactionManager(dataSource)),
                Clock.fixed(NOW, ZoneOffset.UTC));
    }

    @BeforeEach
    void clear() {
        jdbc.update("DELETE FROM waitlist_interest");
        jdbc.update("DELETE FROM waitlist_admin_actions");
    }

    @Test
    void twoAdministratorsAtTheSameMomentTakeAnEntryOffOnce() throws Exception {
        for (int round = 0; round < 10; round++) {
            clear();
            UUID entry = insertConfirmed(hasher.hash(EMAIL), "own-link");
            UUID first = UUID.randomUUID();
            UUID second = UUID.randomUUID();

            List<Boolean> removed = together(() -> removes(entry, first), () -> removes(entry, second));

            assertThat(removed).containsExactlyInAnyOrder(true, false);
            assertThat(auditRows()).singleElement().satisfies(row -> {
                assertThat(row.get("actor_user_id")).isEqualTo(removed.getFirst() ? first : second);
                assertThat(row.get("interest_id")).isEqualTo(entry);
                assertThat(row.get("occurred_at")).isEqualTo(Timestamp.from(NOW));
            });
        }
    }

    @Test
    void anAuditRowExistsOnlyWhenTheAdministratorWasFasterThanThePersonsOwnLink() throws Exception {
        for (int round = 0; round < 10; round++) {
            clear();
            UUID entry = insertConfirmed(hasher.hash(EMAIL), "own-link");

            List<Boolean> removed = together(
                    () -> removes(entry, UUID.randomUUID()),
                    () -> repository.withdrawByTokenHash(hasher.hashToken("own-link"), NOW));

            assertThat(removed).containsExactlyInAnyOrder(true, false);
            assertThat(auditRows()).hasSize(removed.getFirst() ? 1 : 0);
            assertThat(jdbc.queryForMap("SELECT status, full_name, email FROM waitlist_interest"))
                    .containsEntry("status", "WITHDRAWN")
                    .containsEntry("full_name", null)
                    .containsEntry("email", "withdrawn-" + entry.toString().replace("-", "") + "@invalid.local");
        }
    }

    @Test
    void anEntryStoredUnderThePreviousHashSecretIsFoundAndNotChanged() {
        String previousHash = hasher(null, PREVIOUS_SECRET).hash(EMAIL);
        UUID entry = insertConfirmed(previousHash, "own-link");
        Map<String, Object> before = jdbc.queryForMap("SELECT * FROM waitlist_interest");

        assertThat(service.findByAddress(" Removal-Race@Parkio.DEV ", UUID.randomUUID()).block())
                .hasValueSatisfying(found -> {
                    assertThat(found.id()).isEqualTo(entry);
                    assertThat(found.email()).isEqualTo(EMAIL);
                });

        assertThat(jdbc.queryForMap("SELECT * FROM waitlist_interest")).isEqualTo(before);
        assertThat(auditRows()).isEmpty();
    }

    private static boolean removes(UUID entry, UUID administrator) {
        try {
            service.withdraw(entry, administrator, "c".repeat(64)).block();
            return true;
        } catch (WaitlistEntryAlreadyWithdrawnException alreadyGone) {
            return false;
        }
    }

    /** What each of the two answered, in the order given. */
    private static List<Boolean> together(Callable<Boolean> one, Callable<Boolean> other) throws Exception {
        CyclicBarrier start = new CyclicBarrier(2);
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            Future<Boolean> first = pool.submit(() -> {
                start.await(15, TimeUnit.SECONDS);
                return one.call();
            });
            Future<Boolean> second = pool.submit(() -> {
                start.await(15, TimeUnit.SECONDS);
                return other.call();
            });
            return List.of(first.get(30, TimeUnit.SECONDS), second.get(30, TimeUnit.SECONDS));
        } finally {
            pool.shutdownNow();
        }
    }

    private static List<Map<String, Object>> auditRows() {
        return jdbc.queryForList("SELECT * FROM waitlist_admin_actions");
    }

    private static UUID insertConfirmed(String emailHash, String withdrawToken) {
        UUID id = UUID.randomUUID();
        Timestamp created = Timestamp.from(NOW.minusSeconds(3600));
        jdbc.update("""
                INSERT INTO waitlist_interest (id, email, email_hash, consent_timestamp, consent_text_version,
                                               full_name, source, locale, status, withdraw_token_hash, ip_hash,
                                               user_agent_hash, created_at, confirmed_at)
                VALUES (?, ?, ?, ?, 'waitlist-consent-v1', 'Synthetic Tester', 'parkio.dev-landing', 'en',
                        'CONFIRMED', ?, 'ip', 'agent', ?, ?)
                """, id, EMAIL, emailHash, created, hasher.hashToken(withdrawToken), created, created);
        return id;
    }

    private static WaitlistHasher hasher(String previousSecret) {
        return hasher(previousSecret, CURRENT_SECRET);
    }

    private static WaitlistHasher hasher(String previousSecret, String currentSecret) {
        WaitlistProperties properties = new WaitlistProperties();
        properties.setHashSecret(currentSecret);
        properties.setHashSecretPrevious(previousSecret == null ? "" : previousSecret);
        properties.setHashTokenSecret(TOKEN_SECRET);
        return new WaitlistHasher(properties);
    }
}
