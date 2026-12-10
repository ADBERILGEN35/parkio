package com.parkio.moderation.domain;

/**
 * The outcome a moderator applies when resolving a case. {@code APPROVE} dismisses
 * the case (no violation). The penalty actions cause moderation-service to emit
 * events that other services react to — it never mutates their data directly.
 */
public enum ModerationAction {
    APPROVE,
    REJECT,
    MARK_FILLED,
    MARK_RISKY,
    REDUCE_TRUST,
    DEDUCT_POINTS,
    SUSPEND_USER,
    RESTORE_USER;

    /** Whether this action penalises a user (recorded as a {@code UserViolation}). */
    public boolean isUserPenalty() {
        return this == SUSPEND_USER || this == REDUCE_TRUST || this == DEDUCT_POINTS;
    }

    /** Whether this action rejects a spot: {@code REJECT}, or a stored {@code MARK_RISKY}. */
    public boolean isSpotRejection() {
        return this == REJECT || this == MARK_RISKY;
    }

    /**
     * Whether this action is retired: refused for new decisions, but still loaded, listed and
     * appealable where a stored decision carries it. {@code MARK_RISKY} had the effect of
     * {@code REJECT} under another name.
     */
    public boolean isRetired() {
        return this == MARK_FILLED || this == MARK_RISKY;
    }

    /**
     * Whether this action requires the {@code ADMIN} role (separation of duties,
     * ai-context/07). Account sanctions and trust/score overrides — suspending or
     * restoring an account and reducing trust/points — change a user's standing and
     * carry real blast radius, so they are reserved to ADMIN. Ordinary content
     * decisions (approve/reject/mark) remain available to MODERATOR. Authorization
     * is enforced both in presentation and re-checked in the application service
     * (defense in depth), so this classification is the single source of truth.
     */
    public boolean requiresAdmin() {
        return this == SUSPEND_USER || this == RESTORE_USER
                || this == REDUCE_TRUST || this == DEDUCT_POINTS;
    }

    /**
     * Whether this action has an effect on a case about {@code targetType}: account actions act
     * only on an account, spot decisions only on a spot. {@code APPROVE} dismisses any case; it is
     * the only action for a photo case, because nothing acts on a photo's rejection.
     */
    public boolean appliesTo(ModerationTargetType targetType) {
        return switch (this) {
            case APPROVE -> true;
            case REJECT, MARK_RISKY -> targetType == ModerationTargetType.PARKING_SPOT;
            case REDUCE_TRUST, DEDUCT_POINTS, SUSPEND_USER, RESTORE_USER -> targetType == ModerationTargetType.USER;
            case MARK_FILLED -> false;
        };
    }

    /**
     * Whether a case about {@code targetType} resolved with this action costs someone something
     * they can appeal: an account penalty on a case about the account, a rejection on a case about
     * a spot (its owner pays). {@code APPROVE} dismisses the case, {@code RESTORE_USER} decides in
     * the user's favour, and a spot action stored on an account case before such decisions were
     * refused costs nobody anything.
     */
    public boolean isAppealableOn(ModerationTargetType targetType) {
        return switch (targetType) {
            case USER -> isUserPenalty();
            case PARKING_SPOT -> isSpotRejection();
            case MEDIA -> false;
        };
    }
}
