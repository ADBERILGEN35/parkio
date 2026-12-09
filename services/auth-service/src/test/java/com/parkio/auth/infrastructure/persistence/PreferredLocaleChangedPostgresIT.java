package com.parkio.auth.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.auth.application.AuthApplicationService;
import com.parkio.auth.application.event.PreferredLocaleChangedEvent;
import com.parkio.auth.application.port.AuthUserRepository;
import com.parkio.auth.domain.AuthUser;
import com.parkio.auth.domain.AuthUserStatus;
import com.parkio.auth.domain.EmailLocale;
import com.parkio.auth.domain.Role;
import com.parkio.auth.domain.RoleName;
import com.parkio.auth.infrastructure.persistence.jpa.RoleJpaRepository;
import java.time.Instant;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/** user-service's PreferredLocaleChanged applied to auth_users.preferred_locale, on PostgreSQL. */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest
class PreferredLocaleChangedPostgresIT {

    private static final Instant T0 = Instant.parse("2026-12-09T09:00:00Z");

    @Container
    static final PostgreSQLContainer<?> POSTGRES =
            new PostgreSQLContainer<>(DockerImageName.parse("postgres:16-alpine"))
                    .withDatabaseName("parkio_auth_preferred_locale_it")
                    .withUsername("parkio")
                    .withPassword("parkio");

    @DynamicPropertySource
    static void configureDatabase(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        registry.add("spring.datasource.username", POSTGRES::getUsername);
        registry.add("spring.datasource.password", POSTGRES::getPassword);
        registry.add("spring.datasource.driver-class-name", POSTGRES::getDriverClassName);
        registry.add("spring.jpa.hibernate.ddl-auto", () -> "validate");
        registry.add("spring.flyway.enabled", () -> "true");
        registry.add("spring.kafka.listener.auto-startup", () -> "false");
        registry.add("parkio.kafka.provision-topics", () -> "false");
        registry.add("parkio.kafka.relay.enabled", () -> "false");
        registry.add("parkio.lifecycle.retention.outbox-enabled", () -> "false");
        registry.add("parkio.lifecycle.retention.inbox-enabled", () -> "false");
        registry.add("management.tracing.export.enabled", () -> "false");
    }

    @Autowired private AuthApplicationService auth;
    @Autowired private AuthUserRepository users;
    @Autowired private RoleJpaRepository roles;
    @Autowired private JdbcTemplate jdbc;

    @Test
    void aNewLanguageIsAppliedAndTheRowVersionMovesOn() {
        UUID user = seed();
        long version = version(user);

        auth.handlePreferredLocaleChanged(event(user, "en", T0));

        assertThat(users.findById(user).orElseThrow().preferredLocale()).isEqualTo(EmailLocale.EN);
        assertThat(version(user)).isEqualTo(version + 1);
    }

    /** Partition order is best effort: an older change that arrives later does not win. */
    @Test
    void anOlderChangeArrivingLaterIsIgnored() {
        UUID user = seed();
        auth.handlePreferredLocaleChanged(event(user, "en", T0.plusSeconds(60)));

        auth.handlePreferredLocaleChanged(event(user, "tr", T0));

        assertThat(users.findById(user).orElseThrow().preferredLocale()).isEqualTo(EmailLocale.EN);
    }

    /** Kafka keeps one user's records in order on the authUserId key: of two changes at the same time, the later one wins. */
    @Test
    void ofTwoChangesWithTheSameTimeTheLaterArrivalWins() {
        UUID user = seed();
        auth.handlePreferredLocaleChanged(event(user, "en", T0));

        auth.handlePreferredLocaleChanged(event(user, "tr", T0));

        assertThat(users.findById(user).orElseThrow().preferredLocale()).isEqualTo(EmailLocale.TR);
    }

    @Test
    void theSameEventTwiceIsAppliedOnce() {
        UUID user = seed();
        PreferredLocaleChangedEvent event = event(user, "en", T0);
        auth.handlePreferredLocaleChanged(event);
        // Back to the state before it, so only the inbox can keep the redelivery out.
        jdbc.update("UPDATE auth_users SET preferred_locale = 'tr', preferred_locale_changed_at = NULL WHERE id = ?",
                user);
        long version = version(user);

        auth.handlePreferredLocaleChanged(event);

        assertThat(users.findById(user).orElseThrow().preferredLocale()).isEqualTo(EmailLocale.TR);
        assertThat(version(user)).isEqualTo(version);
    }

    @Test
    void aLanguageAuthServiceDoesNotSupportIsIgnored() {
        UUID user = seed();
        auth.handlePreferredLocaleChanged(event(user, "en", T0));

        auth.handlePreferredLocaleChanged(event(user, "de", T0.plusSeconds(60)));

        assertThat(users.findById(user).orElseThrow().preferredLocale()).isEqualTo(EmailLocale.EN);
    }

    @Test
    void anUnknownAccountIsIgnored() {
        UUID unknown = UUID.randomUUID();

        auth.handlePreferredLocaleChanged(event(unknown, "en", T0));

        assertThat(users.findById(unknown)).isEmpty();
    }

    @Test
    void anErasedAccountOrOneBeingErasedIsLeftAsItIs() {
        for (String status : new String[] {"ERASURE_IN_PROGRESS", "ERASED"}) {
            UUID user = seed();
            jdbc.update("UPDATE auth_users SET status = ? WHERE id = ?", status, user);
            long version = version(user);

            auth.handlePreferredLocaleChanged(event(user, "en", T0));

            assertThat(jdbc.queryForObject("SELECT preferred_locale FROM auth_users WHERE id = ?", String.class,
                    user)).isEqualTo("tr");
            assertThat(version(user)).isEqualTo(version);
        }
    }

    private PreferredLocaleChangedEvent event(UUID user, String locale, Instant occurredAt) {
        return new PreferredLocaleChangedEvent(UUID.randomUUID(), user, locale, occurredAt);
    }

    private long version(UUID user) {
        return jdbc.queryForObject("SELECT version FROM auth_users WHERE id = ?", Long.class, user);
    }

    private UUID seed() {
        Role role = roles.findByName(RoleName.USER).map(entity -> new Role(entity.getId(), entity.getName()))
                .orElseThrow();
        AuthUser user = new AuthUser(UUID.randomUUID(), "locale-" + UUID.randomUUID() + "@example.test",
                "synthetic-password-hash", AuthUserStatus.ACTIVE, null, Set.of(role), Instant.now(), null);
        users.save(user);
        return user.id();
    }
}
