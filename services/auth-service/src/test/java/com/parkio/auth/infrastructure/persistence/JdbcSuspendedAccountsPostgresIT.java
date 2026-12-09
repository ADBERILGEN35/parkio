package com.parkio.auth.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.auth.application.port.SuspendedAccounts.SuspendedAccount;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.UUID;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
class JdbcSuspendedAccountsPostgresIT {

    @Container
    static final PostgreSQLContainer<?> POSTGRES =
            new PostgreSQLContainer<>(DockerImageName.parse("postgres:16-alpine"))
                    .withDatabaseName("parkio_auth_suspended_accounts_it")
                    .withUsername("parkio")
                    .withPassword("parkio");

    private static JdbcTemplate jdbc;

    @BeforeAll
    static void migrateSchema() {
        DriverManagerDataSource dataSource = new DriverManagerDataSource(
                POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword());
        Flyway.configure().dataSource(dataSource).load().migrate();
        jdbc = new JdbcTemplate(dataSource);
    }

    @Test
    void onlySuspendedAccountsAreListedInIdOrderWithTheirStatusTime() {
        Instant changedAt = Instant.parse("2026-11-01T08:00:00Z");
        UUID low = new UUID(0L, 1L);
        UUID high = new UUID(0L, 3L);
        insert(high, "SUSPENDED", changedAt);
        insert(low, "SUSPENDED", null);
        insert(new UUID(0L, 2L), "ACTIVE", changedAt);
        JdbcSuspendedAccounts accounts = new JdbcSuspendedAccounts(jdbc);

        assertThat(accounts.pageAfter(null, 10))
                .containsExactly(new SuspendedAccount(low, null), new SuspendedAccount(high, changedAt));
        assertThat(accounts.pageAfter(low, 10)).containsExactly(new SuspendedAccount(high, changedAt));
        assertThat(accounts.pageAfter(null, 1)).containsExactly(new SuspendedAccount(low, null));

        UUID eventId = UUID.randomUUID();
        assertThat(accounts.alreadyHandled(eventId)).isFalse();
        jdbc.update("INSERT INTO inbox_events (id, event_type) VALUES (?, 'UserSuspended')", eventId);
        assertThat(accounts.alreadyHandled(eventId)).isTrue();
    }

    private static void insert(UUID id, String status, Instant changedAt) {
        jdbc.update("INSERT INTO auth_users (id, email, password_hash, status, status_changed_at) "
                        + "VALUES (?, ?, 'synthetic-hash', ?, ?)",
                id, "suspended-" + id + "@example.test", status,
                changedAt == null ? null : Timestamp.from(changedAt));
    }
}
