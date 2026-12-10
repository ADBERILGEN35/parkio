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
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Map;
import java.util.UUID;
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
import org.springframework.web.client.RestClient;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/**
 * NOTIF-05 on PostgreSQL against a mocked Expo: a DeviceNotRegistered receipt deactivates the device token once,
 * unless the token was registered again after the send; an ok receipt only marks the attempt; a receipt not ready
 * is asked for again; tickets too young or past Expo's day are not asked for; a failed request changes nothing.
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
        meters = new SimpleMeterRegistry();
        job = new ExpoPushReceiptJob(builder.build(), jdbc, new DataSourceTransactionManager(dataSource),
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
