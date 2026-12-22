package com.parkio.parking.infrastructure.lifecycle;

import com.parkio.parking.application.port.ModerationSpotHolds;
import com.parkio.parking.application.port.OutboxEventAppender;
import com.parkio.parking.application.port.ParkingOwnerFence;
import com.parkio.parking.domain.ParkingSpotStatus;
import com.parkio.parking.domain.event.ParkingSpotDeletedEvent;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Arrays;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicLong;
import java.util.stream.Collectors;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Deletes spots users shared, one period after they ended, with their status history, their verifications and
 * their view logs (which name the users who confirmed or opened them). Each deletion appends
 * {@link ParkingSpotDeletedEvent}, by which media-service deletes the photo. Imported parking records live in
 * tables of their own and are never read here.
 *
 * <p>A spot stays, and is looked at again at a later run, while something needs it:
 * <ul>
 *   <li>a row of another table that refers to it: decision audit, outcomes, outcome triggers, pending rewards.
 *       Those have retentions of their own, so with one of them in dry run its spots stay here too;</li>
 *   <li>moderation: a waiting case, a decision that can still be appealed, an open appeal. Only
 *       moderation-service knows; without a clear answer from it nothing is deleted.</li>
 * </ul>
 *
 * <p>Each spot goes in a transaction of its own that holds the owner's erasure fence and the spot row, and reads
 * the conditions again. moderation-service is asked before, outside any transaction. In the seconds between, a
 * report can still open a case: on the photo, or on a spot whose end moderation-service did not record. Such a
 * case then has no spot, and no photo after media-service's removal grace.
 */
@Component
public class EndedSpotRetention implements RecordGroupRetention {

    private static final Logger log = LoggerFactory.getLogger(EndedSpotRetention.class);

    /** Bounds a dry run, and a run in which moderation-service holds many spots: 10,000 spots looked at. */
    static final int MAX_PAGES_PER_RUN = 50;

    /**
     * Condition on {@code ps}; two {@code ?}, both the cutoff. {@code updated_at} is never before the end and is
     * what the index has; an erasure ends spots without touching it, so the history has the last word.
     */
    private static final String DUE = """
            ps.status IN (%s) AND ps.updated_at < ?
              AND NOT EXISTS (SELECT 1 FROM parking_spot_status_history h WHERE h.spot_id = ps.id AND h.created_at >= ?)
              AND NOT EXISTS (SELECT 1 FROM decision_audit d WHERE d.parking_spot_id = ps.id)
              AND NOT EXISTS (SELECT 1 FROM outcome_history o WHERE o.parking_spot_id = ps.id)
              AND NOT EXISTS (SELECT 1 FROM outcome_evaluation_triggers t WHERE t.parking_spot_id = ps.id)
              AND NOT EXISTS (SELECT 1 FROM pending_reward_ledger r WHERE r.source_parking_spot_id = ps.id)
            """.formatted(Arrays.stream(ParkingSpotStatus.values())
            .filter(ParkingSpotStatus::isTerminal)
            .map(status -> "'" + status.name() + "'")
            .collect(Collectors.joining(", ")));

    static final String PAGE = "SELECT ps.id, ps.owner_user_id, ps.media_id, ps.updated_at FROM parking_spots ps"
            + " WHERE " + DUE + " AND (ps.updated_at, ps.id) > (?, ?) ORDER BY ps.updated_at, ps.id LIMIT ?";

    private static final String LOCK_SPOT = "SELECT ps.media_id FROM parking_spots ps"
            + " WHERE ps.id = ? AND ps.owner_user_id = ? AND " + DUE + " FOR UPDATE OF ps SKIP LOCKED";

    /**
     * With the spot, in this order: an account erasure deletes a user's view logs, then the verifications, under
     * that user's fence and not the spot owner's. The view logs have no foreign key to the spot, the others do.
     */
    private static final List<String> ROWS_OF_THE_SPOT =
            List.of("parking_spot_view_logs", "parking_spot_verifications", "parking_spot_status_history");

    private final JdbcTemplate jdbc;
    private final ParkingOwnerFence ownerFence;
    private final ModerationSpotHolds moderation;
    private final OutboxEventAppender outbox;
    private final TransactionTemplate transactions;
    private final Clock clock;
    private final ParkingRecordRetentionJob.Settings settings;
    private final AtomicLong held = new AtomicLong();
    private final Counter unanswered;

    public EndedSpotRetention(
            JdbcTemplate jdbc,
            ParkingOwnerFence ownerFence,
            ModerationSpotHolds moderation,
            OutboxEventAppender outbox,
            PlatformTransactionManager transactionManager,
            Clock clock,
            MeterRegistry meters,
            @Value("${parkio.parking.retention.ended-spots-enabled:true}") boolean enabled,
            @Value("${parkio.parking.retention.ended-spots-dry-run:true}") boolean dryRun,
            @Value("${parkio.parking.retention.ended-spots:P365D}") Duration retention,
            @Value("${parkio.parking.retention.ended-spots-batch-size:500}") int batchSize) {
        this.jdbc = jdbc;
        this.ownerFence = ownerFence;
        this.moderation = moderation;
        this.outbox = outbox;
        this.transactions = new TransactionTemplate(transactionManager);
        this.transactions.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        this.clock = clock;
        this.settings = new ParkingRecordRetentionJob.Settings(enabled, dryRun, retention, batchSize);
        Gauge.builder("parkio.parking.ended_spot_retention.held", held, AtomicLong::get)
                .description("Ended spots past the period that moderation-service still needs (last complete run)")
                .register(meters);
        this.unanswered = Counter.builder("parkio.parking.ended_spot_retention.moderation_unanswered")
                .description("Runs cut short because moderation-service gave no clear answer")
                .register(meters);
    }

    @Override
    public String name() {
        return "ended-spot-retention";
    }

    @Override
    public ParkingRecordRetentionJob.Settings settings() {
        return settings;
    }

    /** Spots, status history, verifications and view logs. Without an answer it fails, so the gauge keeps its number. */
    @Override
    public long countRows(Instant cutoff) {
        long[] rows = {0};
        ModerationSpotHolds.HoldsUnknownException unknown = forEachPage(cutoff, free -> {
            Object[] ids = free.stream().map(DueSpot::id).toArray();
            rows[0] += ids.length;
            for (String table : ROWS_OF_THE_SPOT) {
                rows[0] += jdbc.query(connection -> {
                    var statement = connection.prepareStatement(
                            "SELECT count(*) FROM " + table + " WHERE spot_id = ANY (?)");
                    statement.setArray(1, connection.createArrayOf("uuid", ids));
                    return statement;
                }, (row, index) -> row.getLong(1)).get(0);
            }
            return true;
        });
        if (unknown != null) {
            throw unknown;
        }
        return rows[0];
    }

    /** The batch size counts spots. */
    @Override
    public long deleteBatch(Instant cutoff, int batchSize) {
        long[] deleted = {0, 0};
        ModerationSpotHolds.HoldsUnknownException unknown = forEachPage(cutoff, free -> {
            for (DueSpot spot : free) {
                if (deleted[0] == batchSize) {
                    return false;
                }
                try {
                    Long rows = transactions.execute(status -> delete(spot, Timestamp.from(cutoff)));
                    if (rows != null && rows > 0) {
                        deleted[0]++;
                        deleted[1] += rows;
                    }
                } catch (RuntimeException failure) {
                    // One spot's failure must not stop the others; the next run tries it again.
                    log.warn("ended-spot-retention left spotId={} cause={}", spot.id(), failure.toString());
                }
            }
            return deleted[0] < batchSize;
        });
        if (unknown != null) {
            log.warn("ended-spot-retention stopped after {} spots: {}", deleted[0], unknown.getMessage());
        }
        return deleted[1];
    }

    /**
     * Hands the due spots moderation-service does not hold to {@code work}, a page at a time and the longest
     * ended first, until it returns false.
     *
     * @return why the run stopped early, or null
     */
    private ModerationSpotHolds.HoldsUnknownException forEachPage(Instant cutoff, PageWork work) {
        Timestamp before = Timestamp.from(cutoff);
        Timestamp afterUpdated = new Timestamp(0);
        UUID afterId = new UUID(0, 0);
        long heldSpots = 0;
        for (int page = 0; page < MAX_PAGES_PER_RUN; page++) {
            List<DueSpot> due = jdbc.query(PAGE, (row, index) -> new DueSpot(row.getObject("id", UUID.class),
                            row.getObject("owner_user_id", UUID.class), row.getObject("media_id", UUID.class),
                            row.getTimestamp("updated_at")),
                    before, before, afterUpdated, afterId, ModerationSpotHolds.MAX_IDS_PER_QUESTION);
            if (due.isEmpty()) {
                break;
            }
            Set<UUID> needed;
            try {
                needed = moderation.heldSpots(due.stream()
                        .map(spot -> new ModerationSpotHolds.AskedSpot(spot.id(), spot.mediaId())).toList());
            } catch (ModerationSpotHolds.HoldsUnknownException unknown) {
                unanswered.increment();
                return unknown;
            }
            List<DueSpot> free = due.stream().filter(spot -> !needed.contains(spot.id())).toList();
            heldSpots += due.size() - free.size();
            if (!work.accept(free) || due.size() < ModerationSpotHolds.MAX_IDS_PER_QUESTION) {
                break;
            }
            afterUpdated = due.get(due.size() - 1).updatedAt();
            afterId = due.get(due.size() - 1).id();
        }
        held.set(heldSpots);
        return null;
    }

    private long delete(DueSpot spot, Timestamp before) {
        jdbc.queryForObject("SELECT set_config('lock_timeout', '5s', true)", String.class);
        if (!ownerFence.admitWrite(spot.ownerUserId())) {
            return 0; // the owner's erasure is taking the spot over; the next run finds it under the erased-user id
        }
        List<LockedSpot> locked = jdbc.query(LOCK_SPOT,
                (row, index) -> new LockedSpot(row.getObject("media_id", UUID.class)),
                spot.id(), spot.ownerUserId(), before, before);
        if (locked.isEmpty()) {
            return 0;
        }
        long rows = 0;
        for (String table : ROWS_OF_THE_SPOT) {
            rows += jdbc.update("DELETE FROM " + table + " WHERE spot_id = ?", spot.id());
        }
        rows += jdbc.update("DELETE FROM parking_spots WHERE id = ?", spot.id());
        outbox.append(ParkingSpotDeletedEvent.of(spot.id(), locked.get(0).mediaId(), clock.instant()));
        return rows;
    }

    private interface PageWork {
        /** @return false when the run has done enough */
        boolean accept(List<DueSpot> spots);
    }

    private record DueSpot(UUID id, UUID ownerUserId, UUID mediaId, Timestamp updatedAt) {
    }

    private record LockedSpot(UUID mediaId) {
    }
}
