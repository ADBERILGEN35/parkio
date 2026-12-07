package com.parkio.parking.infrastructure.idempotency;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.parking.testsupport.PostgisTestImages;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.transaction.support.TransactionTemplate;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

/** Expired idempotency records, with the response they store, are deleted on real PostgreSQL. */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
class IdempotencyRecordCleanupPostgresIT {

    private static final Instant NOW = Instant.parse("2026-12-08T12:00:00Z");
    private static final Duration TTL = Duration.ofHours(24);

    @Container
    static final PostgreSQLContainer<?> POSTGRES =
            new PostgreSQLContainer<>(PostgisTestImages.dockerImageName())
                    .withDatabaseName("parkio_parking_idempotency_it")
                    .withUsername("parkio")
                    .withPassword("parkio");

    private static DriverManagerDataSource dataSource;
    private static JdbcTemplate jdbc;

    private final UUID user = UUID.randomUUID();
    private final AtomicInteger calls = new AtomicInteger();

    @BeforeAll
    static void migrateSchema() {
        dataSource = new DriverManagerDataSource(
                POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword());
        Flyway.configure().dataSource(dataSource).load().migrate();
        jdbc = new JdbcTemplate(dataSource);
    }

    @BeforeEach
    void clear() {
        jdbc.update("DELETE FROM idempotency_records");
    }

    @Test
    void deletesExpiredRecordsAndKeepsLiveOnes() {
        insert(NOW.minus(Duration.ofDays(80)));
        insert(NOW);
        UUID live = insert(NOW.plusSeconds(1));

        assertThat(service(jdbc, NOW).deleteExpired()).isEqualTo(2);

        assertThat(ids()).containsExactly(live);
    }

    @Test
    void drainsABacklogLargerThanOneBatch() {
        jdbc.update("""
                INSERT INTO idempotency_records (
                    id, user_id, http_method, operation_path, idempotency_key,
                    request_fingerprint, status, created_at, expires_at)
                SELECT gen_random_uuid(), ?, 'POST', '/p', 'key-' || n, 'f', 'COMPLETED', ?, ?
                  FROM generate_series(1, 2500) n
                """, user, Timestamp.from(NOW.minus(TTL)), Timestamp.from(NOW));

        assertThat(service(jdbc, NOW).deleteExpired()).isEqualTo(2500);

        assertThat(ids()).isEmpty();
    }

    @Test
    @Timeout(20)
    void skipsALockedRecordInsteadOfWaitingForIt() {
        UUID locked = insert(NOW.minus(Duration.ofDays(2)));
        insert(NOW.minus(Duration.ofDays(1)));
        DriverManagerDataSource other = new DriverManagerDataSource(
                POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword());

        new TransactionTemplate(new DataSourceTransactionManager(dataSource)).executeWithoutResult(tx -> {
            jdbc.queryForList("SELECT id FROM idempotency_records WHERE id = ? FOR UPDATE", locked);
            assertThat(service(new JdbcTemplate(other), NOW).deleteExpired()).isEqualTo(1);
        });

        assertThat(ids()).containsExactly(locked);
    }

    @Test
    void replaysALiveResponseAndRunsTheRequestAgainOnceItExpired() {
        assertThat(execute(jdbc, NOW)).isEqualTo("response-1");
        assertThat(execute(jdbc, NOW.plus(TTL).minusSeconds(1))).isEqualTo("response-1");
        assertThat(execute(jdbc, NOW.plus(TTL))).isEqualTo("response-2");
    }

    @Test
    void aRecordDeletedBetweenTheClaimAndTheReadRunsTheRequestAgain() {
        execute(jdbc, NOW);
        Instant later = NOW.plus(TTL);
        JdbcTemplate sweptBeforeRead = new JdbcTemplate(dataSource) {
            @Override
            public <T> List<T> query(String sql, RowMapper<T> mapper, Object... args) {
                service(jdbc, later).deleteExpired();
                return super.query(sql, mapper, args);
            }
        };

        assertThat(execute(sweptBeforeRead, later)).isEqualTo("response-2");
        assertThat(ids()).hasSize(1);
    }

    @Test
    void aRecordDeletedAfterTheReadIsNotReplayed() {
        execute(jdbc, NOW);
        Instant later = NOW.plus(TTL);
        JdbcTemplate sweptAfterRead = new JdbcTemplate(dataSource) {
            @Override
            public <T> List<T> query(String sql, RowMapper<T> mapper, Object... args) {
                List<T> found = super.query(sql, mapper, args);
                service(jdbc, later).deleteExpired();
                return found;
            }
        };

        assertThat(execute(sweptAfterRead, later)).isEqualTo("response-2");
        assertThat(ids()).hasSize(1);
    }

    private String execute(JdbcTemplate template, Instant now) {
        return service(template, now).execute(user, "POST", "/p", "key-12345678", "f", String.class,
                () -> IdempotentResponse.first(201, "response-" + calls.incrementAndGet())).body();
    }

    private static IdempotencyService service(JdbcTemplate template, Instant now) {
        return new IdempotencyService(template, new ObjectMapper(), Clock.fixed(now, ZoneOffset.UTC), TTL);
    }

    private UUID insert(Instant expiresAt) {
        UUID id = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO idempotency_records (
                    id, user_id, http_method, operation_path, idempotency_key, request_fingerprint,
                    status, response_status, response_body, created_at, expires_at)
                VALUES (?, ?, 'POST', '/p', ?, 'f', 'COMPLETED', 201, '{}', ?, ?)
                """, id, user, id.toString(), Timestamp.from(expiresAt.minus(TTL)), Timestamp.from(expiresAt));
        return id;
    }

    private static List<UUID> ids() {
        return jdbc.queryForList("SELECT id FROM idempotency_records", UUID.class);
    }
}
