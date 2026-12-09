package com.parkio.auth.application.port;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/** Read side of the one-off {@code UserSuspended} re-emission: suspended accounts by id, and what was sent. */
public interface SuspendedAccounts {

    /** Suspended accounts with an id above {@code afterId} (all when null), by id, at most {@code limit}. */
    List<SuspendedAccount> pageAfter(UUID afterId, int limit);

    /** Whether an event with this id was already recorded as handled by this service. */
    boolean alreadyHandled(UUID eventId);

    record SuspendedAccount(UUID userId, Instant statusChangedAt) {
    }
}
