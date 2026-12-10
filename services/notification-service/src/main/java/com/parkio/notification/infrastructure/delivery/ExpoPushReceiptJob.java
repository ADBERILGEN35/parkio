package com.parkio.notification.infrastructure.delivery;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.parkio.notification.infrastructure.config.PushDeliverySchedulingConfig;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.http.HttpStatusCode;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;

/**
 * NOTIF-05: reads Expo's push receipts. A ticket ({@code provider_message_id} of a {@code SENT} attempt) only says
 * Expo accepted the push; its receipt, ready about 15 minutes later and kept for about a day, says whether FCM or
 * APNs could reach the device. A {@code DeviceNotRegistered} receipt deactivates the attempt's device token, unless
 * the token was registered again after the send (the app is alive on that device), so a device that uninstalled the
 * app stops being sent to. Each attempt's receipt is read once ({@code receipt_checked_at}); a receipt not ready yet
 * is asked for again at the next run, a failed request leaves the batch for the next run.
 *
 * <p>Runs with the Expo sender only ({@code PARKIO_PUSH_DELIVERY_PROVIDER=expo}, which needs
 * {@code PARKIO_EXPO_ACCESS_TOKEN}), on the push delivery scheduler, so a slow Expo delays no other job. One batch per
 * run, in one transaction that holds its rows ({@code FOR UPDATE SKIP LOCKED}) while it asks, like the delivery tick.
 * Never logs device tokens, ticket ids or provider prose.
 */
@Component
@ConditionalOnProperty(name = "parkio.notification.delivery.push.provider", havingValue = "expo")
public class ExpoPushReceiptJob {

    static final String DEVICE_NOT_REGISTERED = "DEVICE_NOT_REGISTERED";
    static final String RECEIPT_ERROR = "RECEIPT_ERROR";
    /** Expo keeps a receipt for about a day; a ticket older than that has none left to read. */
    static final Duration RECEIPT_LIFETIME = Duration.ofHours(24);
    /** Expo's limit of ticket ids in one receipts request. */
    static final int MAX_IDS_PER_REQUEST = 1000;

    private static final Logger log = LoggerFactory.getLogger(ExpoPushReceiptJob.class);

    private final RestClient expo;
    private final JdbcTemplate jdbc;
    private final TransactionTemplate tx;
    private final Clock clock;
    private final boolean enabled;
    private final Duration delay;
    private final int batchSize;
    private final Counter deviceNotRegistered;

    public ExpoPushReceiptJob(
            RestClient expoPushRestClient, JdbcTemplate jdbc, PlatformTransactionManager transactionManager,
            Clock clock, MeterRegistry meterRegistry,
            @Value("${parkio.notification.delivery.push.expo.receipts.enabled:true}") boolean enabled,
            @Value("${parkio.notification.delivery.push.expo.receipts.delay:15m}") Duration delay,
            @Value("${parkio.notification.delivery.push.expo.receipts.batch-size:300}") int batchSize) {
        if (delay == null || delay.isNegative() || delay.compareTo(RECEIPT_LIFETIME) >= 0) {
            throw new IllegalStateException("parkio.notification.delivery.push.expo.receipts.delay must be at least 0"
                    + " and shorter than " + RECEIPT_LIFETIME + ", got " + delay);
        }
        if (batchSize < 1 || batchSize > MAX_IDS_PER_REQUEST) {
            throw new IllegalStateException("parkio.notification.delivery.push.expo.receipts.batch-size must be 1.."
                    + MAX_IDS_PER_REQUEST + ", got " + batchSize);
        }
        this.expo = expoPushRestClient;
        this.jdbc = jdbc;
        this.tx = new TransactionTemplate(transactionManager);
        this.clock = clock;
        this.enabled = enabled;
        this.delay = delay;
        this.batchSize = batchSize;
        this.deviceNotRegistered = Counter.builder("parkio.notification.push.receipt.device_not_registered.count")
                .description("Device tokens deactivated because Expo's receipt said DeviceNotRegistered")
                .register(meterRegistry);
    }

    /** The first run waits one interval too: no receipt is ready at start-up, and the tick keeps the thread. */
    @Scheduled(fixedDelayString = "${parkio.notification.delivery.push.expo.receipts.fixed-delay-ms:300000}",
            initialDelayString = "${parkio.notification.delivery.push.expo.receipts.fixed-delay-ms:300000}",
            scheduler = PushDeliverySchedulingConfig.PUSH_DELIVERY_SCHEDULER)
    public void scheduledRun() {
        if (enabled) {
            checkOnce();
        }
    }

    /** One batch of receipts; returns how many attempts had their receipt read. */
    public int checkOnce() {
        try {
            Integer checked = tx.execute(status -> checkBatch(clock.instant()));
            return checked == null ? 0 : checked;
        } catch (ReceiptsUnavailable unavailable) {
            log.warn("Expo push receipts unavailable: HTTP {}; the batch waits for the next run", unavailable.status);
        } catch (RestClientException failure) {
            // Class names only: provider prose and exception messages are not safe to log.
            log.warn("Expo push receipts request failed: {} ({}); the batch waits for the next run",
                    failure.getClass().getSimpleName(), failure.getMostSpecificCause().getClass().getSimpleName());
        }
        return 0;
    }

    private int checkBatch(Instant now) {
        Instant lifetimeStart = now.minus(RECEIPT_LIFETIME);
        // created_at bounds the scan to the last days through idx_nda_created_at: a push is sent within its max-age.
        List<Sent> batch = jdbc.query("""
                SELECT id, provider_message_id, device_token_id, attempted_at
                FROM notification_delivery_attempts
                WHERE created_at > ?
                  AND status = 'SENT' AND provider_message_id IS NOT NULL AND receipt_checked_at IS NULL
                  AND attempted_at > ? AND attempted_at <= ?
                ORDER BY attempted_at, id
                LIMIT ?
                FOR UPDATE SKIP LOCKED""",
                (row, n) -> new Sent(row.getObject("id", UUID.class), row.getString("provider_message_id"),
                        row.getObject("device_token_id", UUID.class), row.getTimestamp("attempted_at").toInstant()),
                Timestamp.from(lifetimeStart.minus(RECEIPT_LIFETIME)), Timestamp.from(lifetimeStart),
                Timestamp.from(now.minus(delay)), batchSize);
        if (batch.isEmpty()) {
            return 0;
        }
        Map<String, Receipt> receipts = read(batch.stream().map(Sent::ticket).toList());
        int checked = 0;
        for (Sent sent : batch) {
            Receipt receipt = receipts.get(sent.ticket());
            if (receipt == null) {
                continue;
            }
            String outcome = null;
            if (receipt.deviceNotRegistered()) {
                outcome = DEVICE_NOT_REGISTERED;
                if (sent.deviceTokenId() != null && jdbc.update("""
                        UPDATE device_tokens SET active = false, updated_at = ?, version = version + 1
                        WHERE id = ? AND active AND updated_at <= ?""",
                        Timestamp.from(now), sent.deviceTokenId(), Timestamp.from(sent.sentAt())) == 1) {
                    deviceNotRegistered.increment();
                    log.info("Deactivated device token id={} after a DeviceNotRegistered receipt", sent.deviceTokenId());
                }
            } else if (!receipt.ok()) {
                outcome = RECEIPT_ERROR;
                // Neither provider prose nor arbitrary details.error values are safe to log.
                log.warn("Expo push receipt reported an error for attempt {}", sent.id());
            }
            jdbc.update("""
                    UPDATE notification_delivery_attempts
                    SET receipt_checked_at = ?, failure_reason = COALESCE(?, failure_reason), updated_at = ?,
                        version = version + 1
                    WHERE id = ?""", Timestamp.from(now), outcome, Timestamp.from(now), sent.id());
            checked++;
        }
        return checked;
    }

    private Map<String, Receipt> read(List<String> tickets) {
        ReceiptsResponse response = expo.post()
                .uri("/push/getReceipts")
                .body(Map.of("ids", tickets))
                .retrieve()
                .onStatus(HttpStatusCode::isError, (request, httpResponse) -> {
                    throw new ReceiptsUnavailable(httpResponse.getStatusCode().value());
                })
                .body(ReceiptsResponse.class);
        return response == null || response.data() == null ? Map.of() : response.data();
    }

    private record Sent(UUID id, String ticket, UUID deviceTokenId, Instant sentAt) {
    }

    @JsonIgnoreProperties(ignoreUnknown = true)
    private record ReceiptsResponse(Map<String, Receipt> data) {
    }

    @JsonIgnoreProperties(ignoreUnknown = true)
    private record Receipt(String status, Map<String, Object> details) {

        boolean ok() {
            return "ok".equalsIgnoreCase(status);
        }

        boolean deviceNotRegistered() {
            return "error".equalsIgnoreCase(status) && details != null
                    && "DeviceNotRegistered".equals(String.valueOf(details.get("error")));
        }
    }

    private static final class ReceiptsUnavailable extends RestClientException {
        private final int status;

        private ReceiptsUnavailable(int status) {
            super("Expo push receipts HTTP " + status);
            this.status = status;
        }
    }
}
