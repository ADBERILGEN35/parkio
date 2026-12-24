package com.parkio.parking.application;

import com.parkio.parking.application.event.UserErasureRequestedEvent;
import com.parkio.parking.application.event.UserErasureRestoreReplayRequestedEvent;
import com.parkio.parking.application.port.ErasureAckOutbox;
import com.parkio.parking.application.port.ParkingOwnerFence;
import com.parkio.parking.domain.ParkingSpotStatus;
import com.parkio.parking.domain.event.UserErasureAcknowledgedEvent;
import com.parkio.parking.domain.event.UserErasureRestoreAcknowledgedEvent;
import com.parkio.parking.infrastructure.persistence.entity.ErasedUserTombstoneEntity;
import com.parkio.parking.infrastructure.persistence.jpa.ErasedUserTombstoneJpaRepository;
import java.nio.charset.StandardCharsets;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Instant;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.stream.Collectors;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Erases this service's user-keyed data and records the SUCCESS ACK in the transactional outbox
 * within the same transaction. Nothing is sent to auth from here: {@code ParkingOutboxRelay}
 * publishes the ACK only after the row has committed, and retries until the broker acks it
 * (docs/architecture/erasure-ack-outbox-contract.md).
 */
@Service
public class AccountErasureHandler {

    public static final UUID ERASED_USER_SENTINEL = UUID.fromString("00000000-0000-4000-8000-000000000001");
    public static final String SERVICE_NAME = "parking";

    /** Status-history reason of a spot that erasure ended because its owner's account was erased (#816). */
    public static final String REASON_OWNER_ERASED = "OWNER_ERASED";

    /** The statuses a spot can still leave, as a SQL list: the ones erasure ends. */
    private static final String OPEN_STATUSES = Arrays.stream(ParkingSpotStatus.values())
            .filter(status -> !status.isTerminal())
            .map(status -> "'" + status.name() + "'")
            .collect(Collectors.joining(", "));

    private static final Logger log = LoggerFactory.getLogger(AccountErasureHandler.class);

    private final ErasedUserTombstoneJpaRepository tombstones;
    private final JdbcTemplate jdbc;
    private final ErasureAckOutbox ackOutbox;
    private final ParkingOwnerFence ownerFence;
    private final Clock clock;

    public AccountErasureHandler(
            ErasedUserTombstoneJpaRepository tombstones,
            JdbcTemplate jdbc,
            ErasureAckOutbox ackOutbox,
            ParkingOwnerFence ownerFence,
            Clock clock) {
        this.tombstones = tombstones;
        this.jdbc = jdbc;
        this.ackOutbox = ackOutbox;
        this.ownerFence = ownerFence;
        this.clock = clock;
    }

    @Transactional
    public void handle(UserErasureRequestedEvent event) {
        eraseLocal(event.authUserId());
        ackOutbox.append(new UserErasureAcknowledgedEvent(
                ackEventId(event), event.erasureRequestId(), event.authUserId(),
                SERVICE_NAME, "SUCCESS", clock.instant()));
        log.info("erasure committed requestId={} service={} status=SUCCESS_QUEUED",
                event.erasureRequestId(), SERVICE_NAME);
    }

    /**
     * Replays one user's erasure for an isolated recovery and records the attempt-bound restore ACK
     * in the outbox within the same transaction (docs/architecture/erasure-restore-replay-contract.md).
     * The erase is the live one, so a replay is idempotent; the ACK echoes the attempt, dataset and
     * erasure-set digest it was asked for, and the coordinator decides whether they match.
     */
    @Transactional
    public void replayForRestore(UserErasureRestoreReplayRequestedEvent event) {
        eraseLocal(event.authUserId());
        ackOutbox.appendRestoreAck(new UserErasureRestoreAcknowledgedEvent(
                restoreAckEventId(event), event.recoveryAttemptId(), event.restoredDatasetId(),
                event.erasureSetDigest(), event.authUserId(), SERVICE_NAME, "SUCCESS", clock.instant()));
        log.info("erasure restore replay committed attempt={} service={} status=SUCCESS_QUEUED",
                event.recoveryAttemptId(), SERVICE_NAME);
    }

    /** One restore ACK per consumed replay event; a redelivery re-derives the same id. */
    static UUID restoreAckEventId(UserErasureRestoreReplayRequestedEvent event) {
        String key = event.eventId() + ":" + event.recoveryAttemptId() + ":" + event.authUserId() + ":"
                + SERVICE_NAME + ":restore-ack";
        return UUID.nameUUIDFromBytes(key.getBytes(StandardCharsets.UTF_8));
    }

    /**
     * One ACK per consumed request event: a redelivery of the same request event maps to the same
     * outbox row (appended once), while a coordinator replay, which carries a new request eventId,
     * queues a fresh ACK. Auth deduplicates ACKs by eventId and keys them by (request, service).
     */
    static UUID ackEventId(UserErasureRequestedEvent event) {
        String key = event.eventId() + ":" + event.erasureRequestId() + ":" + SERVICE_NAME + ":ack";
        return UUID.nameUUIDFromBytes(key.getBytes(StandardCharsets.UTF_8));
    }

    private void eraseLocal(UUID authUserId) {
        ownerFence.holdForErasure(authUserId);
        tombstones.save(new ErasedUserTombstoneEntity(authUserId, clock.instant()));
        jdbc.update("DELETE FROM parking_sessions WHERE user_id = ?", authUserId);
        jdbc.update("DELETE FROM parking_spot_claims WHERE user_id = ?", authUserId);
        jdbc.update("DELETE FROM parking_spot_search_logs WHERE searcher_user_id = ?", authUserId);
        jdbc.update("DELETE FROM parking_spot_view_logs WHERE viewer_user_id = ?", authUserId);
        jdbc.update("DELETE FROM parking_spot_verifications WHERE verifier_user_id = ?", authUserId);
        endOpenSpots(authUserId);
        // CL-N12 / F-10R: clear owner-authored free text so description/address do not survive erasure.
        // The version bump makes a copy another transaction loaded earlier fail its optimistic lock
        // instead of writing the owner id and photo back.
        jdbc.update(
                "UPDATE parking_spots SET owner_user_id = ?, media_id = NULL, description = NULL, address_text = NULL, "
                        + "version = version + 1 WHERE owner_user_id = ?",
                ERASED_USER_SENTINEL, authUserId);
        // Spots of others the person rejected as a moderator: the rejection stays, who decided it does not.
        jdbc.update("UPDATE parking_spots SET rejected_by = NULL, version = version + 1 WHERE rejected_by = ?", authUserId);
        jdbc.update("DELETE FROM idempotency_records WHERE user_id = ?", authUserId);
        deleteShadowRows(authUserId);
    }

    /**
     * Deletes the user's rows in the trust, fraud and reward shadow ledgers, the trust snapshot and
     * the calibration copies of the trust and fraud evaluations (owner decision D-C1). They are not
     * moved to {@link #ERASED_USER_SENTINEL}: their ids are name-based UUIDs of strings holding the
     * user id, so anyone with a candidate id could recompute them and find the rows again. The rows
     * are derived shadow data that nothing user-facing reads. The calibration copies go first: they
     * are found through the evaluation ids of the ledger rows deleted after them. The outcomes of
     * the user's spots stay, under the sentinel, and no shadow job claims them again.
     */
    private void deleteShadowRows(UUID authUserId) {
        jdbc.update("""
                DELETE FROM calibration_observation
                WHERE engine_type = 'TRUST'
                  AND source_evaluation_id IN (SELECT evaluation_id FROM trust_ledger WHERE subject_id = ?)
                """, authUserId);
        jdbc.update("""
                DELETE FROM calibration_observation
                WHERE engine_type = 'FRAUD'
                  AND source_evaluation_id IN (SELECT evaluation_id FROM fraud_evaluation_ledger WHERE subject_id = ?)
                """, authUserId);
        jdbc.update("DELETE FROM trust_ledger WHERE subject_id = ?", authUserId);
        jdbc.update("DELETE FROM trust_snapshot WHERE subject_id = ?", authUserId);
        jdbc.update("DELETE FROM fraud_evaluation_ledger WHERE subject_id = ?", authUserId);
        jdbc.update("DELETE FROM pending_reward_ledger WHERE reward_subject_id = ?", authUserId);
    }

    /**
     * Ends the user's open spots before their photos are cleared (#816). The parking domain cannot
     * load an open spot without its photo, so the expiry job, nearby search and the moderation
     * timeout job would fail on one. A spot waiting on moderation fails its review and a published
     * one expires ({@link ParkingSpotStatus#endedByOwnerErasure}). Each change bumps the version,
     * so a copy another transaction loaded earlier cannot write the spot back, and leaves a history
     * row with reason {@link #REASON_OWNER_ERASED}.
     *
     * <p>Nothing written here carries the time of the erasure. The tombstone keeps the user id with
     * that instant and is never purged, so a spot or history row stamped with it could be joined
     * back to the user. {@code updated_at} is left as it was. A pending spot's decision watermark
     * becomes at least its last update (a later watermark is kept); a published spot's expiry is
     * capped at its last update. The history row is stamped one microsecond after the spot's last
     * recorded change, so it still sorts last. A verdict still on its way changes nothing: an AI
     * result or a moderator decision checks for {@code REVIEW_FAILED} before it compares the
     * watermark, so it is ignored as {@code REVIEW_ALREADY_FAILED}.
     *
     * <p>No event is published and no outcome is evaluated: the spot did not fail or expire for
     * anything its report said. moderation-service closes the moderation of the owner's spots in its
     * own erasure handling instead (#841), with nothing from here: it knows each spot's owner from
     * {@code ParkingSpotCreated} (and from the owner's own cases), records the spot as ended
     * ({@code OWNER_ERASED}), closes its open cases, whoever opened them, and refuses a later
     * decision with {@code CASE_EXPIRED}. A spot created before moderation-service kept owners (its
     * V20) whose case carries no owner id, such as one an AI result or a report opened, is not
     * found there; an operator closes those once with the opt-in {@code OWNER_ERASED} re-emission
     * for the sentinel's spots ({@code ReviewFailureReemissionRunner}, mode
     * {@code ERASED_OWNER_SPOTS}), which this erasure does not run
     * (docs/operations/spot-moderation-lifecycle-runbook.md, "An erased owner's spots").
     */
    private void endOpenSpots(UUID authUserId) {
        // All of them, the taken ones too: a driver may be giving one back right now. The select below would not
        // see that the spot is open again, and it would stay open without its photo.
        jdbc.queryForList("SELECT id FROM parking_spots WHERE owner_user_id = ? ORDER BY id FOR UPDATE", authUserId);
        List<Map<String, Object>> open = jdbc.queryForList(
                "SELECT id, status FROM parking_spots WHERE owner_user_id = ? AND status IN (" + OPEN_STATUSES
                        + ") FOR UPDATE",
                authUserId);
        for (Map<String, Object> row : open) {
            endOpenSpot((UUID) row.get("id"), ParkingSpotStatus.valueOf((String) row.get("status")));
        }
    }

    /**
     * Ends a published spot without a photo whose time is up, as {@link #endOpenSpots} would have ended
     * it. Only an erasure clears a photo; before it locked the taken spots too, it could leave a spot open
     * that a driver gave back at the same moment. The domain cannot load such a row, so the expiry job
     * cannot expire it like any other.
     *
     * @return whether it ended the spot; one that another transaction holds is left for a later run
     */
    @Transactional
    public boolean endElapsedSpotWithoutPhoto(UUID spotId, Instant now) {
        List<String> status = jdbc.queryForList(
                "SELECT status FROM parking_spots WHERE id = ? AND media_id IS NULL AND status IN (" + OPEN_STATUSES
                        + ") AND expires_at < ? FOR UPDATE SKIP LOCKED",
                String.class, spotId, Timestamp.from(now));
        if (status.isEmpty()) {
            return false;
        }
        endOpenSpot(spotId, ParkingSpotStatus.valueOf(status.getFirst()));
        log.warn("Ended an open spot without a photo spotId={}: its owner's account was erased", spotId);
        return true;
    }

    private void endOpenSpot(UUID spotId, ParkingSpotStatus previous) {
        ParkingSpotStatus ended = previous.endedByOwnerErasure();
        if (previous.isPendingModeration()) {
            jdbc.update("UPDATE parking_spots SET status = ?, "
                    + "moderation_decided_at = GREATEST(moderation_decided_at, updated_at), "
                    + "version = version + 1 WHERE id = ?", ended.name(), spotId);
        } else {
            jdbc.update("UPDATE parking_spots SET status = ?, expires_at = LEAST(expires_at, updated_at), "
                    + "version = version + 1 WHERE id = ?", ended.name(), spotId);
        }
        jdbc.update("""
                INSERT INTO parking_spot_status_history (id, spot_id, previous_status, new_status, reason, created_at)
                SELECT ?, s.id, ?, ?, ?, GREATEST(s.updated_at,
                       (SELECT max(h.created_at) FROM parking_spot_status_history h WHERE h.spot_id = s.id))
                       + interval '1 microsecond'
                FROM parking_spots s WHERE s.id = ?
                """, UUID.randomUUID(), previous.name(), ended.name(), REASON_OWNER_ERASED, spotId);
    }
}
