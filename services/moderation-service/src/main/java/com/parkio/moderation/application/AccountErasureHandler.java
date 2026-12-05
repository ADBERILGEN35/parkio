package com.parkio.moderation.application;

import com.parkio.moderation.application.event.UserErasureRequestedEvent;
import com.parkio.moderation.application.event.UserErasureRestoreReplayRequestedEvent;
import com.parkio.moderation.application.port.ErasureAckOutbox;
import com.parkio.moderation.application.port.ModerationOwnerFence;
import com.parkio.moderation.application.port.SpotModerationLock;
import com.parkio.moderation.domain.event.UserErasureAcknowledgedEvent;
import com.parkio.moderation.domain.event.UserErasureRestoreAcknowledgedEvent;
import com.parkio.moderation.infrastructure.persistence.entity.ErasedUserTombstoneEntity;
import com.parkio.moderation.infrastructure.persistence.jpa.ErasedUserTombstoneJpaRepository;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Erases this service's user-keyed data and records the SUCCESS ACK in the transactional outbox
 * within the same transaction. Nothing is sent to auth from here: {@code ModerationOutboxRelay}
 * publishes the ACK only after the row has committed, and retries until the broker acks it
 * (docs/architecture/erasure-ack-outbox-contract.md).
 *
 * <p>Before the user id is rewritten, the user's open spot cases are closed (#841): parking-service
 * ends the erased owner's open spots and publishes no event (#816), so moderation-service would
 * otherwise never hear that those spots take no decision any more.
 */
@Service
public class AccountErasureHandler {

    public static final UUID ERASED_USER_SENTINEL = UUID.fromString("00000000-0000-4000-8000-000000000001");
    public static final String SERVICE_NAME = "moderation";
    /**
     * Why erasure ended a spot's moderation (#841): parking-service's status-history reason for the
     * spots erasure ends (#816). Recorded as the spot's failure and as its cases' expiry reason.
     */
    public static final String REASON_OWNER_ERASED = "OWNER_ERASED";

    private static final Logger log = LoggerFactory.getLogger(AccountErasureHandler.class);

    /**
     * The order erasure locks spots in: ascending spot id, compared as unsigned bytes, which is how
     * PostgreSQL sorts uuids (V19 locks the spots of earlier erasures with {@code ORDER BY} in the
     * same order). Every other use case locks one spot, so one fixed order keeps two transactions
     * that lock several spots from deadlocking.
     */
    static final Comparator<UUID> SPOT_LOCK_ORDER = Comparator
            .comparing(UUID::getMostSignificantBits, Long::compareUnsigned)
            .thenComparing(UUID::getLeastSignificantBits, Long::compareUnsigned);

    /** The spots on which the user has an open spot case, with the earliest such case's opening time. */
    private static final String SPOTS_WITH_AN_OPEN_CASE_OF = """
            SELECT target_id, min(opened_at) AS opened_at FROM moderation_cases
            WHERE target_type = 'PARKING_SPOT' AND owner_user_id = ? AND status IN ('OPEN', 'IN_REVIEW')
            GROUP BY target_id
            """;

    /**
     * Records that the spot's moderation ended, while the user still has an open case on it, stamped
     * with the latest change of those cases. A spot that already has a failure keeps it (#814).
     */
    private static final String RECORD_SPOT_ENDED = """
            INSERT INTO spot_review_failures (parking_spot_id, reason, failed_at, recorded_at)
            SELECT target_id, ?, max(GREATEST(opened_at, updated_at)), max(GREATEST(opened_at, updated_at))
            FROM moderation_cases
            WHERE target_type = 'PARKING_SPOT' AND target_id = ? AND owner_user_id = ?
              AND status IN ('OPEN', 'IN_REVIEW')
            GROUP BY target_id
            ON CONFLICT (parking_spot_id) DO NOTHING
            """;

    /**
     * Closes every open case on a spot whose moderation ended as EXPIRED, with the spot's recorded
     * reason, at the case's own last change. The version bump makes a copy another transaction
     * loaded earlier (an assignment, which takes no spot lock) fail its optimistic lock.
     */
    private static final String EXPIRE_OPEN_SPOT_CASES = """
            UPDATE moderation_cases
            SET status = 'EXPIRED',
                expiry_reason = (SELECT f.reason FROM spot_review_failures f WHERE f.parking_spot_id = ?),
                resolved_at = GREATEST(opened_at, updated_at),
                updated_at = GREATEST(opened_at, updated_at),
                version = version + 1
            WHERE target_type = 'PARKING_SPOT' AND target_id = ? AND status IN ('OPEN', 'IN_REVIEW')
              AND EXISTS (SELECT 1 FROM spot_review_failures f WHERE f.parking_spot_id = moderation_cases.target_id)
            """;

    /** The same for the open cases of the photos linked to the spot (#821), which close on the media. */
    private static final String EXPIRE_OPEN_PHOTO_CASES = """
            UPDATE moderation_cases
            SET status = 'EXPIRED',
                expiry_reason = (SELECT f.reason FROM spot_review_failures f WHERE f.parking_spot_id = ?),
                resolved_at = GREATEST(opened_at, updated_at),
                updated_at = GREATEST(opened_at, updated_at),
                version = version + 1
            WHERE target_type = 'MEDIA' AND status IN ('OPEN', 'IN_REVIEW')
              AND target_id IN (SELECT l.media_id FROM media_spot_links l
                                JOIN spot_review_failures f ON f.parking_spot_id = l.parking_spot_id
                                WHERE l.parking_spot_id = ?)
            """;

    private final ErasedUserTombstoneJpaRepository tombstones;
    private final JdbcTemplate jdbc;
    private final ErasureAckOutbox ackOutbox;
    private final ModerationOwnerFence ownerFence;
    private final SpotModerationLock spotLock;
    private final Clock clock;

    public AccountErasureHandler(
            ErasedUserTombstoneJpaRepository tombstones,
            JdbcTemplate jdbc,
            ErasureAckOutbox ackOutbox,
            ModerationOwnerFence ownerFence,
            SpotModerationLock spotLock,
            Clock clock) {
        this.tombstones = tombstones;
        this.jdbc = jdbc;
        this.ackOutbox = ackOutbox;
        this.ownerFence = ownerFence;
        this.spotLock = spotLock;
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

    /** A spot with an open case of the erased owner, and that case's opening time. */
    record SpotToClose(UUID spotId, Instant openedAt) {
    }

    private void eraseLocal(UUID authUserId) {
        ownerFence.holdForErasure(authUserId);
        tombstones.save(new ErasedUserTombstoneEntity(authUserId, clock.instant()));
        // Before the owner id below becomes the sentinel: afterwards these cases are no longer the user's.
        closeOpenSpotCases(authUserId);
        // Unconditional rewrites: V14 exempts sentinel rows from the reporter/appellant uniqueness,
        // so a second erased user whose rows coincide with existing sentinel rows is still fully
        // anonymized (the former NOT EXISTS guards skipped such rows and left the user id behind).
        jdbc.update("UPDATE user_reports SET reporter_user_id = ? WHERE reporter_user_id = ?",
                ERASED_USER_SENTINEL, authUserId);
        jdbc.update("UPDATE user_reports SET target_id = ? WHERE target_type = 'USER' AND target_id = ?",
                ERASED_USER_SENTINEL, authUserId);
        jdbc.update("UPDATE moderation_cases SET owner_user_id = ? WHERE owner_user_id = ?",
                ERASED_USER_SENTINEL, authUserId);
        jdbc.update("UPDATE moderation_cases SET target_id = ? WHERE target_type = 'USER' AND target_id = ?",
                ERASED_USER_SENTINEL, authUserId);
        jdbc.update("UPDATE moderation_cases SET assigned_moderator_id = ? WHERE assigned_moderator_id = ?",
                ERASED_USER_SENTINEL, authUserId);
        jdbc.update("UPDATE appeals SET appeal_user_id = ? WHERE appeal_user_id = ?",
                ERASED_USER_SENTINEL, authUserId);
        jdbc.update("UPDATE user_violations SET user_id = ? WHERE user_id = ?",
                ERASED_USER_SENTINEL, authUserId);
    }

    /**
     * Closes the user's open spot cases (#841). parking-service ends an erased owner's open spots
     * in its own erasure transaction ({@code REVIEW_FAILED} or {@code EXPIRED}, reason
     * {@code OWNER_ERASED}) and publishes no event (#816), and it ignores any later moderator
     * decision about them. So, for each spot on which the user has an open case, this:
     * <ol>
     *   <li>takes the spot's lock first, like every use case that writes a spot's case (#814), in
     *       {@link #SPOT_LOCK_ORDER}. Nothing here calls another service;</li>
     *   <li>records the spot in {@code spot_review_failures} with reason {@link #REASON_OWNER_ERASED}
     *       (a failure already recorded is kept). moderation-service then refuses every later
     *       decision on the spot with 409 {@code CASE_EXPIRED}, from the case list and from the
     *       queue, a decision that loaded the case before this committed included, and opens no new
     *       case for it;</li>
     *   <li>closes the spot's open cases as {@code EXPIRED} with the spot's reason, and the open
     *       cases of the photos linked to the spot ({@code media_spot_links}) on the media, as a
     *       review failure does (#814). Nobody decided: no decision is recorded and no event sent.</li>
     * </ol>
     *
     * <p>Nothing written here carries the time of the erasure (#816 / #837 rule). The tombstone keeps
     * the user id with that instant and is never purged, so a row stamped with it could be joined
     * back to the user. A case closes at its own last change ({@code GREATEST(opened_at, updated_at)},
     * as {@code resolved_at} and {@code updated_at}), the spot's failure is stamped with the latest of
     * those, and a lock row this has to create gets the case's opening time. None of it reads the
     * clock. The log line carries counts only.
     *
     * <p>Idempotent: a redelivered request, a coordinator replay or a restore replay finds no open
     * case of the user. A case is found only when it carries the owner's id, which only a case opened
     * from a community rejection or verification does: a case an AI result or a report opened is not
     * reached (docs/operations/spot-moderation-lifecycle-runbook.md, "An erased owner's spots").
     */
    private void closeOpenSpotCases(UUID authUserId) {
        List<SpotToClose> spots = new ArrayList<>(jdbc.query(SPOTS_WITH_AN_OPEN_CASE_OF,
                (rs, rowNum) -> new SpotToClose(rs.getObject("target_id", UUID.class),
                        rs.getTimestamp("opened_at").toInstant()),
                authUserId));
        if (spots.isEmpty()) {
            return;
        }
        spots.sort(Comparator.comparing(SpotToClose::spotId, SPOT_LOCK_ORDER));
        int spotCases = 0;
        int photoCases = 0;
        for (SpotToClose spot : spots) {
            spotLock.lock(spot.spotId(), spot.openedAt());
            jdbc.update(RECORD_SPOT_ENDED, REASON_OWNER_ERASED, spot.spotId(), authUserId);
            spotCases += jdbc.update(EXPIRE_OPEN_SPOT_CASES, spot.spotId(), spot.spotId());
            photoCases += jdbc.update(EXPIRE_OPEN_PHOTO_CASES, spot.spotId(), spot.spotId());
        }
        log.info("erasure closed open spot cases spots={} spotCases={} photoCases={}",
                spots.size(), spotCases, photoCases);
    }
}
