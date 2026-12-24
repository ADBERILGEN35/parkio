package com.parkio.moderation.application;

import com.parkio.moderation.application.event.UserErasureRequestedEvent;
import com.parkio.moderation.application.event.UserErasureRestoreReplayRequestedEvent;
import com.parkio.moderation.application.port.ErasureAckOutbox;
import com.parkio.moderation.application.port.ModerationOwnerFence;
import com.parkio.moderation.domain.event.UserErasureAcknowledgedEvent;
import com.parkio.moderation.domain.event.UserErasureRestoreAcknowledgedEvent;
import com.parkio.moderation.infrastructure.persistence.entity.ErasedUserTombstoneEntity;
import com.parkio.moderation.infrastructure.persistence.jpa.ErasedUserTombstoneJpaRepository;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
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
 * <p>Before the user id is rewritten, the moderation of the user's spots is closed (#841,
 * {@link SpotOwners#closeSpotsOfErasedOwner}): parking-service ends the erased owner's open spots
 * and publishes no event (#816), so moderation-service would otherwise never hear that those spots
 * take no decision any more.
 */
@Service
public class AccountErasureHandler {

    public static final UUID ERASED_USER_SENTINEL = UUID.fromString("00000000-0000-4000-8000-000000000001");
    public static final String SERVICE_NAME = "moderation";

    private static final Logger log = LoggerFactory.getLogger(AccountErasureHandler.class);

    private final ErasedUserTombstoneJpaRepository tombstones;
    private final JdbcTemplate jdbc;
    private final ErasureAckOutbox ackOutbox;
    private final ModerationOwnerFence ownerFence;
    private final SpotOwners spotOwners;
    private final Clock clock;

    public AccountErasureHandler(
            ErasedUserTombstoneJpaRepository tombstones,
            JdbcTemplate jdbc,
            ErasureAckOutbox ackOutbox,
            ModerationOwnerFence ownerFence,
            SpotOwners spotOwners,
            Clock clock) {
        this.tombstones = tombstones;
        this.jdbc = jdbc;
        this.ackOutbox = ackOutbox;
        this.ownerFence = ownerFence;
        this.spotOwners = spotOwners;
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
        // Before the owner id below becomes the sentinel: afterwards the owner's cases are no longer theirs.
        SpotOwners.Closed closed = spotOwners.closeSpotsOfErasedOwner(authUserId);
        if (closed.spots() > 0) {
            // Counts only: no spot or user id, and no time (#816 / #837).
            log.info("erasure closed the moderation of the owner's spots spots={} spotCases={} photoCases={}",
                    closed.spots(), closed.spotCases(), closed.photoCases());
        }
        // The words the user wrote in reports and appeals are deleted, not only detached from them: while the
        // user id still finds them, before it becomes the sentinel below. An appeal it rewrites gets a new
        // version, as a case does: a copy an admin loaded before the erasure then fails its version check instead
        // of resolving the appeal and naming the erased appellant in its events.
        jdbc.update("UPDATE user_reports SET description = NULL WHERE reporter_user_id = ?", authUserId);
        jdbc.update("UPDATE appeals SET note = NULL, version = version + 1 WHERE appeal_user_id = ?", authUserId);
        // Where the user decided as staff, their id leaves the record; the decision, its time, its outcome and
        // its note stay.
        jdbc.update("UPDATE appeals SET resolver_moderator_id = ?, version = version + 1 "
                        + "WHERE resolver_moderator_id = ?",
                ERASED_USER_SENTINEL, authUserId);
        jdbc.update("UPDATE moderation_decisions SET moderator_id = ? WHERE moderator_id = ?",
                ERASED_USER_SENTINEL, authUserId);
        jdbc.update("UPDATE sharer_case_links SET opened_by = ? WHERE opened_by = ?",
                ERASED_USER_SENTINEL, authUserId);
        // Unconditional rewrites: V14 exempts sentinel rows from the reporter/appellant uniqueness,
        // so a second erased user whose rows coincide with existing sentinel rows is still fully
        // anonymized (the former NOT EXISTS guards skipped such rows and left the user id behind).
        jdbc.update("UPDATE user_reports SET reporter_user_id = ? WHERE reporter_user_id = ?",
                ERASED_USER_SENTINEL, authUserId);
        jdbc.update("UPDATE user_reports SET target_id = ? WHERE target_type = 'USER' AND target_id = ?",
                ERASED_USER_SENTINEL, authUserId);
        // A case it rewrites gets a new version: a copy loaded before the erasure (a staff member dismissing or
        // taking the case at that moment) then fails its version check instead of writing the user's id back.
        jdbc.update("UPDATE moderation_cases SET owner_user_id = ?, version = version + 1 WHERE owner_user_id = ?",
                ERASED_USER_SENTINEL, authUserId);
        jdbc.update("UPDATE moderation_cases SET target_id = ?, version = version + 1 "
                        + "WHERE target_type = 'USER' AND target_id = ?",
                ERASED_USER_SENTINEL, authUserId);
        jdbc.update("UPDATE moderation_cases SET assigned_moderator_id = ?, version = version + 1 "
                        + "WHERE assigned_moderator_id = ?",
                ERASED_USER_SENTINEL, authUserId);
        jdbc.update("UPDATE appeals SET appeal_user_id = ?, version = version + 1 WHERE appeal_user_id = ?",
                ERASED_USER_SENTINEL, authUserId);
        jdbc.update("UPDATE user_violations SET user_id = ? WHERE user_id = ?",
                ERASED_USER_SENTINEL, authUserId);
    }
}
