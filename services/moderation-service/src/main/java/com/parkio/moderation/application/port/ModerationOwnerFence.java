package com.parkio.moderation.application.port;

import java.util.Collection;
import java.util.Set;
import java.util.UUID;

/** Coordinates moderation writes with account erasure (N-07 / #360). */
public interface ModerationOwnerFence {

    boolean admitWrite(UUID userId);

    void holdForErasure(UUID userId);

    /**
     * The given user ids whose account was erased (a tombstone exists), in one read and without a lock: staff
     * answers show them as the erased-account sentinel (owner decision D-P7).
     */
    Set<UUID> erasedAmong(Collection<UUID> userIds);
}
