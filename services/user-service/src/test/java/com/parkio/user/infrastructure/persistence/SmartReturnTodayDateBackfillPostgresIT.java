package com.parkio.user.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;

import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Instant;
import java.time.LocalDate;
import java.util.UUID;
import org.flywaydb.core.Flyway;
import org.flywaydb.core.api.MigrationVersion;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

/**
 * #717: {@code V23__add_smart_return_today_date.sql} gives each plan made before the column existed the
 * local day (Europe/Istanbul, UTC+3) of its return, so a plan made on release day keeps its return check.
 * Answers without a time stay undated and count as not answered. Real PostgreSQL and the real Flyway
 * migrations: migrated to V22, seeded, then migrated on.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
class SmartReturnTodayDateBackfillPostgresIT {

    @Container
    static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>("postgres:16-alpine");

    @Test
    void datesEachPlanByTheLocalDayOfItsReturnAndLeavesOtherAnswersUndated() throws Exception {
        flyway(MigrationVersion.fromVersion("22")).migrate();
        try (Connection connection = connect()) {
            // 00:30 on the 30th in Istanbul.
            preference(connection, 1, "LEFT_BY_CAR", Instant.parse("2026-11-29T21:30:00Z"));
            // 23:59:59 on the 29th in Istanbul.
            preference(connection, 2, "LEFT_BY_CAR", Instant.parse("2026-11-29T20:59:59Z"));
            preference(connection, 3, "NOT_BY_CAR", null);
            preference(connection, 4, "UNKNOWN", null);
        }

        flyway(MigrationVersion.LATEST).migrate();

        assertThat(todayDate(1)).isEqualTo(LocalDate.of(2026, 11, 30));
        assertThat(todayDate(2)).isEqualTo(LocalDate.of(2026, 11, 29));
        assertThat(todayDate(3)).isNull();
        assertThat(todayDate(4)).isNull();
    }

    private static Flyway flyway(MigrationVersion target) {
        return Flyway.configure()
                .dataSource(POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword())
                .locations("classpath:db/migration")
                .target(target)
                .load();
    }

    private static Connection connect() throws SQLException {
        return DriverManager.getConnection(POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword());
    }

    private static UUID preferenceId(int n) {
        return UUID.fromString("00000000-0000-4000-8000-0000000000c" + n);
    }

    private static void preference(Connection connection, int n, String status, Instant expectedReturnAt)
            throws SQLException {
        UUID profileId = UUID.fromString("00000000-0000-4000-8000-0000000000b" + n);
        try (PreparedStatement profile = connection.prepareStatement(
                "INSERT INTO user_profiles (id, auth_user_id, display_name, status) VALUES (?, ?, ?, 'ACTIVE')")) {
            profile.setObject(1, profileId);
            profile.setObject(2, UUID.fromString("00000000-0000-4000-8000-0000000000a" + n));
            profile.setString(3, "User " + n);
            profile.executeUpdate();
        }
        try (PreparedStatement preference = connection.prepareStatement(
                "INSERT INTO user_preferences (id, user_profile_id, smart_return_today_status, today_expected_return_at)"
                        + " VALUES (?, ?, ?, ?)")) {
            preference.setObject(1, preferenceId(n));
            preference.setObject(2, profileId);
            preference.setString(3, status);
            preference.setTimestamp(4, expectedReturnAt == null ? null : Timestamp.from(expectedReturnAt));
            preference.executeUpdate();
        }
    }

    private static LocalDate todayDate(int n) throws SQLException {
        try (Connection connection = connect();
             PreparedStatement select = connection.prepareStatement(
                     "SELECT smart_return_today_date FROM user_preferences WHERE id = ?")) {
            select.setObject(1, preferenceId(n));
            try (ResultSet row = select.executeQuery()) {
                assertThat(row.next()).isTrue();
                return row.getObject(1, LocalDate.class);
            }
        }
    }
}
