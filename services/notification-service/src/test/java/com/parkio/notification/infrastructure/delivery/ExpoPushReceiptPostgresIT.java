package com.parkio.notification.infrastructure.delivery;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.client.ExpectedCount.never;
import static org.springframework.test.web.client.ExpectedCount.times;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.jsonPath;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.method;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.requestTo;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withServiceUnavailable;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withSuccess;

import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.SQLException;
import java.sql.Statement;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.test.web.client.MockRestServiceServer;
import org.springframework.test.web.client.ResponseCreator;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.web.client.RestClient;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/**
 * NOTIF-05 on PostgreSQL against a mocked Expo: a DeviceNotRegistered receipt deactivates the device token once,
 * unless the token was registered again after the send; an ok receipt only marks the attempt; a receipt not ready
 * is asked for again, and tickets not ready do not hold back newer ones; tickets too young or past Expo's day are not
 * asked for; a failed request changes nothing. Expo is asked outside any transaction, with no row held.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
class ExpoPushReceiptPostgresIT {

    private static final Instant NOW = Instant.parse("2026-12-10T12:00:00Z");
    private static final String RECEIPTS = "https://exp.host/--/api/v2/push/getReceipts";

    @Container
    static final PostgreSQLContainer<?> POSTGRES =
            new PostgreSQLContainer<>(DockerImageName.parse("postgres:16-alpine"));

    private static DriverManagerDataSource dataSource;
    private static JdbcTemplate jdbc;

    private MockRestServiceServer expo;
    private RestClient rest;
    private SimpleMeterRegistry meters;
    private ExpoPushReceiptJob job;

    @BeforeAll
    static void migrate() {
        dataSource = new DriverManagerDataSource(POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword());
        Flyway.configure().dataSource(dataSource).locations("classpath:db/migration").load().migrate();
        jdbc = new JdbcTemplate(dataSource);
    }

    @BeforeEach
    void setUp() {
        jdbc.execute("TRUNCATE notification_delivery_attempts, device_tokens CASCADE");
        RestClient.Builder builder = RestClient.builder().baseUrl("https://exp.host/--/api/v2");
        expo = MockRestServiceServer.bindTo(builder).build();
        rest = builder.build();
        meters = new SimpleMeterRegistry();
        job = new ExpoPushReceiptJob(rest, jdbc, new DataSourceTransactionManager(dataSource),
                Clock.fixed(NOW, ZoneOffset.UTC), meters, true, Duration.ofMinutes(15), 300);
    }

    @Test
    void aDeviceNotRegisteredReceiptDeactivatesTheTokenOnce() {
        UUID token = token(NOW.minus(Duration.ofDays(3)));
        UUID attempt = sent(token, "ticket-gone", NOW.minus(Duration.ofMinutes(20)));
        expo.expect(times(1), requestTo(RECEIPTS))
                .andExpect(method(HttpMethod.POST))
                .andExpect(jsonPath("$.ids[0]").value("ticket-gone"))
                .andRespond(withSuccess("{\"data\":{\"ticket-gone\":{\"status\":\"error\",\"message\":\"gone\","
                        + "\"details\":{\"error\":\"DeviceNotRegistered\"}}}}", MediaType.APPLICATION_JSON));

        assertThat(job.checkOnce()).isEqualTo(1);
        assertThat(job.checkOnce()).isZero();

        expo.verify();
        assertThat(active(token)).isFalse();
        assertThat(attemptRow(attempt)).containsEntry("failure_reason", "DEVICE_NOT_REGISTERED")
                .containsEntry("status", "SENT");
        assertThat(attemptRow(attempt).get("receipt_checked_at")).isNotNull();
        assertThat(meters.counter("parkio.notification.push.receipt.device_not_registered.count").count())
                .isEqualTo(1.0);
    }

    /** The app registered the token again after the send: it is alive on that device and keeps its pushes. */
    @Test
    void aTokenRegisteredAgainAfterTheSendStaysActive() {
        UUID token = token(NOW.minus(Duration.ofMinutes(5)));
        sent(token, "ticket-old-install", NOW.minus(Duration.ofMinutes(20)));
        expo.expect(requestTo(RECEIPTS)).andRespond(withSuccess("{\"data\":{\"ticket-old-install\":{\"status\":"
                + "\"error\",\"details\":{\"error\":\"DeviceNotRegistered\"}}}}", MediaType.APPLICATION_JSON));

        assertThat(job.checkOnce()).isEqualTo(1);

        assertThat(active(token)).isTrue();
    }

    @Test
    void anOkReceiptOnlyMarksTheAttempt() {
        UUID token = token(NOW.minus(Duration.ofDays(3)));
        UUID attempt = sent(token, "ticket-ok", NOW.minus(Duration.ofMinutes(20)));
        expo.expect(requestTo(RECEIPTS)).andRespond(withSuccess(
                "{\"data\":{\"ticket-ok\":{\"status\":\"ok\"}}}", MediaType.APPLICATION_JSON));

        assertThat(job.checkOnce()).isEqualTo(1);

        assertThat(active(token)).isTrue();
        assertThat(attemptRow(attempt).get("failure_reason")).isNull();
        assertThat(attemptRow(attempt).get("receipt_checked_at")).isNotNull();
    }

    @Test
    void aReceiptNotReadyYetIsAskedForAgain() {
        UUID token = token(NOW.minus(Duration.ofDays(3)));
        UUID attempt = sent(token, "ticket-later", NOW.minus(Duration.ofMinutes(16)));
        expo.expect(times(2), requestTo(RECEIPTS))
                .andRespond(withSuccess("{\"data\":{}}", MediaType.APPLICATION_JSON));

        assertThat(job.checkOnce()).isZero();
        assertThat(job.checkOnce()).isZero();

        expo.verify();
        assertThat(attemptRow(attempt).get("receipt_checked_at")).isNull();
    }

    @Test
    void ticketsTooYoungOrPastExposDayAreNotAskedFor() {
        UUID token = token(NOW.minus(Duration.ofDays(3)));
        sent(token, "ticket-too-young", NOW.minus(Duration.ofMinutes(5)));
        sent(token, "ticket-expired", NOW.minus(Duration.ofHours(25)));
        expo.expect(never(), requestTo(RECEIPTS));

        assertThat(job.checkOnce()).isZero();

        expo.verify();
        assertThat(active(token)).isTrue();
    }

    @Test
    void aFailedReceiptRequestLeavesTheBatchForTheNextRun() {
        UUID token = token(NOW.minus(Duration.ofDays(3)));
        UUID attempt = sent(token, "ticket-unavailable", NOW.minus(Duration.ofMinutes(20)));
        expo.expect(requestTo(RECEIPTS)).andRespond(withServiceUnavailable());

        assertThat(job.checkOnce()).isZero();

        assertThat(active(token)).isTrue();
        assertThat(attemptRow(attempt).get("receipt_checked_at")).isNull();
    }

    /**
     * Review of #987: the batch is read, Expo is asked, then the outcome is written in a short transaction. While Expo
     * is asked, no transaction is open and the attempt row can be locked by anyone else.
     */
    @Test
    void expoIsAskedOutsideATransactionWhileNoRowIsHeld() {
        UUID token = token(NOW.minus(Duration.ofDays(3)));
        UUID attempt = sent(token, "ticket-unheld", NOW.minus(Duration.ofMinutes(20)));
        AtomicBoolean inTransaction = new AtomicBoolean(true);
        AtomicBoolean rowFree = new AtomicBoolean(false);
        expo.expect(requestTo(RECEIPTS)).andRespond(request -> {
            inTransaction.set(TransactionSynchronizationManager.isActualTransactionActive());
            rowFree.set(lockableNow(attempt));
            return okReceipt("ticket-unheld").createResponse(request);
        });

        assertThat(job.checkOnce()).isEqualTo(1);

        assertThat(inTransaction).as("a transaction open while Expo is asked").isFalse();
        assertThat(rowFree).as("the attempt row free while Expo is asked").isTrue();
        assertThat(attemptRow(attempt).get("receipt_checked_at")).isNotNull();
    }

    /** Another run recorded the receipt while this one asked Expo: it is recorded and acted on once. */
    @Test
    void aReceiptAnotherRunRecordedMeanwhileIsNotRecordedAgain() {
        UUID token = token(NOW.minus(Duration.ofDays(3)));
        UUID attempt = sent(token, "ticket-raced", NOW.minus(Duration.ofMinutes(20)));
        Instant otherRun = NOW.minus(Duration.ofMinutes(1));
        AtomicBoolean recordedByOtherRun = new AtomicBoolean(false);
        expo.expect(requestTo(RECEIPTS)).andRespond(request -> {
            recordedByOtherRun.set(recordElsewhere(attempt, otherRun));
            return withSuccess("{\"data\":{\"ticket-raced\":{\"status\":\"error\","
                    + "\"details\":{\"error\":\"DeviceNotRegistered\"}}}}", MediaType.APPLICATION_JSON)
                    .createResponse(request);
        });

        assertThat(job.checkOnce()).isZero();

        assertThat(recordedByOtherRun).as("the other run could record the receipt").isTrue();
        assertThat(((Timestamp) attemptRow(attempt).get("receipt_checked_at")).toInstant()).isEqualTo(otherRun);
        assertThat(active(token)).isTrue();
        assertThat(meters.counter("parkio.notification.push.receipt.device_not_registered.count").count()).isZero();
    }

    /**
     * Review of #987: receipts not ready yet stay first in line. A run that filled its batch continues after its last
     * ticket, so the next run asks for newer tickets, and the run that finds nothing more starts from the oldest again.
     */
    @Test
    void ticketsWhoseReceiptsAreNotReadyDoNotHoldBackNewerOnes() {
        ExpoPushReceiptJob oneAtATime = new ExpoPushReceiptJob(rest, jdbc, new DataSourceTransactionManager(dataSource),
                Clock.fixed(NOW, ZoneOffset.UTC), meters, true, Duration.ofMinutes(15), 1);
        UUID token = token(NOW.minus(Duration.ofDays(3)));
        UUID older = sent(token, "ticket-not-ready", NOW.minus(Duration.ofMinutes(30)));
        UUID newer = sent(token, "ticket-ready", NOW.minus(Duration.ofMinutes(20)));
        expo.expect(requestTo(RECEIPTS)).andExpect(jsonPath("$.ids[0]").value("ticket-not-ready"))
                .andRespond(withSuccess("{\"data\":{}}", MediaType.APPLICATION_JSON));
        expo.expect(requestTo(RECEIPTS)).andExpect(jsonPath("$.ids[0]").value("ticket-ready"))
                .andRespond(okReceipt("ticket-ready"));
        expo.expect(requestTo(RECEIPTS)).andExpect(jsonPath("$.ids[0]").value("ticket-not-ready"))
                .andRespond(withSuccess("{\"data\":{}}", MediaType.APPLICATION_JSON));

        assertThat(oneAtATime.checkOnce()).isZero();
        assertThat(oneAtATime.checkOnce()).isEqualTo(1);
        assertThat(oneAtATime.checkOnce()).isZero();

        expo.verify();
        assertThat(attemptRow(newer).get("receipt_checked_at")).isNotNull();
        assertThat(attemptRow(older).get("receipt_checked_at")).isNull();
    }

    /**
     * Review of #987: two instances record overlapping batches without a deadlock. One token has two
     * DeviceNotRegistered tickets; one run records both, another, whose cursor is past the first ticket, the second.
     * A run takes its attempt rows before any token row, each kind in one fixed order, so it never waits for a row
     * while holding one the other run waits for. The token row is held meanwhile, so both runs stop there with what
     * they have locked.
     */
    @Test
    void twoRunsRecordingOverlappingBatchesDoNotDeadlock() throws Exception {
        UUID token = token(NOW.minus(Duration.ofDays(3)));
        UUID first = sent(token, "ticket-first", NOW.minus(Duration.ofMinutes(30)));
        UUID second = sent(token, "ticket-second", NOW.minus(Duration.ofMinutes(20)));
        RestClient.Builder otherBuilder = RestClient.builder().baseUrl("https://exp.host/--/api/v2");
        MockRestServiceServer otherExpo = MockRestServiceServer.bindTo(otherBuilder).build();
        ExpoPushReceiptJob otherInstance = new ExpoPushReceiptJob(otherBuilder.build(), jdbc,
                new DataSourceTransactionManager(dataSource), Clock.fixed(NOW, ZoneOffset.UTC), meters, true,
                Duration.ofMinutes(15), 1);
        otherExpo.expect(requestTo(RECEIPTS)).andExpect(jsonPath("$.ids[0]").value("ticket-first"))
                .andRespond(withSuccess("{\"data\":{}}", MediaType.APPLICATION_JSON));
        otherExpo.expect(requestTo(RECEIPTS)).andExpect(jsonPath("$.ids[0]").value("ticket-second"))
                .andRespond(deviceNotRegistered("ticket-second"));
        expo.expect(requestTo(RECEIPTS)).andRespond(deviceNotRegistered("ticket-first", "ticket-second"));
        assertThat(otherInstance.checkOnce()).as("the first receipt is not ready for the other instance").isZero();

        ExecutorService runs = Executors.newFixedThreadPool(2);
        try (Connection holder = dataSource.getConnection()) {
            holder.setAutoCommit(false);
            try (PreparedStatement lock = holder.prepareStatement(
                    "SELECT id FROM device_tokens WHERE id = ? FOR UPDATE")) {
                lock.setObject(1, token);
                lock.executeQuery().close();
            }
            Future<Integer> both = runs.submit(job::checkOnce);
            awaitLockWaits(1);
            Future<Integer> secondOnly = runs.submit(otherInstance::checkOnce);
            awaitLockWaits(2);
            holder.commit();

            assertThat(both.get(30, TimeUnit.SECONDS) + secondOnly.get(30, TimeUnit.SECONDS))
                    .as("each receipt recorded once").isEqualTo(2);
        } finally {
            runs.shutdownNow();
        }

        expo.verify();
        otherExpo.verify();
        assertThat(active(token)).isFalse();
        assertThat(attemptRow(first).get("receipt_checked_at")).isNotNull();
        assertThat(attemptRow(second).get("receipt_checked_at")).isNotNull();
        assertThat(meters.counter("parkio.notification.push.receipt.device_not_registered.count").count())
                .isEqualTo(1.0);
    }

    private static ResponseCreator deviceNotRegistered(String... tickets) {
        StringBuilder data = new StringBuilder();
        for (String ticket : tickets) {
            data.append(data.isEmpty() ? "" : ",").append('"').append(ticket)
                    .append("\":{\"status\":\"error\",\"details\":{\"error\":\"DeviceNotRegistered\"}}");
        }
        return withSuccess("{\"data\":{" + data + "}}", MediaType.APPLICATION_JSON);
    }

    /** Waits until this many sessions wait for a lock. */
    private static void awaitLockWaits(int sessions) throws InterruptedException {
        Instant deadline = Instant.now().plusSeconds(10);
        while (jdbc.queryForObject("SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock'",
                Long.class) < sessions) {
            if (Instant.now().isAfter(deadline)) {
                throw new IllegalStateException("fewer than " + sessions + " sessions wait for a lock");
            }
            Thread.sleep(20);
        }
    }

    private static ResponseCreator okReceipt(String ticket) {
        return withSuccess("{\"data\":{\"" + ticket + "\":{\"status\":\"ok\"}}}", MediaType.APPLICATION_JSON);
    }

    /** Whether another connection can lock the attempt row right now, without waiting. */
    private static boolean lockableNow(UUID attempt) {
        try (Connection other = dataSource.getConnection()) {
            other.setAutoCommit(false);
            try (PreparedStatement lock = other.prepareStatement(
                    "SELECT id FROM notification_delivery_attempts WHERE id = ? FOR UPDATE NOWAIT")) {
                lock.setObject(1, attempt);
                lock.executeQuery().close();
                return true;
            } catch (SQLException held) {
                return false;
            } finally {
                other.rollback();
            }
        } catch (SQLException failure) {
            throw new IllegalStateException(failure);
        }
    }

    /** Another run records the attempt's receipt on its own connection; false when the row stayed locked. */
    private static boolean recordElsewhere(UUID attempt, Instant at) {
        try (Connection other = dataSource.getConnection(); Statement settings = other.createStatement()) {
            settings.execute("SET lock_timeout = '2s'");
            try (PreparedStatement record = other.prepareStatement("""
                    UPDATE notification_delivery_attempts
                    SET receipt_checked_at = ?, failure_reason = 'DEVICE_NOT_REGISTERED' WHERE id = ?""")) {
                record.setTimestamp(1, Timestamp.from(at));
                record.setObject(2, attempt);
                return record.executeUpdate() == 1;
            } catch (SQLException locked) {
                return false;
            }
        } catch (SQLException failure) {
            throw new IllegalStateException(failure);
        }
    }

    private static UUID token(Instant lastRegisteredAt) {
        UUID id = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO device_tokens (id, user_id, token, platform, active, created_at, updated_at)
                VALUES (?, ?, ?, 'ANDROID', true, ?, ?)
                """, id, UUID.randomUUID(), "ExponentPushToken[receipt-" + id + "]",
                Timestamp.from(lastRegisteredAt), Timestamp.from(lastRegisteredAt));
        return id;
    }

    private static UUID sent(UUID token, String ticket, Instant sentAt) {
        UUID id = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO notification_delivery_attempts
                    (id, notification_id, user_id, channel, device_token_id, status, provider_message_id,
                     attempt_count, attempted_at, created_at, updated_at)
                VALUES (?, ?, ?, 'PUSH', ?, 'SENT', ?, 1, ?, ?, ?)
                """, id, UUID.randomUUID(), UUID.randomUUID(), token, ticket, Timestamp.from(sentAt),
                Timestamp.from(sentAt.minusSeconds(30)), Timestamp.from(sentAt));
        return id;
    }

    private static boolean active(UUID token) {
        return Boolean.TRUE.equals(jdbc.queryForObject("SELECT active FROM device_tokens WHERE id = ?",
                Boolean.class, token));
    }

    private static Map<String, Object> attemptRow(UUID attempt) {
        return jdbc.queryForMap("SELECT status, failure_reason, receipt_checked_at FROM notification_delivery_attempts"
                + " WHERE id = ?", attempt);
    }
}
