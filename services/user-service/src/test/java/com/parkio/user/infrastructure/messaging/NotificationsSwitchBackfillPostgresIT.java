package com.parkio.user.infrastructure.messaging;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.UUID;
import org.flywaydb.core.Flyway;
import org.flywaydb.core.api.MigrationVersion;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

/**
 * #666: the one-time backfill ({@code V22__backfill_notifications_switch_off.sql}) queues a
 * {@code NotificationsSwitchChanged} off event for each user who turned the switch off before the
 * release, so notification-service stops their pushes from the first deploy. Real PostgreSQL and the
 * real Flyway migrations: migrated to V21, seeded, then migrated on.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
class NotificationsSwitchBackfillPostgresIT {

    @Container
    static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>("postgres:16-alpine");

    private static final UUID SWITCHED_OFF = UUID.fromString("00000000-0000-4000-8000-0000000000a1");
    private static final UUID SWITCHED_ON = UUID.fromString("00000000-0000-4000-8000-0000000000a2");
    private static final UUID ERASED = UUID.fromString("00000000-0000-4000-8000-0000000000a3");

    private final ObjectMapper objectMapper = new ObjectMapper();

    @Test
    void queuesOneOffEventForEachSwitchedOffUserWhoIsNotErased() throws Exception {
        flyway(MigrationVersion.fromVersion("21")).migrate();
        try (Connection connection = connect()) {
            profileWithSwitch(connection, SWITCHED_OFF, 1, false);
            profileWithSwitch(connection, SWITCHED_ON, 2, true);
            profileWithSwitch(connection, ERASED, 3, false);
            try (PreparedStatement tombstone = connection.prepareStatement(
                    "INSERT INTO erased_user_tombstones (auth_user_id, erased_at) VALUES (?, now())")) {
                tombstone.setObject(1, ERASED);
                tombstone.executeUpdate();
            }
        }

        flyway(MigrationVersion.LATEST).migrate();

        JsonNode fixture = objectMapper.readTree(NotificationsSwitchEventContractTest.sharedFixture().toFile());
        try (Connection connection = connect();
             PreparedStatement select = connection.prepareStatement(
                     "SELECT aggregate_type, aggregate_id, event_type, event_id, payload, occurred_at, published"
                             + " FROM outbox_events");
             ResultSet rows = select.executeQuery()) {
            assertThat(rows.next()).isTrue();
            assertThat(rows.getString("aggregate_type")).isEqualTo("UserPreference");
            assertThat(rows.getObject("aggregate_id", UUID.class)).isEqualTo(SWITCHED_OFF);
            assertThat(rows.getString("event_type")).isEqualTo("NotificationsSwitchChanged");
            assertThat(rows.getBoolean("published")).isFalse();
            JsonNode payload = objectMapper.readTree(rows.getString("payload"));
            NotificationsSwitchEventContractTest.assertSameShape(payload, fixture);
            assertThat(payload.get("eventId").asText()).isEqualTo(rows.getObject("event_id", UUID.class).toString());
            assertThat(payload.get("authUserId").asText()).isEqualTo(SWITCHED_OFF.toString());
            assertThat(payload.get("notificationsEnabled").asBoolean()).isFalse();
            assertThat(Instant.parse(payload.get("occurredAt").asText()))
                    .isEqualTo(rows.getObject("occurred_at", OffsetDateTime.class).toInstant());
            assertThat(rows.next()).as("no event for a user with the switch on, or an erased one").isFalse();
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

    private static void profileWithSwitch(Connection connection, UUID authUserId, int n, boolean enabled)
            throws SQLException {
        UUID profileId = UUID.fromString("00000000-0000-4000-8000-0000000000b" + n);
        try (PreparedStatement profile = connection.prepareStatement(
                "INSERT INTO user_profiles (id, auth_user_id, display_name, status) VALUES (?, ?, ?, 'ACTIVE')")) {
            profile.setObject(1, profileId);
            profile.setObject(2, authUserId);
            profile.setString(3, "User " + n);
            profile.executeUpdate();
        }
        try (PreparedStatement preference = connection.prepareStatement(
                "INSERT INTO user_preferences (id, user_profile_id, notifications_enabled) VALUES (?, ?, ?)")) {
            preference.setObject(1, UUID.fromString("00000000-0000-4000-8000-0000000000c" + n));
            preference.setObject(2, profileId);
            preference.setBoolean(3, enabled);
            preference.executeUpdate();
        }
    }
}
