package com.parkio.parking.application;

import com.parkio.parking.application.port.OutboxEventAppender;
import com.parkio.parking.application.port.ParkingOwnerFence;
import com.parkio.parking.application.port.ParkingSessionRepository;
import com.parkio.parking.application.port.ParkingSpotClaimRepository;
import com.parkio.parking.domain.ParkingSession;
import com.parkio.parking.domain.ParkingSessionCompletionReason;
import com.parkio.parking.domain.ParkingSessionReminderStage;
import com.parkio.parking.domain.ParkingSessionStatus;
import com.parkio.parking.domain.ParkingSessionStalePolicy;
import com.parkio.parking.domain.ParkingSource;
import com.parkio.parking.domain.event.ParkingHistoryDeletedEvent;
import com.parkio.parking.domain.event.ParkingSessionCancelledEvent;
import com.parkio.parking.domain.event.ParkingSessionCompletedEvent;
import com.parkio.parking.domain.event.ParkingSessionReminderRequestedEvent;
import com.parkio.parking.domain.event.ParkingSessionStartedEvent;
import com.parkio.parking.domain.exception.ClaimLimitReachedException;
import com.parkio.parking.domain.exception.ParkingErrorCode;
import com.parkio.parking.domain.exception.ParkingException;
import com.parkio.parking.infrastructure.config.ParkingProperties;
import com.parkio.parking.infrastructure.metrics.ParkingSessionLifecycleMetrics;
import java.math.BigDecimal;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Objects;
import java.util.Optional;
import java.util.UUID;
import java.util.function.BooleanSupplier;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.OptimisticLockingFailureException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/** Application service for the parking-session lifecycle. */
@Service
@Transactional
public class ParkingSessionService {

    private static final Logger log = LoggerFactory.getLogger(ParkingSessionService.class);

    /** The two periods in which the claims of an account are limited. */
    private static final Duration HOUR = Duration.ofMinutes(60);
    private static final Duration DAY = Duration.ofHours(24);

    private final ParkingSessionRepository sessions;
    private final ParkingSpotClaimRepository claims;
    private final OutboxEventAppender outbox;
    private final ParkingOwnerFence ownerFence;
    private final Clock clock;
    private final ParkingSessionStalePolicy stalePolicy;
    private final ParkingProperties.Session sessionConfig;
    private final ParkingProperties.Claim claimConfig;
    private final ParkingSessionLifecycleMetrics metrics;
    private final ParkingSessionStaleRowProcessor staleRows;

    public ParkingSessionService(
            ParkingSessionRepository sessions,
            ParkingSpotClaimRepository claims,
            OutboxEventAppender outbox,
            ParkingOwnerFence ownerFence,
            Clock clock,
            ParkingSessionStalePolicy stalePolicy,
            ParkingProperties parkingProperties,
            ParkingSessionLifecycleMetrics metrics,
            ParkingSessionStaleRowProcessor staleRows) {
        this.sessions = sessions;
        this.claims = Objects.requireNonNull(claims, "claims");
        this.outbox = outbox;
        this.ownerFence = Objects.requireNonNull(ownerFence, "ownerFence");
        this.clock = clock;
        this.stalePolicy = Objects.requireNonNull(stalePolicy, "stalePolicy");
        this.sessionConfig = Objects.requireNonNull(parkingProperties, "parkingProperties").getSession();
        this.claimConfig = parkingProperties.getClaim();
        this.metrics = Objects.requireNonNull(metrics, "metrics");
        this.staleRows = Objects.requireNonNull(staleRows, "staleRows");
        requirePositiveBatch(this.sessionConfig.getSchedulerBatchSize());
        if (claimConfig.getMaxPerHour() < 1 || claimConfig.getMaxPerDay() < 1) {
            throw new IllegalArgumentException(
                    "parkio.parking.claim.max-per-hour and max-per-day must be at least 1");
        }
    }

    public ParkingSession startSession(UUID userId,
                                       ParkingSource parkingSource,
                                       double latitude,
                                       double longitude,
                                       BigDecimal estimatedFee,
                                       Instant reminderAt) {
        UUID ownerId = Objects.requireNonNull(userId, "userId");
        if (!ownerFence.admitWrite(ownerId)) {
            throw new ParkingException(
                    ParkingErrorCode.FORBIDDEN, "This account cannot start a parking session.");
        }
        if (sessions.findActiveByUserId(ownerId).isPresent()) {
            throw new ParkingException(
                    ParkingErrorCode.ACTIVE_PARKING_SESSION_EXISTS,
                    "The user already has an active parking session.");
        }
        Instant now = clock.instant();
        ParkingSession session = ParkingSession.start(
                ownerId,
                parkingSource,
                latitude,
                longitude,
                estimatedFee,
                reminderAt,
                now);
        ParkingSession saved = sessions.save(session);
        outbox.append(ParkingSessionStartedEvent.of(saved, now));
        return saved;
    }

    /**
     * Starts the COMMUNITY record of a claim on {@code spotId}, as {@link #startSession} starts any other
     * record. Ending it before {@code undoableUntil} (null: never) may re-open the spot. Refused for a spot
     * the user gave back before, and once the user has claimed as many spots as an account may.
     *
     * @param claimedAt the instant of the claim, which its {@code ParkingSpotClaimed} carries: the record
     *                  starts at it, so taking the claim back names exactly that instant
     */
    public ParkingSession startCommunityClaimSession(UUID userId,
                                                     UUID spotId,
                                                     double latitude,
                                                     double longitude,
                                                     Instant undoableUntil,
                                                     Instant claimedAt) {
        UUID ownerId = Objects.requireNonNull(userId, "userId");
        if (!ownerFence.admitWrite(ownerId)) {
            throw new ParkingException(
                    ParkingErrorCode.FORBIDDEN, "This account cannot start a parking session.");
        }
        // The record knows of a claim that an image without the claims table took back.
        if (claims.existsGivenBack(spotId, ownerId) || sessions.existsUndoneCommunityClaim(spotId, ownerId)) {
            throw new ParkingException(
                    ParkingErrorCode.SPOT_ALREADY_GIVEN_BACK,
                    "You gave this spot back, so you cannot claim it again.");
        }
        if (sessions.findActiveByUserId(ownerId).isPresent()) {
            throw new ParkingException(
                    ParkingErrorCode.ACTIVE_PARKING_SESSION_EXISTS,
                    "The user already has an active parking session.");
        }
        Instant now = Objects.requireNonNull(claimedAt, "claimedAt");
        ParkingSession saved = sessions.save(
                ParkingSession.startCommunityClaim(ownerId, spotId, latitude, longitude, undoableUntil, now));
        // Counted after the record is stored: a user has one active record, so another claim of this user has
        // committed by now, and is counted, or waits for this one.
        refuseOverClaimLimit(ownerId, now);
        claims.save(saved.getId(), ownerId, spotId, now);
        outbox.append(ParkingSessionStartedEvent.of(saved, now));
        return saved;
    }

    private void refuseOverClaimLimit(UUID userId, Instant now) {
        int perHour = claimConfig.getMaxPerHour();
        int perDay = claimConfig.getMaxPerDay();
        List<Instant> newestFirst =
                claims.findClaimTimesNewestFirst(userId, now.minus(DAY), Math.max(perHour, perDay));
        Duration hourWait = waitForRoom(newestFirst, perHour, HOUR, now);
        Duration dayWait = waitForRoom(newestFirst, perDay, DAY, now);
        Duration wait = hourWait.compareTo(dayWait) > 0 ? hourWait : dayWait;
        if (wait.isPositive()) {
            throw new ClaimLimitReachedException(
                    "You can claim at most " + perHour + " spots in 60 minutes and " + perDay + " in 24 hours.",
                    wait);
        }
    }

    /** How long until fewer than {@code max} of the claims lie within {@code period}; not positive: now. */
    private static Duration waitForRoom(List<Instant> newestFirst, int max, Duration period, Instant now) {
        return newestFirst.size() < max
                ? Duration.ZERO
                : Duration.between(now, newestFirst.get(max - 1).plus(period));
    }

    /**
     * The user's newest record started by claiming {@code spotId}: the claimer of a taken spot may still
     * open it.
     */
    @Transactional(readOnly = true)
    public Optional<ParkingSession> findCommunityClaim(UUID spotId, UUID userId) {
        return sessions.findLatestCommunityClaim(spotId, userId);
    }

    /** Records that cancelling {@code cancelled} re-opened its spot. */
    public ParkingSession recordClaimUndone(ParkingSession cancelled, Instant now) {
        cancelled.markClaimUndone(now);
        claims.markGivenBack(cancelled.getId(), now);
        return sessions.save(cancelled);
    }

    public ParkingSession completeSession(UUID userId, UUID sessionId) {
        return complete(requireOwnedSession(userId, sessionId), clock.instant());
    }

    public ParkingSession cancelSession(UUID userId, UUID sessionId) {
        return cancel(requireOwnedSession(userId, sessionId), clock.instant());
    }

    /**
     * Completes a record its user says they left, or cancels it while its claim can still be taken back. One
     * reading of the clock decides and ends it, so a cancelled record always ended inside the undo window.
     */
    public ParkingSession completeOrCancelUndoableClaim(UUID userId, UUID sessionId) {
        ParkingSession session = requireOwnedSession(userId, sessionId);
        Instant now = clock.instant();
        return session.isClaimUndoableAt(now) ? cancel(session, now) : complete(session, now);
    }

    private ParkingSession complete(ParkingSession session, Instant now) {
        session.complete(now, ParkingSessionCompletionReason.MANUAL);
        ParkingSession saved = sessions.save(session);
        outbox.append(ParkingSessionCompletedEvent.of(saved, now));
        log.info(
                "USER_LEFT sessionId={} userId={} reason={} durationSeconds={}",
                saved.getId(),
                saved.getUserId(),
                ParkingSessionCompletionReason.MANUAL,
                durationSeconds(saved));
        return saved;
    }

    private ParkingSession cancel(ParkingSession session, Instant now) {
        session.cancel(now);
        ParkingSession saved = sessions.save(session);
        outbox.append(ParkingSessionCancelledEvent.of(saved, now));
        return saved;
    }

    /**
     * Extends the confirmation window for an owned ACTIVE session ("Yes, still parked").
     */
    public ParkingSession confirmActiveSession(UUID userId, UUID sessionId) {
        Instant now = clock.instant();
        ParkingSession session = requireOwnedSession(userId, sessionId);
        session.confirmActive(now);
        ParkingSession saved = sessions.save(session);
        metrics.recordConfirmation();
        log.info(
                "CONFIRMED_ACTIVE sessionId={} userId={} confirmedAt={}",
                saved.getId(),
                saved.getUserId(),
                saved.getLastConfirmedAt());
        return saved;
    }

    /**
     * Completes one page of forgotten ACTIVE sessions using configured
     * {@link ParkingSessionStalePolicy#autoCompleteAfter()}; while reminders are on, only those
     * whose second reminder is old enough. Each candidate runs in its own
     * transaction ({@link ParkingSessionStaleRowProcessor}) so concurrent scheduler nodes and
     * user mutations remain idempotent without poisoning sibling rows.
     *
     * @return number of sessions completed in this batch
     */
    public int autoCompleteStaleSessions(int batchSize) {
        return autoCompleteStaleSessionsPage(batchSize).succeeded();
    }

    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    public ParkingSessionStaleBatchResult autoCompleteStaleSessionsPage(int batchSize) {
        if (!sessionConfig.isAutoCompleteEnabled()) {
            return ParkingSessionStaleBatchResult.empty();
        }
        requirePositiveBatch(batchSize);
        Instant now = clock.instant();
        Instant threshold = now.minus(stalePolicy.autoCompleteAfter());
        boolean remindersOn = remindersOn();
        List<ParkingSession> candidates = remindersOn
                ? sessions.findRemindedStaleCandidates(
                        now.minus(stalePolicy.noticeBeforeEnd()), threshold, threshold, batchSize)
                : sessions.findStaleActiveCandidates(threshold, threshold, batchSize);
        if (candidates.isEmpty()) {
            return ParkingSessionStaleBatchResult.empty();
        }
        StalePage page = new StalePage();
        for (ParkingSession candidate : candidates) {
            page.run(candidate.getId(), () -> staleRows.tryAutoComplete(candidate.getId(), remindersOn, now));
        }
        metrics.recordAutoCompleted(page.succeeded);
        metrics.recordSchedulerProcessed(candidates.size());
        return new ParkingSessionStaleBatchResult(candidates.size(), page.succeeded, page.failed);
    }

    /**
     * Runs the candidates of one page. The transaction of a candidate has ended when its failure arrives
     * here, so the failure ends nothing else: a session its owner changed meanwhile is skipped, any other
     * failure is logged and counted in the page's result, and the rest of the page goes on either way.
     */
    private static final class StalePage {

        private int succeeded;
        private int failed;

        void run(UUID sessionId, BooleanSupplier candidate) {
            try {
                if (candidate.getAsBoolean()) {
                    succeeded++;
                }
            } catch (OptimisticLockingFailureException conflict) {
                log.debug("Skipping a parking session changed meanwhile sessionId={}", sessionId);
            } catch (RuntimeException exception) {
                failed++;
                log.error("Stale parking-session candidate failed and stays as it was sessionId={}; "
                        + "the rest of the page goes on", sessionId, exception);
            }
        }
    }

    /** A reminder that nobody is notified of is no reminder, so both settings have to be on. */
    private boolean remindersOn() {
        return sessionConfig.isRemindersEnabled() && sessionConfig.isNotificationEnabled();
    }

    /**
     * Publishes one page of due reminder events for the given next stage and persists
     * {@code reminderStage} so the same reminder is never sent twice. Each candidate is
     * processed in its own transaction.
     */
    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    public ParkingSessionStaleBatchResult sendDueRemindersPage(
            ParkingSessionReminderStage stage, int batchSize) {
        if (!remindersOn()) {
            return ParkingSessionStaleBatchResult.empty();
        }
        Objects.requireNonNull(stage, "stage");
        if (stage == ParkingSessionReminderStage.NONE) {
            throw new IllegalArgumentException("stage must be FIRST or SECOND");
        }
        requirePositiveBatch(batchSize);
        Instant now = clock.instant();
        Instant secondDue = now.minus(stalePolicy.reminder2After());
        List<ParkingSession> candidates = stage == ParkingSessionReminderStage.FIRST
                ? sessions.findFirstReminderCandidates(
                        now.minus(stalePolicy.confirmAfter()), secondDue, batchSize)
                : sessions.findSecondReminderCandidates(secondDue, secondDue, batchSize);
        if (candidates.isEmpty()) {
            return ParkingSessionStaleBatchResult.empty();
        }
        StalePage page = new StalePage();
        for (ParkingSession candidate : candidates) {
            page.run(candidate.getId(), () -> staleRows.trySendReminder(candidate.getId(), stage, now));
        }
        metrics.recordReminderSent(stage.name(), page.succeeded);
        metrics.recordSchedulerProcessed(candidates.size());
        return new ParkingSessionStaleBatchResult(candidates.size(), page.succeeded, page.failed);
    }

    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    public ParkingSessionStaleBatchResult purgeExpiredHistoryPage(int batchSize) {
        if (!sessionConfig.isRetentionEnabled()) {
            return ParkingSessionStaleBatchResult.empty();
        }
        requirePositiveBatch(batchSize);
        Duration retentionAfter = sessionConfig.getRetentionAfter();
        if (retentionAfter == null || retentionAfter.isNegative() || retentionAfter.isZero()) {
            throw new IllegalStateException("retentionAfter must be positive when retention is enabled");
        }
        Instant cutoff = clock.instant().minus(retentionAfter);
        int deleted = sessions.deleteTerminalEndedAtOrBefore(cutoff, batchSize);
        if (deleted > 0) {
            metrics.recordRetentionDeleted(deleted);
            metrics.recordSchedulerProcessed(deleted);
            log.info("HISTORY_PURGED deleted={} endedAtOrBefore={}", deleted, cutoff);
        }
        return new ParkingSessionStaleBatchResult(deleted, deleted);
    }

    public void refreshActiveSessionGauge() {
        metrics.refreshActiveCount(() -> sessions.countByStatus(ParkingSessionStatus.ACTIVE));
    }

    @Transactional(readOnly = true)
    public Optional<ParkingSession> findActive(UUID userId) {
        return sessions.findActiveByUserId(Objects.requireNonNull(userId, "userId"));
    }

    @Transactional(readOnly = true)
    public ParkingSessionHistoryPage findHistory(UUID userId, int pageSize) {
        return sessions.findHistoryByUserId(
                Objects.requireNonNull(userId, "userId"),
                ParkingSessionRepository.requireValidHistoryPageSize(pageSize));
    }

    @Transactional(readOnly = true)
    public ParkingSessionHistoryPage findHistory(
            UUID userId, ParkingSessionHistoryCursor cursor, int pageSize) {
        return sessions.findHistoryByUserId(
                Objects.requireNonNull(userId, "userId"),
                Objects.requireNonNull(cursor, "cursor"),
                ParkingSessionRepository.requireValidHistoryPageSize(pageSize));
    }

    /**
     * Hard-deletes one owned terminal session.
     * Missing, foreign, and already-deleted ids are treated as successful no-ops.
     * ACTIVE owned sessions raise {@link ParkingErrorCode#PARKING_SESSION_NOT_TERMINAL}.
     */
    public void deleteTerminalSession(UUID userId, UUID sessionId) {
        UUID ownerId = Objects.requireNonNull(userId, "userId");
        UUID id = Objects.requireNonNull(sessionId, "sessionId");

        int deleted = sessions.deleteTerminalByIdAndUserId(id, ownerId);
        if (deleted > 0) {
            outbox.append(ParkingHistoryDeletedEvent.ofSingle(ownerId, id, clock.instant()));
            return;
        }

        Optional<ParkingSessionStatus> status = sessions.findStatusByIdAndUserId(id, ownerId);
        if (status.isEmpty()) {
            return;
        }
        if (status.get() == ParkingSessionStatus.ACTIVE) {
            throw new ParkingException(
                    ParkingErrorCode.PARKING_SESSION_NOT_TERMINAL,
                    "An active parking session cannot be deleted.");
        }

        sessions.deleteTerminalByIdAndUserId(id, ownerId);
    }

    /**
     * Hard-deletes all owned COMPLETED/CANCELLED sessions. ACTIVE rows are preserved.
     */
    public void deleteTerminalHistory(UUID userId) {
        UUID ownerId = Objects.requireNonNull(userId, "userId");
        int deleted = sessions.deleteAllTerminalByUserId(ownerId);
        if (deleted > 0) {
            outbox.append(ParkingHistoryDeletedEvent.ofAllTerminalHistory(
                    ownerId, deleted, clock.instant()));
        }
    }

    private ParkingSession requireOwnedSession(UUID userId, UUID sessionId) {
        UUID ownerId = Objects.requireNonNull(userId, "userId");
        UUID id = Objects.requireNonNull(sessionId, "sessionId");
        return sessions.findByIdAndUserId(id, ownerId)
                .orElseThrow(() -> new ParkingException(
                        ParkingErrorCode.PARKING_SESSION_NOT_FOUND,
                        "Parking session was not found."));
    }

    private static void requirePositiveBatch(int batchSize) {
        if (batchSize < 1) {
            throw new IllegalArgumentException("batchSize must be positive");
        }
    }

    private static Long durationSeconds(ParkingSession session) {
        Instant started = session.getStartedAt();
        Instant ended = session.getEndedAt();
        if (started == null || ended == null || ended.isBefore(started)) {
            return null;
        }
        return Duration.between(started, ended).toSeconds();
    }
}
