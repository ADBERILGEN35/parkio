package com.parkio.parking.infrastructure.persistence.jpa;

import com.parkio.parking.domain.ParkingSession;
import com.parkio.parking.domain.ParkingSessionStatus;
import java.time.Instant;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Slice;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface ParkingSessionJpaRepository extends JpaRepository<ParkingSession, UUID> {

    Optional<ParkingSession> findByUserIdAndStatus(UUID userId, ParkingSessionStatus status);

    Optional<ParkingSession> findByIdAndUserId(UUID id, UUID userId);

    Optional<ParkingSession> findFirstByCommunitySpotIdAndUserIdOrderByStartedAtDescIdDesc(
            UUID communitySpotId, UUID userId);

    boolean existsByCommunitySpotIdAndUserIdAndClaimUndoneAtIsNotNull(UUID communitySpotId, UUID userId);

    @Query("""
            SELECT parkingSession.status
            FROM ParkingSession parkingSession
            WHERE parkingSession.id = :id
              AND parkingSession.userId = :userId
            """)
    Optional<ParkingSessionStatus> findStatusByIdAndUserId(
            @Param("id") UUID id, @Param("userId") UUID userId);

    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("""
            DELETE FROM ParkingSession parkingSession
            WHERE parkingSession.id = :id
              AND parkingSession.userId = :userId
              AND parkingSession.status IN (
                  com.parkio.parking.domain.ParkingSessionStatus.COMPLETED,
                  com.parkio.parking.domain.ParkingSessionStatus.CANCELLED
              )
            """)
    int deleteTerminalByIdAndUserId(@Param("id") UUID id, @Param("userId") UUID userId);

    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("""
            DELETE FROM ParkingSession parkingSession
            WHERE parkingSession.userId = :userId
              AND parkingSession.status IN (
                  com.parkio.parking.domain.ParkingSessionStatus.COMPLETED,
                  com.parkio.parking.domain.ParkingSessionStatus.CANCELLED
              )
            """)
    int deleteAllTerminalByUserId(@Param("userId") UUID userId);

    @Query("""
            SELECT parkingSession
            FROM ParkingSession parkingSession
            WHERE parkingSession.userId = :userId
              AND parkingSession.status IN (
                  com.parkio.parking.domain.ParkingSessionStatus.COMPLETED,
                  com.parkio.parking.domain.ParkingSessionStatus.CANCELLED
              )
            ORDER BY parkingSession.startedAt DESC, parkingSession.id DESC
            """)
    Slice<ParkingSession> findHistoryByUserId(
            @Param("userId") UUID userId, Pageable pageable);

    @Query("""
            SELECT parkingSession
            FROM ParkingSession parkingSession
            WHERE parkingSession.userId = :userId
              AND parkingSession.status IN (
                  com.parkio.parking.domain.ParkingSessionStatus.COMPLETED,
                  com.parkio.parking.domain.ParkingSessionStatus.CANCELLED
              )
              AND (
                  parkingSession.startedAt < :cursorStartedAt
                  OR (
                      parkingSession.startedAt = :cursorStartedAt
                      AND parkingSession.id < :cursorId
                  )
              )
            ORDER BY parkingSession.startedAt DESC, parkingSession.id DESC
            """)
    Slice<ParkingSession> findHistoryByUserIdAfter(
            @Param("userId") UUID userId,
            @Param("cursorStartedAt") Instant cursorStartedAt,
            @Param("cursorId") UUID cursorId,
            Pageable pageable);

    @Query("""
            SELECT parkingSession
            FROM ParkingSession parkingSession
            WHERE parkingSession.status = com.parkio.parking.domain.ParkingSessionStatus.ACTIVE
              AND parkingSession.lastConfirmedAt <= :confirmedAtOrBefore
              AND parkingSession.startedAt <= :startedAtOrBefore
            ORDER BY parkingSession.lastConfirmedAt ASC, parkingSession.startedAt ASC, parkingSession.id ASC
            """)
    Slice<ParkingSession> findStaleActiveCandidates(
            @Param("confirmedAtOrBefore") Instant confirmedAtOrBefore,
            @Param("startedAtOrBefore") Instant startedAtOrBefore,
            Pageable pageable);

    /** The stale sessions with a second reminder; {@code updatedAt} is the moment it went out. */
    @Query("""
            SELECT parkingSession
            FROM ParkingSession parkingSession
            WHERE parkingSession.status = com.parkio.parking.domain.ParkingSessionStatus.ACTIVE
              AND parkingSession.reminderStage = 2
              AND parkingSession.updatedAt <= :secondReminderAtOrBefore
              AND parkingSession.lastConfirmedAt <= :confirmedAtOrBefore
              AND parkingSession.startedAt <= :startedAtOrBefore
            ORDER BY parkingSession.lastConfirmedAt ASC, parkingSession.startedAt ASC, parkingSession.id ASC
            """)
    Slice<ParkingSession> findRemindedStaleCandidates(
            @Param("secondReminderAtOrBefore") Instant secondReminderAtOrBefore,
            @Param("confirmedAtOrBefore") Instant confirmedAtOrBefore,
            @Param("startedAtOrBefore") Instant startedAtOrBefore,
            Pageable pageable);

    /**
     * Every candidate query of the stale-session job is a query of its own, with no optional
     * condition behind a {@code (:param IS NULL OR ...)} guard. A bind parameter used as the
     * operand of {@code IS NULL} has no type context, so PostgreSQL cannot infer its type at
     * parse time and rejects the statement with SQLState 42P18 ("could not determine data type
     * of parameter"). H2 infers a type there, which is why such a query once passed the
     * H2-backed tests and still failed on every scheduler tick in production.
     */
    @Query("""
            SELECT parkingSession
            FROM ParkingSession parkingSession
            WHERE parkingSession.status = com.parkio.parking.domain.ParkingSessionStatus.ACTIVE
              AND parkingSession.reminderStage = 0
              AND parkingSession.lastConfirmedAt <= :confirmedAtOrBefore
              AND parkingSession.lastConfirmedAt > :secondDueAtOrBefore
            ORDER BY parkingSession.lastConfirmedAt ASC, parkingSession.startedAt ASC, parkingSession.id ASC
            """)
    Slice<ParkingSession> findFirstReminderCandidates(
            @Param("confirmedAtOrBefore") Instant confirmedAtOrBefore,
            @Param("secondDueAtOrBefore") Instant secondDueAtOrBefore,
            Pageable pageable);

    /** Also sessions whose first reminder never went out. See {@link #findFirstReminderCandidates}. */
    @Query("""
            SELECT parkingSession
            FROM ParkingSession parkingSession
            WHERE parkingSession.status = com.parkio.parking.domain.ParkingSessionStatus.ACTIVE
              AND parkingSession.reminderStage < 2
              AND parkingSession.lastConfirmedAt <= :confirmedAtOrBefore
              AND parkingSession.startedAt <= :startedAtOrBefore
            ORDER BY parkingSession.lastConfirmedAt ASC, parkingSession.startedAt ASC, parkingSession.id ASC
            """)
    Slice<ParkingSession> findSecondReminderCandidates(
            @Param("confirmedAtOrBefore") Instant confirmedAtOrBefore,
            @Param("startedAtOrBefore") Instant startedAtOrBefore,
            Pageable pageable);

    long countByStatus(ParkingSessionStatus status);

    @Query("""
            SELECT parkingSession
            FROM ParkingSession parkingSession
            WHERE parkingSession.status IN (
                  com.parkio.parking.domain.ParkingSessionStatus.COMPLETED,
                  com.parkio.parking.domain.ParkingSessionStatus.CANCELLED
              )
              AND parkingSession.endedAt <= :endedAtOrBefore
            ORDER BY parkingSession.endedAt ASC, parkingSession.id ASC
            """)
    Slice<ParkingSession> findTerminalEndedAtOrBefore(
            @Param("endedAtOrBefore") Instant endedAtOrBefore, Pageable pageable);
}
