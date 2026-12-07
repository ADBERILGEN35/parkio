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
import java.time.Clock;
import java.util.ArrayList;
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
        jdbc.update("DELETE FROM idempotency_records WHERE user_id = ?", authUserId);
        // The shadow ledgers also serialize the subject into their JSON columns (evidence,
        // snapshots, evaluations, contributions); rewrite it there too, so no copy of the user id
        // survives an anonymized row.
        anonymizeSubject("trust_ledger", "subject_id", authUserId,
                "evidence_json", "previous_snapshot_json", "evaluation_json");
        anonymizeTrustSnapshot(authUserId);
        anonymizeSubject("fraud_evaluation_ledger", "subject_id", authUserId, "evaluation_snapshot_json");
        anonymizeSubject("pending_reward_ledger", "reward_subject_id", authUserId,
                "contribution_json", "evaluation_json");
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
        List<Map<String, Object>> open = jdbc.queryForList(
                "SELECT id, status FROM parking_spots WHERE owner_user_id = ? AND status IN (" + OPEN_STATUSES
                        + ") FOR UPDATE",
                authUserId);
        for (Map<String, Object> row : open) {
            UUID spotId = (UUID) row.get("id");
            ParkingSpotStatus previous = ParkingSpotStatus.valueOf((String) row.get("status"));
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

    private void anonymizeSubject(String table, String column, UUID authUserId, String... jsonColumns) {
        StringBuilder sql = new StringBuilder("UPDATE " + table + " SET " + column + " = ?");
        List<Object> args = new ArrayList<>(List.of(ERASED_USER_SENTINEL));
        for (String json : jsonColumns) {
            sql.append(", ").append(json).append(" = replace(").append(json).append(", ?, ?)");
            args.add(authUserId.toString());
            args.add(ERASED_USER_SENTINEL.toString());
        }
        sql.append(" WHERE ").append(column).append(" = ?");
        args.add(authUserId);
        jdbc.update(sql.toString(), args.toArray());
    }

    /**
     * Moves the user's trust snapshots to the sentinel. A snapshot's id is derived from its
     * subject ({@code TrustPersistenceMapper}), so the row is re-keyed to the sentinel-derived id
     * and its JSON rewritten; where the sentinel already holds a snapshot for that type and
     * domain, the user's row is deleted instead.
     */
    private void anonymizeTrustSnapshot(UUID authUserId) {
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT id, subject_type, trust_domain FROM trust_snapshot WHERE subject_id = ?", authUserId);
        for (Map<String, Object> row : rows) {
            String subjectType = (String) row.get("subject_type");
            String trustDomain = (String) row.get("trust_domain");
            UUID sentinelSnapshotId = UUID.nameUUIDFromBytes(
                    ("trust-snapshot|" + subjectType + "|" + ERASED_USER_SENTINEL + "|" + trustDomain)
                            .getBytes(StandardCharsets.UTF_8));
            int moved = jdbc.update("""
                    UPDATE trust_snapshot
                    SET id = ?, subject_id = ?, snapshot_json = replace(snapshot_json, ?, ?)
                    WHERE id = ?
                      AND NOT EXISTS (
                          SELECT 1 FROM trust_snapshot other
                          WHERE other.subject_type = ? AND other.trust_domain = ? AND other.subject_id = ?
                      )
                    """, sentinelSnapshotId, ERASED_USER_SENTINEL, authUserId.toString(),
                    ERASED_USER_SENTINEL.toString(), row.get("id"), subjectType, trustDomain,
                    ERASED_USER_SENTINEL);
            if (moved == 0) {
                jdbc.update("DELETE FROM trust_snapshot WHERE id = ?", row.get("id"));
            }
        }
    }
}
