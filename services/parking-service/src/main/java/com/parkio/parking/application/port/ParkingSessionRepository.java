package com.parkio.parking.application.port;

import com.parkio.parking.application.ParkingSessionHistoryCursor;
import com.parkio.parking.application.ParkingSessionHistoryPage;
import com.parkio.parking.domain.ParkingSession;
import com.parkio.parking.domain.ParkingSessionStatus;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/** Persistence operations required by parking-session use cases. */
public interface ParkingSessionRepository {

    int MAX_HISTORY_PAGE_SIZE = 100;

    static int requireValidHistoryPageSize(int pageSize) {
        if (pageSize < 1 || pageSize > MAX_HISTORY_PAGE_SIZE) {
            throw new IllegalArgumentException(
                    "history pageSize must be between 1 and " + MAX_HISTORY_PAGE_SIZE);
        }
        return pageSize;
    }

    ParkingSession save(ParkingSession session);

    Optional<ParkingSession> findById(UUID id);

    Optional<ParkingSession> findActiveByUserId(UUID userId);

    Optional<ParkingSession> findByIdAndUserId(UUID id, UUID userId);

    ParkingSessionHistoryPage findHistoryByUserId(UUID userId, int pageSize);

    ParkingSessionHistoryPage findHistoryByUserId(
            UUID userId, ParkingSessionHistoryCursor cursor, int pageSize);

    /**
     * Hard-deletes one COMPLETED/CANCELLED session owned by {@code userId}.
     *
     * @return number of rows deleted (0 or 1)
     */
    int deleteTerminalByIdAndUserId(UUID id, UUID userId);

    /**
     * Hard-deletes all COMPLETED/CANCELLED sessions owned by {@code userId}.
     * ACTIVE rows are never matched.
     *
     * @return number of rows deleted
     */
    int deleteAllTerminalByUserId(UUID userId);

    /** Ownership-scoped status probe without loading coordinate fields into the domain aggregate. */
    Optional<ParkingSessionStatus> findStatusByIdAndUserId(UUID id, UUID userId);

    /** The user's newest record started by claiming {@code spotId}, whatever its status. */
    Optional<ParkingSession> findLatestCommunityClaim(UUID spotId, UUID userId);

    /** Whether the user already took back a claim on {@code spotId}. */
    boolean existsUndoneCommunityClaim(UUID spotId, UUID userId);

    /**
     * ACTIVE sessions whose confirmation heartbeat and start are both at or before the
     * given thresholds, oldest confirmation first. Used by the stale auto-complete job
     * while reminders are off.
     */
    List<ParkingSession> findStaleActiveCandidates(
            Instant confirmedAtOrBefore, Instant startedAtOrBefore, int limit);

    /**
     * The same while reminders are on: only sessions whose second reminder went out at or before
     * {@code secondReminderAtOrBefore}. The others must stay out of the page, because a page without a
     * success ends the run.
     */
    List<ParkingSession> findRemindedStaleCandidates(
            Instant secondReminderAtOrBefore,
            Instant confirmedAtOrBefore,
            Instant startedAtOrBefore,
            int limit);

    /**
     * ACTIVE sessions without a reminder since their last confirmation, which is at or before
     * {@code confirmedAtOrBefore}, oldest confirmation first. A session confirmed at or before
     * {@code secondDueAtOrBefore} is left out: its second reminder is due, and it gets only that one.
     */
    List<ParkingSession> findFirstReminderCandidates(
            Instant confirmedAtOrBefore, Instant secondDueAtOrBefore, int limit);

    /**
     * ACTIVE sessions without a second reminder, whether or not the first one went out, whose
     * confirmation heartbeat and start are both at or before the given thresholds, oldest
     * confirmation first.
     */
    List<ParkingSession> findSecondReminderCandidates(
            Instant confirmedAtOrBefore, Instant startedAtOrBefore, int limit);

    /** Approximate ACTIVE session count for gauges. */
    long countByStatus(ParkingSessionStatus status);

    /**
     * Deletes up to {@code limit} terminal sessions whose {@code endedAt} is at or before
     * {@code endedAtOrBefore}. Used only when retention is explicitly enabled.
     *
     * @return number of rows deleted
     */
    int deleteTerminalEndedAtOrBefore(Instant endedAtOrBefore, int limit);
}
