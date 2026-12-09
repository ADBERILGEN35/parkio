package com.parkio.user.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.UUID;
import org.flywaydb.core.Flyway;
import org.flywaydb.core.api.MigrationVersion;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

/**
 * {@code V25__replace_email_derived_display_names.sql}: a display name that is exactly what registration used
 * to derive from the row's own e-mail address (its local part, cut to 50 characters, or "user" when shorter
 * than 2) becomes the neutral name new accounts get. Every other name stays. Real PostgreSQL and the real
 * Flyway migrations: migrated to V24, seeded, then migrated on.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
class DefaultDisplayNameBackfillPostgresIT {

    private static final String MIGRATION = "db/migration/V25__replace_email_derived_display_names.sql";

    @Container
    static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>("postgres:16-alpine");

    @Test
    void replacesOnlyNamesDerivedFromTheRowsOwnEmail() throws Exception {
        flyway(MigrationVersion.fromVersion("24")).migrate();
        String longLocal = "a".repeat(60);
        try (Connection connection = connect()) {
            profile(connection, 1, "ayse.yilmaz@example.test", "ayse.yilmaz", "tr");
            profile(connection, 2, "mehmet@example.test", "Mehmet K.", "tr");
            profile(connection, 3, "a@example.test", "user", "en");
            profile(connection, 4, null, "user", "tr");
            profile(connection, 5, longLocal + "@example.test", "a".repeat(50), "tr");
            profile(connection, 6, "bob@example.test", "user", "tr");
            profile(connection, 7, "zeynep@example.test", "ayse.yilmaz", "tr");
        }

        flyway(MigrationVersion.LATEST).migrate();

        assertThat(displayName(1)).isEqualTo("Sürücü 0A00");
        assertThat(displayName(2)).isEqualTo("Mehmet K.");
        assertThat(displayName(3)).isEqualTo("Driver 0A00");
        assertThat(displayName(4)).as("no e-mail address").isEqualTo("user");
        assertThat(displayName(5)).isEqualTo("Sürücü 0A00");
        assertThat(displayName(6)).as("typed, not derived from this e-mail").isEqualTo("user");
        assertThat(displayName(7)).as("another row's derived name").isEqualTo("ayse.yilmaz");
        assertThat(changedRows()).isEqualTo(3);

        // Running the statement again changes nothing.
        try (Connection connection = connect(); Statement statement = connection.createStatement()) {
            assertThat(statement.executeUpdate(migrationSql())).isZero();
        }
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

    /** Auth user ids start with 0a00 so the expected neutral suffix is the same for every row. */
    private static UUID authUserId(int n) {
        return UUID.fromString("0a000000-0000-4000-8000-0000000000a" + n);
    }

    private static UUID profileId(int n) {
        return UUID.fromString("00000000-0000-4000-8000-0000000000b" + n);
    }

    private static void profile(Connection connection, int n, String email, String displayName, String locale)
            throws SQLException {
        try (PreparedStatement profile = connection.prepareStatement(
                "INSERT INTO user_profiles (id, auth_user_id, email, display_name, status) VALUES (?, ?, ?, ?, 'ACTIVE')")) {
            profile.setObject(1, profileId(n));
            profile.setObject(2, authUserId(n));
            profile.setString(3, email);
            profile.setString(4, displayName);
            profile.executeUpdate();
        }
        try (PreparedStatement preference = connection.prepareStatement(
                "INSERT INTO user_preferences (id, user_profile_id, preferred_locale) VALUES (?, ?, ?)")) {
            preference.setObject(1, UUID.fromString("00000000-0000-4000-8000-0000000000c" + n));
            preference.setObject(2, profileId(n));
            preference.setString(3, locale);
            preference.executeUpdate();
        }
    }

    private static String displayName(int n) throws SQLException {
        try (Connection connection = connect();
             PreparedStatement query = connection.prepareStatement(
                     "SELECT display_name FROM user_profiles WHERE id = ?")) {
            query.setObject(1, profileId(n));
            try (ResultSet row = query.executeQuery()) {
                assertThat(row.next()).isTrue();
                return row.getString(1);
            }
        }
    }

    private static int changedRows() throws SQLException {
        try (Connection connection = connect(); Statement statement = connection.createStatement();
             ResultSet row = statement.executeQuery(
                     "SELECT count(*) FROM user_profiles WHERE display_name LIKE 'Sürücü %' OR display_name LIKE 'Driver %'")) {
            row.next();
            return row.getInt(1);
        }
    }

    private static String migrationSql() throws Exception {
        try (InputStream in = DefaultDisplayNameBackfillPostgresIT.class.getClassLoader().getResourceAsStream(MIGRATION)) {
            assertThat(in).as(MIGRATION).isNotNull();
            return new String(in.readAllBytes(), StandardCharsets.UTF_8);
        }
    }
}
