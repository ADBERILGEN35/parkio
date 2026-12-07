package com.parkio.user.infrastructure.messaging;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

/**
 * #721: {@code scripts/notifications-switch-resync.sh}, run as an operator runs it, against real PostgreSQL
 * with the real migrations. It queues one {@code NotificationsSwitchChanged} event with the current switch,
 * for every user who is not erased or for one user, in user-service's outbox, with one audit row each. The
 * payload has the shape of the shared fixture that notification-service's consumer test reads. The script
 * reaches the database as it does on a host, with {@code docker exec} into the PostgreSQL container: here
 * the test's container.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
class NotificationsSwitchResyncPostgresIT {

    @Container
    static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>("postgres:16-alpine");

    static final String SCRIPT = "scripts/notifications-switch-resync.sh";

    private static final UUID SWITCHED_OFF = UUID.fromString("00000000-0000-4000-8000-0000000000a1");
    private static final UUID SWITCHED_ON = UUID.fromString("00000000-0000-4000-8000-0000000000a2");
    private static final UUID ERASED = UUID.fromString("00000000-0000-4000-8000-0000000000a3");
    private static final String OPERATOR = "it-operator";
    private static final String REASON = "synthetic check";

    private final ObjectMapper objectMapper = new ObjectMapper();

    @BeforeAll
    static void migrateAndSeed() throws SQLException {
        Flyway.configure()
                .dataSource(POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword())
                .locations("classpath:db/migration")
                .load()
                .migrate();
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
    }

    @BeforeEach
    void emptyOutboxAndSeededSwitches() throws SQLException {
        try (Connection connection = connect(); Statement statement = connection.createStatement()) {
            statement.executeUpdate("DELETE FROM outbox_recovery_audit");
            statement.executeUpdate("DELETE FROM outbox_events");
        }
        turnSwitch(SWITCHED_ON, true);
    }

    @Test
    void queuesTheCurrentSwitchOfEveryUserWhoIsNotErased() throws Exception {
        Run run = script(Map.of("PARKIO_OPERATOR", OPERATOR), "queue", "--all-users", "--reason", REASON, "--yes");

        assertThat(run.exit()).as(run.output()).isZero();
        assertThat(run.output()).contains("queued 2 event(s), 1 with the switch off");
        Map<UUID, JsonNode> queued = queuedEvents();
        assertThat(queued.keySet()).containsExactlyInAnyOrder(SWITCHED_OFF, SWITCHED_ON);
        assertThat(queued.get(SWITCHED_OFF).get("notificationsEnabled").asBoolean()).isFalse();
        assertThat(queued.get(SWITCHED_ON).get("notificationsEnabled").asBoolean()).isTrue();
        assertThat(auditedEvents()).isEqualTo(2);
    }

    /** Every user is queued in batches, each its own transaction, all with the run's one event time. */
    @Test
    void queuesAllUsersInBatchesThatEachCommit() throws Exception {
        Run run = script(Map.of("PARKIO_OPERATOR", OPERATOR),
                "queue", "--all-users", "--batch-size", "1", "--pause-seconds", "0", "--reason", REASON, "--yes");

        assertThat(run.exit()).as(run.output()).isZero();
        assertThat(run.output()).contains("queued 2 event(s), 1 with the switch off, in 2 batch(es)");
        Map<UUID, JsonNode> queued = queuedEvents();
        assertThat(queued.keySet()).containsExactlyInAnyOrder(SWITCHED_OFF, SWITCHED_ON);
        assertThat(queued.values()).extracting(event -> event.get("occurredAt").asText())
                .containsOnly(queued.get(SWITCHED_OFF).get("occurredAt").asText());
        assertThat(transactions()).isEqualTo(2);
        assertThat(auditedEvents()).isEqualTo(2);
    }

    @Test
    void refusesABatchSizeOrAPauseOutOfRange() {
        for (List<String> option : List.of(
                List.of("--batch-size", "0"), List.of("--batch-size", "5001"),
                List.of("--pause-seconds", "61"), List.of("--pause-seconds", "x"))) {
            List<String> args = new ArrayList<>(List.of("preview", "--all-users"));
            args.addAll(option);
            Run run = script(Map.of(), args.toArray(String[]::new));
            assertThat(run.exit()).as(option + ": " + run.output()).isEqualTo(2);
            assertThat(run.output()).contains(option.get(0) + " must be an integer");
        }
    }

    @Test
    void queuesOneUser() throws Exception {
        Run run = script(Map.of("PARKIO_OPERATOR", OPERATOR),
                "queue", "--auth-user-id", SWITCHED_OFF.toString(), "--reason", REASON, "--yes");

        assertThat(run.exit()).as(run.output()).isZero();
        Map<UUID, JsonNode> queued = queuedEvents();
        assertThat(queued.keySet()).containsExactly(SWITCHED_OFF);
        assertThat(queued.get(SWITCHED_OFF).get("notificationsEnabled").asBoolean()).isFalse();
        assertThat(auditedEvents()).isEqualTo(1);
    }

    @Test
    void queuesNothingForAnErasedUser() throws Exception {
        Run run = script(Map.of("PARKIO_OPERATOR", OPERATOR),
                "queue", "--auth-user-id", ERASED.toString(), "--reason", REASON, "--yes");

        assertThat(run.exit()).as(run.output()).isZero();
        assertThat(run.output()).contains("note: no event");
        assertThat(queuedEvents()).isEmpty();
        assertThat(auditedEvents()).isZero();
    }

    @Test
    void aPreviewQueuesNothing() throws Exception {
        Run run = script(Map.of(), "preview", "--all-users");

        assertThat(run.exit()).as(run.output()).isZero();
        assertThat(run.output()).contains("preview: 2 event(s) would be queued, 1 with the switch off");
        assertThat(queuedEvents()).isEmpty();
        assertThat(auditedEvents()).isZero();
    }

    @Test
    void queuesNothingWithoutTheOperatorTheReasonAndYes() throws Exception {
        String user = SWITCHED_OFF.toString();
        List<Run> refused = List.of(
                script(Map.of(), "queue", "--auth-user-id", user, "--reason", REASON, "--yes"),
                script(Map.of("PARKIO_OPERATOR", OPERATOR), "queue", "--auth-user-id", user, "--yes"),
                script(Map.of("PARKIO_OPERATOR", OPERATOR), "queue", "--auth-user-id", user, "--reason", REASON));

        for (Run run : refused) {
            assertThat(run.exit()).as(run.output()).isEqualTo(2);
        }
        assertThat(queuedEvents()).isEmpty();
    }

    /**
     * The event time is taken before the wait and the switch is read after it, so a change that commits
     * during the wait is the value queued. Its own event, timestamped later, then agrees with this one.
     */
    @Test
    void aSwitchChangeThatCommitsDuringTheWaitIsTheValueQueued() throws Exception {
        CompletableFuture<Run> running = CompletableFuture.supplyAsync(() -> script(
                Map.of("PARKIO_OPERATOR", OPERATOR, "PARKIO_SWITCH_RESYNC_SETTLE_SECONDS", "5"),
                "queue", "--auth-user-id", SWITCHED_ON.toString(), "--reason", REASON, "--yes"));
        awaitTheWait(running);
        Instant changedAt = turnSwitch(SWITCHED_ON, false);

        Run run = running.get(2, TimeUnit.MINUTES);

        assertThat(run.exit()).as(run.output()).isZero();
        JsonNode queued = queuedEvents().get(SWITCHED_ON);
        assertThat(queued.get("notificationsEnabled").asBoolean()).isFalse();
        assertThat(Instant.parse(queued.get("occurredAt").asText())).isBefore(changedAt);
    }

    /** The queued switch events by user, each checked against its outbox row and the shared fixture. */
    private Map<UUID, JsonNode> queuedEvents() throws Exception {
        JsonNode fixture = objectMapper.readTree(NotificationsSwitchEventContractTest.sharedFixture().toFile());
        Map<UUID, JsonNode> events = new HashMap<>();
        try (Connection connection = connect();
             PreparedStatement select = connection.prepareStatement(
                     "SELECT aggregate_type, aggregate_id, event_type, event_id, payload, occurred_at, published"
                             + " FROM outbox_events");
             ResultSet rows = select.executeQuery()) {
            while (rows.next()) {
                // The relay keys the record by the aggregate id: one user's changes stay in order.
                assertThat(rows.getString("aggregate_type")).isEqualTo("UserPreference");
                assertThat(rows.getString("event_type")).isEqualTo("NotificationsSwitchChanged");
                assertThat(rows.getBoolean("published")).isFalse();
                JsonNode payload = objectMapper.readTree(rows.getString("payload"));
                NotificationsSwitchEventContractTest.assertSameShape(payload, fixture);
                assertThat(payload.get("eventId").asText()).isEqualTo(rows.getObject("event_id", UUID.class).toString());
                UUID user = rows.getObject("aggregate_id", UUID.class);
                assertThat(payload.get("authUserId").asText()).isEqualTo(user.toString());
                assertThat(Instant.parse(payload.get("occurredAt").asText()))
                        .isEqualTo(rows.getObject("occurred_at", OffsetDateTime.class).toInstant());
                assertThat(events.put(user, payload)).as("one event per user").isNull();
            }
        }
        return events;
    }

    /** Audit rows of this command, each naming a queued row, its event, the operator and the reason. */
    private static int auditedEvents() throws SQLException {
        try (Connection connection = connect();
             PreparedStatement select = connection.prepareStatement(
                     "SELECT count(*) FILTER (WHERE audit.action = 'SWITCH_RESYNC' AND audit.operator_id = ?"
                             + " AND audit.reason = ? AND audit.event_id = queued.event_id) AS matching,"
                             + " count(*) AS total"
                             + " FROM outbox_recovery_audit audit"
                             + " LEFT JOIN outbox_events queued ON queued.id = audit.outbox_event_id")) {
            select.setString(1, OPERATOR);
            select.setString(2, REASON);
            try (ResultSet rows = select.executeQuery()) {
                rows.next();
                assertThat(rows.getInt("matching")).isEqualTo(rows.getInt("total"));
                return rows.getInt("total");
            }
        }
    }

    /** The transactions that wrote the queued rows. */
    private static int transactions() throws SQLException {
        try (Connection connection = connect();
             Statement statement = connection.createStatement();
             ResultSet rows = statement.executeQuery("SELECT count(DISTINCT xmin::text) FROM outbox_events")) {
            rows.next();
            return rows.getInt(1);
        }
    }

    /** Waits until the script sleeps between taking the event time and reading the switch. */
    private static void awaitTheWait(CompletableFuture<Run> running) throws Exception {
        long deadline = System.nanoTime() + Duration.ofSeconds(60).toNanos();
        try (Connection connection = connect();
             PreparedStatement sleeping = connection.prepareStatement(
                     "SELECT count(*) FROM pg_stat_activity WHERE pid <> pg_backend_pid()"
                             + " AND state = 'active' AND query LIKE 'SELECT pg_sleep%'")) {
            while (System.nanoTime() < deadline) {
                if (running.isDone()) {
                    throw new AssertionError("the script exited before its wait:\n" + running.join().output());
                }
                try (ResultSet rows = sleeping.executeQuery()) {
                    rows.next();
                    if (rows.getInt(1) == 1) {
                        return;
                    }
                }
                Thread.sleep(50);
            }
        }
        throw new AssertionError("the script did not reach its wait within 60s");
    }

    /** Turns one user's switch, as user-service does, and returns when the change was made. */
    private static Instant turnSwitch(UUID authUserId, boolean enabled) throws SQLException {
        try (Connection connection = connect();
             PreparedStatement update = connection.prepareStatement(
                     "UPDATE user_preferences SET notifications_enabled = ?"
                             + " WHERE user_profile_id = (SELECT id FROM user_profiles WHERE auth_user_id = ?)"
                             + " RETURNING clock_timestamp()")) {
            update.setBoolean(1, enabled);
            update.setObject(2, authUserId);
            try (ResultSet rows = update.executeQuery()) {
                rows.next();
                return rows.getObject(1, OffsetDateTime.class).toInstant();
            }
        }
    }

    private record Run(int exit, String output) {
    }

    /** Runs the script against the test's container; the wait is 0s unless {@code env} sets it. */
    private static Run script(Map<String, String> env, String... args) {
        try {
            List<String> command = new ArrayList<>(List.of("bash", scriptPath().toString()));
            command.addAll(List.of(args));
            Path output = Files.createTempFile("switch-resync", ".log");
            ProcessBuilder builder = new ProcessBuilder(command).redirectErrorStream(true).redirectOutput(output.toFile());
            builder.environment().keySet().removeIf(key -> key.startsWith("PARKIO_") || key.startsWith("POSTGRES_"));
            builder.environment().put("PARKIO_USER_PG_CONTAINER", POSTGRES.getContainerId());
            builder.environment().put("POSTGRES_USER_USER", POSTGRES.getUsername());
            builder.environment().put("POSTGRES_USER_DB", POSTGRES.getDatabaseName());
            builder.environment().put("PARKIO_SWITCH_RESYNC_SETTLE_SECONDS", "0");
            builder.environment().putAll(env);
            Process process = builder.start();
            if (!process.waitFor(90, TimeUnit.SECONDS)) {
                process.destroyForcibly();
                throw new AssertionError("the script did not exit within 90s:\n" + Files.readString(output));
            }
            String log = Files.readString(output, StandardCharsets.UTF_8);
            Files.deleteIfExists(output);
            return new Run(process.exitValue(), log);
        } catch (IOException ex) {
            throw new UncheckedIOException(ex);
        } catch (InterruptedException ex) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException(ex);
        }
    }

    /** The script lives at the repository root; tests run from the service directory. */
    private static Path scriptPath() throws IOException {
        for (Path dir = Path.of("").toAbsolutePath(); dir != null; dir = dir.getParent()) {
            Path candidate = dir.resolve(SCRIPT);
            if (Files.isRegularFile(candidate)) {
                return candidate;
            }
        }
        throw new IOException("Script not found: " + SCRIPT);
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
