package com.parkio.parking.infrastructure.lifecycle;

import com.parkio.parking.application.port.ParkingOwnerFence;
import com.parkio.parking.domain.ParkingSpotStatus;
import com.parkio.parking.infrastructure.persistence.OutcomeHistoryPeriod;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.Arrays;
import java.util.List;
import java.util.UUID;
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
 * {@code outcome-history-retention}: the outcomes of a spot and every shadow row made from them (trust ledger,
 * fraud ledger, pending rewards, their calibration copies and attempts rows). The unit is the spot: the reward
 * claim asks whether the spot has a reward row, so with only some of its outcomes gone another one would be
 * rewarded again. A spot is due when it has ended, its newest outcome is older than the period and no outcome
 * trigger of it is waiting.
 *
 * <p>The trust snapshots stay: a reporter keeps the trust their deleted rows earned, and
 * {@code TrustShadowApplicationService} goes on from there.
 *
 * <p>Locks, in this order: the owner's fence (an account erasure deletes the same rows), the spot (no new
 * outcome can be written), its outcomes (no shadow job is reading them, none can write a row for them), then the
 * ledger rows before their calibration copies, as the clean-up of erased users takes them. A spot or an outcome
 * another transaction holds leaves the whole spot for a later run.
 */
@Component
public class OutcomeHistoryRetention implements RecordGroupRetention {

    private static final Logger log = LoggerFactory.getLogger(OutcomeHistoryRetention.class);

    /** Condition on {@code ps}; one {@code ?}, the cutoff. */
    private static final String DUE = """
            ps.status IN (%s)
              AND NOT EXISTS (SELECT 1 FROM outcome_history newer
                              WHERE newer.parking_spot_id = ps.id AND newer.evaluated_at >= ?)
              AND NOT EXISTS (SELECT 1 FROM outcome_evaluation_triggers waiting
                              WHERE waiting.parking_spot_id = ps.id
                                AND waiting.processed = false AND waiting.dead_lettered = false)
            """.formatted(Arrays.stream(ParkingSpotStatus.values())
            .filter(ParkingSpotStatus::isTerminal)
            .map(status -> "'" + status.name() + "'")
            .collect(Collectors.joining(", ")));

    private static final String COUNT = """
            WITH outcomes AS (
                SELECT o.id FROM outcome_history o WHERE o.parking_spot_id IN (
                    SELECT oh.parking_spot_id FROM outcome_history oh JOIN parking_spots ps ON ps.id = oh.parking_spot_id
                    WHERE oh.evaluated_at < ? AND %s)
            )
            SELECT (SELECT count(*) FROM outcomes)
                 + (SELECT count(*) FROM trust_ledger WHERE source_outcome_record_id IN (SELECT id FROM outcomes))
                 + (SELECT count(*) FROM fraud_evaluation_ledger
                    WHERE source_outcome_record_id IN (SELECT id FROM outcomes))
                 + (SELECT count(*) FROM pending_reward_ledger
                    WHERE source_outcome_record_id IN (SELECT id FROM outcomes))
            """.formatted(DUE);

    private static final String OLDEST_SPOTS = """
            SELECT ps.id, ps.owner_user_id FROM outcome_history oh JOIN parking_spots ps ON ps.id = oh.parking_spot_id
            WHERE oh.evaluated_at < ? AND %s
            GROUP BY ps.id, ps.owner_user_id
            ORDER BY min(oh.evaluated_at), ps.id
            LIMIT ?
            """.formatted(DUE);

    /** Under the same owner: the fence that is held is that user's. */
    private static final String LOCK_SPOT = """
            SELECT ps.id FROM parking_spots ps WHERE ps.id = ? AND ps.owner_user_id = ? AND %s
            FOR UPDATE OF ps SKIP LOCKED
            """.formatted(DUE);

    private static final String LEDGER = """
            WITH doomed AS (
                SELECT l.id, l.evaluation_id FROM %1$s l JOIN outcome_history oh ON oh.id = l.source_outcome_record_id
                WHERE oh.parking_spot_id = ? FOR UPDATE OF l
            ), copies AS (
                DELETE FROM calibration_observation c USING doomed d
                WHERE c.engine_type = '%2$s' AND c.source_evaluation_id = d.evaluation_id
            )
            DELETE FROM %1$s l USING doomed d WHERE l.id = d.id
            """;
    private static final String TRUST_LEDGER = LEDGER.formatted("trust_ledger", "TRUST");
    private static final String FRAUD_LEDGER = LEDGER.formatted("fraud_evaluation_ledger", "FRAUD");

    private static final String REWARD_LEDGER = """
            DELETE FROM pending_reward_ledger r USING outcome_history oh
            WHERE oh.id = r.source_outcome_record_id AND oh.parking_spot_id = ?
            """;

    private final JdbcTemplate jdbc;
    private final ParkingOwnerFence ownerFence;
    private final TransactionTemplate transactions;
    private final ParkingRecordRetentionJob.Settings settings;

    public OutcomeHistoryRetention(
            JdbcTemplate jdbc,
            ParkingOwnerFence ownerFence,
            PlatformTransactionManager transactionManager,
            OutcomeHistoryPeriod period,
            @Value("${parkio.lifecycle.outcome-history-retention.enabled:true}") boolean enabled,
            @Value("${parkio.lifecycle.outcome-history-retention.dry-run:true}") boolean dryRun,
            @Value("${parkio.lifecycle.outcome-history-retention.batch-size:500}") int batchSize) {
        this.jdbc = jdbc;
        this.ownerFence = ownerFence;
        this.transactions = new TransactionTemplate(transactionManager);
        this.transactions.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        this.settings = new ParkingRecordRetentionJob.Settings(enabled, dryRun, period.retention(), batchSize);
    }

    @Override
    public String name() {
        return "outcome-history-retention";
    }

    @Override
    public ParkingRecordRetentionJob.Settings settings() {
        return settings;
    }

    @Override
    public long countRows(Instant cutoff) {
        Timestamp before = Timestamp.from(cutoff);
        Long rows = jdbc.queryForObject(COUNT, Long.class, before, before);
        return rows == null ? 0 : rows;
    }

    /** The batch size counts spots. */
    @Override
    public long deleteBatch(Instant cutoff, int batchSize) {
        Timestamp before = Timestamp.from(cutoff);
        List<DueSpot> due = jdbc.query(OLDEST_SPOTS,
                (row, index) -> new DueSpot(row.getObject("id", UUID.class), row.getObject("owner_user_id", UUID.class)),
                before, before, batchSize);
        long deleted = 0;
        int left = 0;
        for (DueSpot spot : due) {
            try {
                Long rows = transactions.execute(status -> deleteSpotsOutcomes(spot, before));
                if (rows == null || rows == 0) {
                    left++;
                } else {
                    deleted += rows;
                }
            } catch (RuntimeException failure) {
                // One spot's failure must not stop the others; the next run tries it again.
                left++;
                log.warn("outcome-history-retention left spotId={} cause={}", spot.id(), failure.toString());
            }
        }
        if (left > 0) {
            log.info("outcome-history-retention left {} of {} spots for a later run", left, due.size());
        }
        return deleted;
    }

    private long deleteSpotsOutcomes(DueSpot spot, Timestamp before) {
        jdbc.queryForObject("SELECT set_config('lock_timeout', '5s', true)", String.class);
        if (!ownerFence.admitWrite(spot.ownerUserId())) {
            return 0;
        }
        if (jdbc.queryForList(LOCK_SPOT, UUID.class, spot.id(), spot.ownerUserId(), before).isEmpty()) {
            return 0;
        }
        Integer outcomes = jdbc.queryForObject(
                "SELECT count(*) FROM outcome_history WHERE parking_spot_id = ?", Integer.class, spot.id());
        int locked = jdbc.queryForList(
                "SELECT id FROM outcome_history WHERE parking_spot_id = ? FOR UPDATE SKIP LOCKED",
                UUID.class, spot.id()).size();
        if (outcomes == null || locked != outcomes) {
            return 0;
        }
        return (long) jdbc.update(TRUST_LEDGER, spot.id())
                + jdbc.update(FRAUD_LEDGER, spot.id())
                + jdbc.update(REWARD_LEDGER, spot.id())
                + jdbc.update("DELETE FROM outcome_history WHERE parking_spot_id = ?", spot.id());
    }

    private record DueSpot(UUID id, UUID ownerUserId) {
    }
}
