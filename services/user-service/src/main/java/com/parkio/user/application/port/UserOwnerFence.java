package com.parkio.user.application.port;

import java.util.UUID;

/** Coordinates user writes with account erasure (PA30-S01). */
public interface UserOwnerFence {

    /**
     * Joins the shared side of the fence for the current transaction and reports whether the
     * user may still be served ({@code false} once an erasure has committed its tombstone). A
     * wait behind an erasure in progress is bounded: when the bound runs out it throws
     * {@link com.parkio.user.domain.exception.UserException} with
     * {@link com.parkio.user.domain.exception.UserErrorCode#PROFILE_BUSY}.
     */
    boolean admitWrite(UUID userId);

    /**
     * Makes the transactions that change one user's saved places, favourites or recents take turns: the
     * others wait until the current transaction ends. Taken after {@link #admitWrite} and before the list is
     * read or counted, so that the count still holds when the row is written. The wait is bounded like that
     * of {@code admitWrite}, with the same {@code PROFILE_BUSY}.
     */
    void holdLists(UUID userId);

    /** Takes the exclusive side for the erasure's transaction. This wait is not bounded. */
    void holdForErasure(UUID userId);
}
