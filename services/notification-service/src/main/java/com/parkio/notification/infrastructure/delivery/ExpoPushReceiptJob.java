package com.parkio.notification.infrastructure.delivery;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.parkio.notification.infrastructure.config.PushReceiptSchedulingConfig;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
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
 * is asked for again, a failed request leaves the batch for the next run.
 *
 * <p>Runs with the Expo sender only ({@code PARKIO_PUSH_DELIVERY_PROVIDER=expo}, which needs
 * {@code PARKIO_EXPO_ACCESS_TOKEN}), on its own scheduler ({@link PushReceiptSchedulingConfig}), so a slow Expo delays
 * no other job, the delivery tick included. One batch per run, in three steps: read the batch, ask Expo with no
 * transaction open and no row held, then record the receipts in one short transaction. An attempt whose receipt
 * another run recorded meanwhile is neither recorded nor acted on again. A run that fills its batch continues after
 * its last ticket at the next run, so tickets whose receipts are not ready do not hold back newer ones; the run that
 * finds nothing more starts from the oldest again. Never logs device tokens, ticket ids or provider prose.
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
    /**
     * Where the next run continues: after the last ticket of a full batch, else from the oldest ({@code null}). Kept
     * in memory: after a restart the job starts from the oldest, which only asks again for receipts not ready.
     */
    private volatile Position next;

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
            scheduler = PushReceiptSchedulingConfig.PUSH_RECEIPT_SCHEDULER)
    public void scheduledRun() {
        if (enabled) {
            checkOnce();
        }
    }

    /** One batch of receipts; returns how many attempts had their receipt read. */
    public int checkOnce() {
        Instant now = clock.instant();
        Position from = next;
        List<Sent> found = batchAfter(from, now);
        if (found.isEmpty() && from != null) {
            from = null;
            found = batchAfter(null, now);
        }
        if (found.isEmpty()) {
            next = null;
            return 0;
        }
        List<Sent> batch = found;
        Map<String, Receipt> receipts;
        try {
            receipts = read(batch.stream().map(Sent::ticket).toList());
        } catch (ReceiptsUnavailable unavailable) {
            log.warn("Expo push receipts unavailable: HTTP {}; the batch waits for the next run", unavailable.status);
            next = from;
            return 0;
        } catch (RestClientException failure) {
            // Class names only: provider prose and exception messages are not safe to log.
            log.warn("Expo push receipts request failed: {} ({}); the batch waits for the next run",
                    failure.getClass().getSimpleName(), failure.getMostSpecificCause().getClass().getSimpleName());
            next = from;
            return 0;
        }
        List<UUID> deactivated = new ArrayList<>();
        Integer checked = tx.execute(status -> record(batch, receipts, now, deactivated));
        for (UUID token : deactivated) {
            deviceNotRegistered.increment();
            log.info("Deactivated device token id={} after a DeviceNotRegistered receipt", token);
        }
        Sent last = batch.getLast();
        next = batch.size() < batchSize ? null : new Position(last.sentAt(), last.id());
        return checked == null ? 0 : checked;
    }

    /** The oldest tickets due a receipt, after {@code from} when it is set; no row is locked. */
    private List<Sent> batchAfter(Position from, Instant now) {
        Instant lifetimeStart = now.minus(RECEIPT_LIFETIME);
        List<Object> args = new ArrayList<>(List.of(Timestamp.from(lifetimeStart.minus(RECEIPT_LIFETIME)),
                Timestamp.from(lifetimeStart), Timestamp.from(now.minus(delay))));
        if (from != null) {
            args.add(Timestamp.from(from.sentAt()));
            args.add(from.id());
        }
        args.add(batchSize);
        // created_at bounds the scan to the last days through idx_nda_created_at: a push is sent within its max-age.
        String sql = """
                SELECT id, provider_message_id, device_token_id, attempted_at
                FROM notification_delivery_attempts
                WHERE created_at > ?
                  AND status = 'SENT' AND provider_message_id IS NOT NULL AND receipt_checked_at IS NULL
                  AND attempted_at > ? AND attempted_at <= ?
                """ + (from == null ? "" : "  AND (attempted_at, id) > (?, ?)\n") + """
                ORDER BY attempted_at, id
                LIMIT ?""";
        return jdbc.query(sql,
                (row, n) -> new Sent(row.getObject("id", UUID.class), row.getString("provider_message_id"),
                        row.getObject("device_token_id", UUID.class), row.getTimestamp("attempted_at").toInstant()),
                args.toArray());
    }

    /**
     * Records the receipts read, in the caller's short transaction. An attempt another run recorded since the batch
     * was read is skipped, and its token is left alone: each receipt is recorded and acted on once. The rows are
     * taken in one fixed order, every attempt row (by id) before any token row (by id), so two instances recording
     * overlapping batches never wait for each other in a cycle (review of #987). A token with several
     * DeviceNotRegistered receipts goes when it was not registered again after the latest of their sends.
     */
    private int record(List<Sent> batch, Map<String, Receipt> receipts, Instant now, List<UUID> deactivated) {
        int checked = 0;
        Map<UUID, Instant> notRegistered = new TreeMap<>();
        for (Sent sent : batch.stream().sorted(Comparator.comparing(Sent::id)).toList()) {
            Receipt receipt = receipts.get(sent.ticket());
            if (receipt == null) {
                continue;
            }
            String outcome = receipt.deviceNotRegistered() ? DEVICE_NOT_REGISTERED
                    : receipt.ok() ? null : RECEIPT_ERROR;
            if (jdbc.update("""
                    UPDATE notification_delivery_attempts
                    SET receipt_checked_at = ?, failure_reason = COALESCE(?, failure_reason), updated_at = ?,
                        version = version + 1
                    WHERE id = ? AND receipt_checked_at IS NULL""",
                    Timestamp.from(now), outcome, Timestamp.from(now), sent.id()) == 0) {
                continue;
            }
            checked++;
            if (DEVICE_NOT_REGISTERED.equals(outcome)) {
                if (sent.deviceTokenId() != null) {
                    notRegistered.merge(sent.deviceTokenId(), sent.sentAt(),
                            (one, other) -> one.isAfter(other) ? one : other);
                }
            } else if (RECEIPT_ERROR.equals(outcome)) {
                // Neither provider prose nor arbitrary details.error values are safe to log.
                log.warn("Expo push receipt reported an error for attempt {}", sent.id());
            }
        }
        notRegistered.forEach((token, lastSent) -> {
            if (jdbc.update("""
                    UPDATE device_tokens SET active = false, updated_at = ?, version = version + 1
                    WHERE id = ? AND active AND updated_at <= ?""",
                    Timestamp.from(now), token, Timestamp.from(lastSent)) == 1) {
                deactivated.add(token);
            }
        });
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

    /** A ticket's place in the job's order: its send time, then its attempt id. */
    private record Position(Instant sentAt, UUID id) {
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
