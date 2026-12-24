package com.parkio.notification.infrastructure.lifecycle;

import io.micrometer.core.instrument.MeterRegistry;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Collections;
import java.util.List;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;

/**
 * D-P1 (NOTIF-07): removes notifications older than {@code parkio.notification.notification-retention.retention}
 * (default 90 days after what they tell), with their delivery attempts, on the retention schedule. A notice that
 * names a moderation case ({@code caseId}, the clients' way to that decision and its appeal) is kept, whatever the
 * retention, while its appeal may still be open: until {@code appeal-window} after the decision it tells
 * ({@code PARKIO_NOTIFICATION_APPEAL_WINDOW}, which the production Compose file sets from moderation-service's
 * {@code PARKIO_MODERATION_APPEAL_WINDOW}, so one switch moves both). A user's newest account-status notice is kept
 * whatever its age (D-B8, review of #987). Dry run by default
 * (gauge {@code parkio_notification_notification_retention_dry_run_candidates}). A retention below
 * {@link #REDELIVERY_FLOOR} removes nothing.
 */
@Component
public class NotificationRetentionJob extends BatchedRetentionJob {

    static final String GAUGE = "parkio.notification.notification_retention.dry_run_candidates";

    /**
     * One notice per decision (D-B8) also holds for a replayed event: the event finds the notice by its derived id
     * and adds nothing, once its inbox row is gone too (30 days). The topics the events come on keep them for 30
     * days, and up to a 7-day segment roll longer, so a consumer offset reset can bring back an event up to 37 days
     * old. A notice younger than that must stay, or the replay would notify again. Below this floor a run removes
     * nothing and reports as in dry run, as analytics-service's purge of its raw events does.
     *
     * <p>The floor counts from the notice's time, that of its first event, the topics' 37 days from each event's
     * append: it assumes that the events of one decision are appended within about a day of the first, as
     * gamification-service appends the points and trust a decision moves when it handles the decision. A producer
     * whose relay stood still for longer, a later event, or a dead-letter re-drive (14 days and a 7-day roll after
     * the record was dead-lettered), can bring one back later than 38 days after the notice's time; the default
     * retention (90 days) leaves 52 days for that. Only a retention set near the floor is exposed.
     */
    static final Duration REDELIVERY_FLOOR = Duration.ofDays(38);

    /**
     * Older than the retention, and, when the notice names a case, older than the appeal window too. The metadata
     * is JSON text; a notice naming a case holds the key {@code "caseId"}.
     *
     * <p>Not the user's newest account-status notice, whatever its age: the account's status is told once per change
     * against that notice (D-B8), so with it gone an older status notice, or none, would decide whether the next
     * change is told. A restore notice going before the older suspension notice that names its case would leave the
     * suspension as the newest. Status notices are read as {@code NotificationJpaRepository.TELLS_ACCOUNT_STATUS}
     * reads them, newest by creation time, then id; the user's index on {@code (user_id, created_at)} finds a newer
     * one.
     */
    private static final String CANDIDATES = """
            FROM notifications n
            WHERE n.created_at < ?
              AND (n.created_at < ? OR n.metadata NOT LIKE '%"caseId"%')
              AND (NOT (n.metadata LIKE '%"messageKey":"accountSuspended"%'
                        OR n.metadata LIKE '%"messageKey":"accountRestored"%'
                        OR n.metadata LIKE '%"accountRestored":"true"%')
                   OR EXISTS (SELECT 1 FROM notifications newer
                              WHERE newer.user_id = n.user_id
                                AND (newer.created_at, newer.id) > (n.created_at, n.id)
                                AND (newer.metadata LIKE '%"messageKey":"accountSuspended"%'
                                     OR newer.metadata LIKE '%"messageKey":"accountRestored"%'
                                     OR newer.metadata LIKE '%"accountRestored":"true"%')))""";

    /**
     * C16 (V22): facts held for a decision whose notice never came, such as the claimer's points taken back when the
     * owner's undo was never told. They go with the notices they could have joined, counted with them.
     */
    private static final String HELD_FACTS = """
            FROM held_decision_facts
            WHERE held_at < ?""";

    private final JdbcTemplate jdbc;
    private final Duration appealWindow;

    public NotificationRetentionJob(
            JdbcTemplate jdbc, PlatformTransactionManager transactionManager, Clock clock, MeterRegistry meterRegistry,
            @Value("${parkio.notification.notification-retention.enabled:true}") boolean enabled,
            @Value("${parkio.notification.notification-retention.dry-run:true}") boolean dryRun,
            @Value("${parkio.notification.notification-retention.retention:P90D}") Duration retention,
            @Value("${parkio.notification.notification-retention.batch-size:500}") int batchSize,
            @Value("${parkio.notification.notification-retention.max-batches-per-run:20}") int maxBatchesPerRun,
            @Value("${parkio.notification.notification-retention.appeal-window:P30D}") Duration appealWindow) {
        super(GAUGE, "notifications", transactionManager, clock, meterRegistry,
                new RetentionSettings(enabled, dryRun, retention, batchSize), maxBatchesPerRun);
        if (appealWindow.isNegative()) {
            throw new IllegalArgumentException("notification retention appeal-window must not be negative");
        }
        this.jdbc = jdbc;
        this.appealWindow = appealWindow;
    }

    @Override
    protected Duration retentionFloor() {
        return REDELIVERY_FLOOR;
    }

    /** The appeal window a notice naming a case is kept for, at least. */
    public Duration appealWindow() {
        return appealWindow;
    }

    @Scheduled(fixedDelayString = "${parkio.lifecycle.retention.fixed-delay-ms:3600000}")
    public void scheduledRun() {
        runIfEnabled();
    }

    @Override
    protected long countCandidates(Instant now) {
        Long notices = jdbc.queryForObject("SELECT count(*) " + CANDIDATES, Long.class, cutoffs(now));
        Long held = jdbc.queryForObject("SELECT count(*) " + HELD_FACTS, Long.class, Timestamp.from(cutoff(now)));
        return (notices == null ? 0 : notices) + (held == null ? 0 : held);
    }

    /**
     * The oldest candidates, then their delivery attempts and themselves, and as many of the oldest held facts, in
     * the caller's transaction.
     */
    @Override
    protected int purgeBatch(Instant now, int limit) {
        int held = jdbc.update("DELETE FROM held_decision_facts WHERE id IN (SELECT id " + HELD_FACTS
                + " ORDER BY held_at, id LIMIT ?)", Timestamp.from(cutoff(now)), limit);
        Object[] cutoffs = cutoffs(now);
        List<UUID> ids = jdbc.queryForList("SELECT id " + CANDIDATES + " ORDER BY created_at, id LIMIT ?",
                UUID.class, cutoffs[0], cutoffs[1], limit);
        if (ids.isEmpty()) {
            return held;
        }
        String in = String.join(",", Collections.nCopies(ids.size(), "?"));
        Object[] args = ids.toArray();
        jdbc.update("DELETE FROM notification_delivery_attempts WHERE notification_id IN (" + in + ")", args);
        return held + jdbc.update("DELETE FROM notifications WHERE id IN (" + in + ")", args);
    }

    private Object[] cutoffs(Instant now) {
        Instant cutoff = cutoff(now);
        Instant caseCutoff = now.minus(appealWindow);
        return new Object[] {Timestamp.from(cutoff), Timestamp.from(caseCutoff.isBefore(cutoff) ? caseCutoff : cutoff)};
    }
}
