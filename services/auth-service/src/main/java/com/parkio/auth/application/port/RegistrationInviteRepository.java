package com.parkio.auth.application.port;

import com.parkio.auth.domain.RegistrationInvite;
import java.time.Instant;
import java.util.Optional;
import java.util.UUID;

/**
 * Persistence port for registration invites (stored hashed). D-D4: a registration reserves the invite for the
 * account it created or took over, and the invite is spent when that account verifies its address.
 */
public interface RegistrationInviteRepository {

    RegistrationInvite save(RegistrationInvite invite);

    /**
     * Locks the invite's row until the transaction ends, whatever its state (#994 review N5: a reset locks the
     * account's invite before the account, in the order registration and verification take them).
     */
    void lockById(UUID inviteId);

    /** Locks the invite (until the transaction ends) when it is neither spent nor expired. */
    Optional<HeldInvite> lockUsable(String tokenHash, Instant now);

    /** Reserves the invite for {@code userId}, or clears the reservation when {@code userId} is null. */
    void reserve(UUID inviteId, UUID userId, Instant now);

    /** Clears every reservation {@code userId} holds except the one on {@code keptInviteId} (may be null). */
    int releaseReservationsOf(UUID userId, UUID keptInviteId);

    /**
     * Spends the invite when it is still reserved for {@code userId} and unspent. Returns {@code true} when it
     * was. An invite reserved while it was valid can be spent after its expiry: the link decides that.
     */
    boolean spendReservedFor(UUID inviteId, UUID userId, Instant now);

    /** Whether the invite is still reserved for {@code userId} and unspent, i.e. that account could still spend it. */
    boolean isReservedUnspentFor(UUID inviteId, UUID userId);

    /** A usable invite and the account it is reserved for (null when none). */
    record HeldInvite(UUID id, UUID reservedByUserId) {
    }
}
