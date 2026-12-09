package com.parkio.moderation.application;

import com.parkio.moderation.application.port.SpotModerationLock;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * Who owns a spot, as far as moderation-service needs to know it (#841), and closing the moderation
 * of an erased owner's spots.
 *
 * <p>parking-service ends an erased owner's open spots in its own erasure ({@code REVIEW_FAILED} or
 * {@code EXPIRED}, reason {@code OWNER_ERASED}), publishes no event about it (#816) and ignores any
 * later moderator decision about them. A case an AI result or a report opened about such a spot
 * carries no owner id, so the owner's erasure could not find it. moderation-service therefore keeps
 * each spot's owner from parking-service's {@code ParkingSpotCreated} ({@code spot_owners}, V20) and
 * finds the owner's spots there and in the owner's own open cases. It never writes the owner onto a
 * case: {@code moderation_cases.owner_user_id} is who {@code ParkingSpotRejectedByModerator} names,
 * and gamification penalises that user.
 *
 * <p>Closing a spot's moderation:
 * <ol>
 *   <li>takes the spot's lock first, like every use case that writes a spot's case (#814). One
 *       erasure closes several spots: it takes every one of their locks, in {@link #SPOT_LOCK_ORDER},
 *       before it writes anything, because a write takes row locks that another use case holding one
 *       of those spots' locks may wait for. Nothing here calls another service;</li>
 *   <li>records the spot in {@code spot_review_failures} with reason {@link #REASON_OWNER_ERASED} (a
 *       failure already recorded is kept). moderation-service then refuses every later decision on
 *       the spot with 409 {@code CASE_EXPIRED}, from the case list and from the queue, and opens no
 *       new case for it. Every spot of the owner is recorded, with or without a case, so an AI result
 *       or a report arriving later opens nothing;</li>
 *   <li>closes the spot's open cases as {@code EXPIRED} with the spot's reason, and the open cases of
 *       the photos linked to the spot ({@code media_spot_links}) on the media, as a review failure
 *       does (#814). Nobody decided: no decision is recorded and no event is sent.</li>
 * </ol>
 *
 * <p>Nothing written here carries the time of the erasure (#816 / #837): the tombstone keeps the user
 * id with that instant and is never purged, so a row stamped with it could be joined back to the
 * user. This class has no clock. A case closes at its own last change
 * ({@code GREATEST(opened_at, updated_at)}, as {@code resolved_at} and {@code updated_at}); the
 * spot's failure is stamped with the latest time moderation already had for the spot (its creation,
 * or the last change of an open case on it); a lock row this has to create gets the earliest.
 */
@Component
public class SpotOwners {

    /**
     * Why the spot's moderation ended: parking-service's status-history reason for the spots an
     * erasure ends (#816). Recorded as the spot's failure and as its cases' expiry reason.
     */
    public static final String REASON_OWNER_ERASED = "OWNER_ERASED";

    /**
     * The order several spots are locked in: ascending spot id, compared as unsigned bytes, which is
     * how PostgreSQL sorts uuids (V19 locks the spots of earlier erasures with {@code ORDER BY} in the
     * same order). Every other use case locks one spot, so one fixed order keeps two transactions that
     * lock several spots from deadlocking.
     */
    static final Comparator<UUID> SPOT_LOCK_ORDER = Comparator
            .comparing(UUID::getMostSignificantBits, Long::compareUnsigned)
            .thenComparing(UUID::getLeastSignificantBits, Long::compareUnsigned);

    /** The first row of a spot is kept: a redelivery or a second event about the spot changes nothing. */
    private static final String RECORD_OWNER = """
            INSERT INTO spot_owners (parking_spot_id, owner_user_id, created_at) VALUES (?, ?, ?)
            ON CONFLICT (parking_spot_id) DO NOTHING
            """;

    /**
     * The owner's spots: those {@code ParkingSpotCreated} named, and those of the owner's open cases
     * (a community rejection or verification records the owner; spots created before V20 have no
     * {@code spot_owners} row), each with the earliest time moderation has for it.
     */
    private static final String SPOTS_OF_OWNER = """
            SELECT spot_id, min(known_at) AS known_at FROM (
                SELECT parking_spot_id AS spot_id, created_at AS known_at FROM spot_owners
                WHERE owner_user_id = ?
                UNION ALL
                SELECT target_id, opened_at FROM moderation_cases
                WHERE target_type = 'PARKING_SPOT' AND owner_user_id = ? AND status IN ('OPEN', 'IN_REVIEW')
            ) owned
            GROUP BY spot_id
            """;

    /**
     * Records that the locked spot's moderation ended, at the latest time moderation already had for
     * it: the given time, its creation, or the last change of an open case on it, whichever is latest.
     * A spot that already has a failure keeps it (#814).
     */
    private static final String RECORD_SPOT_ENDED = """
            INSERT INTO spot_review_failures (parking_spot_id, reason, failed_at, recorded_at)
            SELECT spot.id, ?, spot.ended_at, spot.ended_at
            FROM (SELECT CAST(? AS UUID) AS id,
                         GREATEST(CAST(? AS TIMESTAMPTZ),
                                  (SELECT o.created_at FROM spot_owners o WHERE o.parking_spot_id = ?),
                                  (SELECT max(GREATEST(c.opened_at, c.updated_at)) FROM moderation_cases c
                                   WHERE c.target_type = 'PARKING_SPOT' AND c.target_id = ?
                                     AND c.status IN ('OPEN', 'IN_REVIEW'))) AS ended_at) spot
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

    /** The owner's rows go once the erasure has used them: nothing keeps the owner's id here (PRIV-001). */
    private static final String DELETE_OWNER_ROWS = "DELETE FROM spot_owners WHERE owner_user_id = ?";

    private static final String FIND_OWNER = "SELECT owner_user_id FROM spot_owners WHERE parking_spot_id = ?";

    private static final String IS_OWNED_BY =
            "SELECT COUNT(*) FROM spot_owners WHERE parking_spot_id = ? AND owner_user_id = ?";

    private final JdbcTemplate jdbc;
    private final SpotModerationLock spotLock;

    public SpotOwners(JdbcTemplate jdbc, SpotModerationLock spotLock) {
        this.jdbc = jdbc;
        this.spotLock = spotLock;
    }

    /** A spot whose moderation closes, with the earliest time moderation has for it. */
    record SpotToClose(UUID spotId, Instant knownAt) {
    }

    /** How many spots were closed, and how many of their spot and photo cases were open. */
    public record Closed(int spots, int spotCases, int photoCases) {
    }

    /**
     * Records the owner of a spot from its {@code ParkingSpotCreated}, at the spot's creation. Call
     * it after the owner fence admitted the owner: the fence orders it against the owner's erasure,
     * which holds the fence exclusively, so the erasure either finds this row or this is not called.
     */
    @Transactional(propagation = Propagation.MANDATORY)
    public void recordOwner(UUID parkingSpotId, UUID ownerUserId, Instant createdAt) {
        jdbc.update(RECORD_OWNER, parkingSpotId, ownerUserId, at(createdAt));
    }

    /** The spot's owner, when its {@code ParkingSpotCreated} arrived after V20 (empty otherwise). */
    @Transactional(readOnly = true)
    public Optional<UUID> findOwner(UUID parkingSpotId) {
        return jdbc.query(FIND_OWNER, (rs, rowNum) -> rs.getObject("owner_user_id", UUID.class), parkingSpotId)
                .stream().findFirst();
    }

    /**
     * Whether {@code userId} owns the spot, as far as this service knows: only spots whose
     * {@code ParkingSpotCreated} arrived after V20 have a row, so false means "not known to be theirs".
     */
    @Transactional(readOnly = true)
    public boolean isOwnedBy(UUID parkingSpotId, UUID userId) {
        Integer rows = jdbc.queryForObject(IS_OWNED_BY, Integer.class, parkingSpotId, userId);
        return rows != null && rows > 0;
    }

    /**
     * The erasure's part (#841): closes the moderation of every spot of the owner, then deletes the
     * owner's {@code spot_owners} rows. Call it under the erasure fence, before the owner's id is
     * rewritten to the sentinel: afterwards the owner's cases are no longer theirs. Idempotent: a
     * redelivered request, a coordinator replay or a restore replay finds the spots already recorded
     * and their cases closed, unless a restored backup brought them back, which it closes again.
     */
    @Transactional(propagation = Propagation.MANDATORY)
    public Closed closeSpotsOfErasedOwner(UUID erasedOwner) {
        List<SpotToClose> spots = new ArrayList<>(jdbc.query(SPOTS_OF_OWNER,
                (rs, rowNum) -> new SpotToClose(rs.getObject("spot_id", UUID.class),
                        rs.getTimestamp("known_at").toInstant()),
                erasedOwner, erasedOwner));
        spots.sort(Comparator.comparing(SpotToClose::spotId, SPOT_LOCK_ORDER));
        for (SpotToClose spot : spots) {
            spotLock.lock(spot.spotId(), spot.knownAt());
        }
        Closed closed = closeLocked(spots);
        jdbc.update(DELETE_OWNER_ROWS, erasedOwner);
        return closed;
    }

    /**
     * One spot of an erased owner, closed the same way as the erasure closes them, at the given time
     * or later (a later change of an open case on it). No owner row is written. Two callers:
     * <ul>
     *   <li>a spot whose {@code ParkingSpotCreated} arrived after its owner's erasure (events are not
     *       ordered across topics), at the spot's creation;</li>
     *   <li>parking-service's one-off {@code OWNER_ERASED} re-emission for the spots the erasure
     *       sentinel owns (#841), which reaches the spots created before V20 the erasure could not
     *       find, at the time parking-service's history records the spot's end.</li>
     * </ul>
     */
    @Transactional(propagation = Propagation.MANDATORY)
    public Closed closeSpotOfErasedOwner(UUID parkingSpotId, Instant createdAt) {
        spotLock.lock(parkingSpotId, createdAt);
        return closeLocked(List.of(new SpotToClose(parkingSpotId, createdAt)));
    }

    /** Records each locked spot as ended and closes its open spot and photo cases. */
    private Closed closeLocked(List<SpotToClose> spots) {
        int spotCases = 0;
        int photoCases = 0;
        for (SpotToClose spot : spots) {
            UUID spotId = spot.spotId();
            jdbc.update(RECORD_SPOT_ENDED, REASON_OWNER_ERASED, spotId, at(spot.knownAt()), spotId, spotId);
            spotCases += jdbc.update(EXPIRE_OPEN_SPOT_CASES, spotId, spotId);
            photoCases += jdbc.update(EXPIRE_OPEN_PHOTO_CASES, spotId, spotId);
        }
        return new Closed(spots.size(), spotCases, photoCases);
    }

    private static OffsetDateTime at(Instant instant) {
        return OffsetDateTime.ofInstant(instant, ZoneOffset.UTC);
    }
}
