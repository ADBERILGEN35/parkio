package com.parkio.gamification.infrastructure.persistence;

import com.parkio.gamification.application.port.ReversalMarkRepository;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

/**
 * {@link ReversalMarkRepository} on {@code trust_ledger_start}, {@code appeal_reversals} and
 * {@code claim_undo_marks} (PostgreSQL).
 */
@Component
public class ReversalMarkRepositoryAdapter implements ReversalMarkRepository {

    /** Parking stores the claim time and the claim event's time from one clock reading. */
    private static final long CLAIM_TIME_TOLERANCE_MS = 1000;

    private final JdbcTemplate jdbc;

    public ReversalMarkRepositoryAdapter(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Override
    public Optional<Instant> ledgerStartedAt() {
        List<Timestamp> rows = jdbc.queryForList("SELECT started_at FROM trust_ledger_start WHERE id = 1",
                Timestamp.class);
        return rows.isEmpty() || rows.get(0) == null ? Optional.empty() : Optional.of(rows.get(0).toInstant());
    }

    @Override
    public void recordAppealReversal(UUID caseId, UUID userId, String targetType, UUID spotId,
                                     UUID reversalEventId, Instant now) {
        jdbc.update("""
                INSERT INTO appeal_reversals (case_id, user_id, target_type, spot_id, reversal_event_id, created_at)
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT (case_id) DO NOTHING
                """, caseId, userId, targetType, spotId, reversalEventId, Timestamp.from(now));
    }

    @Override
    public boolean appealReversedForCase(UUID caseId) {
        return exists("SELECT EXISTS (SELECT 1 FROM appeal_reversals WHERE case_id = ?)", caseId);
    }

    @Override
    public boolean appealReversedForSpot(UUID spotId, UUID ownerId) {
        return exists("SELECT EXISTS (SELECT 1 FROM appeal_reversals WHERE spot_id = ? AND user_id = ?)",
                spotId, ownerId);
    }

    @Override
    public boolean claimUndoRecorded(UUID undoEventId) {
        return exists("SELECT EXISTS (SELECT 1 FROM claim_undo_marks WHERE undo_event_id = ?)", undoEventId);
    }

    @Override
    public void recordPendingClaimUndo(UUID undoEventId, UUID spotId, UUID claimerId, UUID ownerId,
                                       Instant claimedAt, Instant now) {
        jdbc.update("""
                INSERT INTO claim_undo_marks (undo_event_id, spot_id, claimer_user_id, owner_user_id, claimed_at,
                                              created_at)
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT (undo_event_id) DO NOTHING
                """, undoEventId, spotId, claimerId, ownerId, timestamp(claimedAt), Timestamp.from(now));
    }

    @Override
    public boolean claimCancelledByUndo(UUID claimEventId) {
        return exists("SELECT EXISTS (SELECT 1 FROM claim_undo_marks WHERE consumed_by_event_id = ?)",
                claimEventId);
    }

    @Override
    public boolean cancelClaimByPendingUndo(UUID spotId, UUID claimerId, Instant claimedAt, UUID claimEventId) {
        Timestamp at = timestamp(claimedAt);
        return jdbc.update("""
                UPDATE claim_undo_marks SET consumed_by_event_id = ?
                WHERE undo_event_id = (
                    SELECT undo_event_id FROM claim_undo_marks
                    WHERE spot_id = ? AND claimer_user_id = ? AND consumed_by_event_id IS NULL
                      AND (claimed_at IS NULL OR CAST(? AS TIMESTAMPTZ) IS NULL
                           OR abs(extract(epoch FROM (claimed_at - CAST(? AS TIMESTAMPTZ)))) * 1000 <= ?)
                    ORDER BY created_at
                    LIMIT 1
                    FOR UPDATE)
                """, claimEventId, spotId, claimerId, at, at, CLAIM_TIME_TOLERANCE_MS) > 0;
    }

    private boolean exists(String sql, Object... args) {
        return Boolean.TRUE.equals(jdbc.queryForObject(sql, Boolean.class, args));
    }

    private static Timestamp timestamp(Instant instant) {
        return instant == null ? null : Timestamp.from(instant);
    }
}
