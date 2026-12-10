package com.parkio.parking.domain;

/** Why other drivers see a listed spot with a warning: one negative report, not yet confirmed by a second. */
public enum CommunityWarning {
    /** One driver reported the spot as filled. */
    MAYBE_TAKEN,
    /** One driver reported the spot as illegal or risky. */
    REPORTED_RISKY
}
