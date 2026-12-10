package com.parkio.notification.infrastructure.lifecycle;

import io.micrometer.core.instrument.MeterRegistry;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;

/**
 * D-P1 (NOTIF-07): removes finished push delivery attempts (sent, failed or skipped) older than
 * {@code parkio.notification.delivery-attempt-retention.retention} (default 30 days after they were created), on the
 * retention schedule. A queued attempt ({@code PENDING}) is the delivery worker's and stays, whatever its age. Dry
 * run by default (gauge {@code parkio_notification_delivery_attempt_retention_dry_run_candidates}). A retention under
 * two days removes nothing ({@link #RECEIPT_FLOOR}).
 */
@Component
public class DeliveryAttemptRetentionJob extends BatchedRetentionJob {

    static final String GAUGE = "parkio.notification.delivery_attempt_retention.dry_run_candidates";

    /**
     * A sent attempt's receipt is read up to a day after the send (NOTIF-05, {@code ExpoPushReceiptJob}), and the send
     * comes up to the push max-age (60 minutes by default) after the attempt was created. A retention shorter than
     * that could remove an attempt before its receipt is read, so below two days a run removes nothing and reports
     * as in dry run.
     */
    static final Duration RECEIPT_FLOOR = Duration.ofDays(2);

    private static final String CANDIDATES = """
            FROM notification_delivery_attempts
            WHERE created_at < ?
              AND status <> 'PENDING'""";

    private final JdbcTemplate jdbc;

    public DeliveryAttemptRetentionJob(
            JdbcTemplate jdbc, PlatformTransactionManager transactionManager, Clock clock, MeterRegistry meterRegistry,
            @Value("${parkio.notification.delivery-attempt-retention.enabled:true}") boolean enabled,
            @Value("${parkio.notification.delivery-attempt-retention.dry-run:true}") boolean dryRun,
            @Value("${parkio.notification.delivery-attempt-retention.retention:P30D}") Duration retention,
            @Value("${parkio.notification.delivery-attempt-retention.batch-size:500}") int batchSize,
            @Value("${parkio.notification.delivery-attempt-retention.max-batches-per-run:20}") int maxBatchesPerRun) {
        super(GAUGE, "delivery attempts", transactionManager, clock, meterRegistry,
                new RetentionSettings(enabled, dryRun, retention, batchSize), maxBatchesPerRun);
        this.jdbc = jdbc;
    }

    @Override
    protected Duration retentionFloor() {
        return RECEIPT_FLOOR;
    }

    @Scheduled(fixedDelayString = "${parkio.lifecycle.retention.fixed-delay-ms:3600000}")
    public void scheduledRun() {
        runIfEnabled();
    }

    @Override
    protected long countCandidates(Instant now) {
        Long count = jdbc.queryForObject("SELECT count(*) " + CANDIDATES, Long.class, Timestamp.from(cutoff(now)));
        return count == null ? 0 : count;
    }

    @Override
    protected int purgeBatch(Instant now, int limit) {
        return jdbc.update("DELETE FROM notification_delivery_attempts WHERE id IN (SELECT id " + CANDIDATES
                + " ORDER BY created_at, id LIMIT ?)", Timestamp.from(cutoff(now)), limit);
    }
}
