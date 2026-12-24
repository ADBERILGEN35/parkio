package com.parkio.parking.domain;

import java.time.Duration;
import java.time.Instant;
import java.util.Objects;
import java.util.Optional;

/**
 * Configurable stale-session policy for ACTIVE parking sessions.
 *
 * <p>After confirmAfter without a fresh confirmation the client asks whether the user is
 * still parked (and reminder stage FIRST may fire). After reminder2After reminder stage
 * SECOND may fire. After autoCompleteAfter the scheduler completes the session; while
 * reminders are on it also waits until the second one is {@link #noticeBeforeEnd()} old,
 * because an outage can leave every window overdue before anybody has been asked.
 */
public final class ParkingSessionStalePolicy {

    private final Duration confirmAfter;
    private final Duration reminder2After;
    private final Duration autoCompleteAfter;

    public ParkingSessionStalePolicy(
            Duration confirmAfter, Duration reminder2After, Duration autoCompleteAfter) {
        this.confirmAfter = requirePositive(confirmAfter, "confirmAfter");
        this.reminder2After = requirePositive(reminder2After, "reminder2After");
        this.autoCompleteAfter = requirePositive(autoCompleteAfter, "autoCompleteAfter");
        if (this.reminder2After.compareTo(this.confirmAfter) <= 0) {
            throw new IllegalArgumentException("reminder2After must be > confirmAfter");
        }
        if (this.autoCompleteAfter.compareTo(this.reminder2After) <= 0) {
            throw new IllegalArgumentException("autoCompleteAfter must be > reminder2After");
        }
    }

    /** Production defaults: 24h / 48h / 72h. Prefer injecting via configuration. */
    public static ParkingSessionStalePolicy defaults() {
        return new ParkingSessionStalePolicy(
                Duration.ofHours(24), Duration.ofHours(48), Duration.ofHours(72));
    }

    public Duration confirmAfter() {
        return confirmAfter;
    }

    public Duration reminder2After() {
        return reminder2After;
    }

    public Duration autoCompleteAfter() {
        return autoCompleteAfter;
    }

    /** How long before the end the second reminder must have gone out: the time between the last two windows. */
    public Duration noticeBeforeEnd() {
        return autoCompleteAfter.minus(reminder2After);
    }

    public Instant confirmationAnchor(ParkingSession session) {
        Objects.requireNonNull(session, "session");
        Instant confirmed = session.getLastConfirmedAt();
        return confirmed != null ? confirmed : session.getStartedAt();
    }

    public boolean needsConfirmation(ParkingSession session, Instant now) {
        Objects.requireNonNull(session, "session");
        Objects.requireNonNull(now, "now");
        if (!session.isActive()) {
            return false;
        }
        Instant threshold = now.minus(confirmAfter);
        return !confirmationAnchor(session).isAfter(threshold);
    }

    /** @param remindersOn whether the owner is reminded, and so has to have had notice of the end */
    public boolean isEligibleForAutoComplete(ParkingSession session, boolean remindersOn, Instant now) {
        Objects.requireNonNull(session, "session");
        Objects.requireNonNull(now, "now");
        if (!session.isActive()) {
            return false;
        }
        Instant threshold = now.minus(autoCompleteAfter);
        return !session.getStartedAt().isAfter(threshold)
                && !confirmationAnchor(session).isAfter(threshold)
                && (!remindersOn || hasHadNotice(session, now));
    }

    private boolean hasHadNotice(ParkingSession session, Instant now) {
        Instant secondReminderAt = session.getSecondReminderAt();
        return secondReminderAt != null && !secondReminderAt.isAfter(now.minus(noticeBeforeEnd()));
    }

    /**
     * Next reminder stage to send, or empty if none is due / already sent.
     * When both windows have passed only SECOND is due: FIRST beside it would ask a question
     * that the second reminder has already answered with a date.
     */
    public Optional<ParkingSessionReminderStage> nextReminderStage(
            ParkingSession session, Instant now) {
        Objects.requireNonNull(session, "session");
        Objects.requireNonNull(now, "now");
        if (!session.isActive()) {
            return Optional.empty();
        }
        Instant anchor = confirmationAnchor(session);
        ParkingSessionReminderStage current = session.getReminderStage();
        if (!current.hasReached(ParkingSessionReminderStage.SECOND)
                && !anchor.isAfter(now.minus(reminder2After))
                && !session.getStartedAt().isAfter(now.minus(reminder2After))) {
            return Optional.of(ParkingSessionReminderStage.SECOND);
        }
        if (!current.hasReached(ParkingSessionReminderStage.FIRST)
                && !anchor.isAfter(now.minus(confirmAfter))) {
            return Optional.of(ParkingSessionReminderStage.FIRST);
        }
        return Optional.empty();
    }

    private static Duration requirePositive(Duration duration, String name) {
        Objects.requireNonNull(duration, name);
        if (duration.isNegative() || duration.isZero()) {
            throw new IllegalArgumentException(name + " must be positive");
        }
        return duration;
    }
}