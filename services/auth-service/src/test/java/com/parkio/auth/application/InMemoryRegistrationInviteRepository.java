package com.parkio.auth.application;

import com.parkio.auth.application.port.RegistrationInviteRepository;
import com.parkio.auth.domain.RegistrationInvite;
import java.time.Instant;
import java.util.HashMap;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/** Registration invites in memory, with the reservation rules of the JPA queries (D-D4). */
public final class InMemoryRegistrationInviteRepository implements RegistrationInviteRepository {

    private final Map<String, RegistrationInvite> byHash = new HashMap<>();
    private final Map<UUID, UUID> reservedBy = new HashMap<>();

    @Override
    public RegistrationInvite save(RegistrationInvite invite) {
        byHash.put(invite.tokenHash(), invite);
        return invite;
    }

    /** Row locks in the order a database would take them: "invite" here, "user" where a test adds them. */
    public final java.util.List<String> lockLog = new java.util.ArrayList<>();

    @Override
    public void lockById(UUID inviteId) {
        lockLog.add("invite");
    }

    @Override
    public Optional<HeldInvite> lockUsable(String tokenHash, Instant now) {
        lockLog.add("invite");
        return Optional.ofNullable(byHash.get(tokenHash))
                .filter(invite -> invite.isActive(now))
                .map(invite -> new HeldInvite(invite.id(), reservedBy.get(invite.id())));
    }

    @Override
    public void reserve(UUID inviteId, UUID userId, Instant now) {
        if (userId == null) {
            reservedBy.remove(inviteId);
        } else {
            reservedBy.put(inviteId, userId);
        }
    }

    @Override
    public int releaseReservationsOf(UUID userId, UUID keptInviteId) {
        int released = 0;
        for (RegistrationInvite invite : byHash.values()) {
            if (userId.equals(reservedBy.get(invite.id())) && invite.consumedAt() == null
                    && !invite.id().equals(keptInviteId)) {
                reservedBy.remove(invite.id());
                released++;
            }
        }
        return released;
    }

    @Override
    public boolean spendReservedFor(UUID inviteId, UUID userId, Instant now) {
        lockLog.add("invite");
        RegistrationInvite invite = byId(inviteId);
        if (invite == null || invite.consumedAt() != null || !userId.equals(reservedBy.get(inviteId))) {
            return false;
        }
        invite.consume(now);
        return true;
    }

    @Override
    public boolean isReservedUnspentFor(UUID inviteId, UUID userId) {
        RegistrationInvite invite = byId(inviteId);
        return invite != null && invite.consumedAt() == null && userId.equals(reservedBy.get(inviteId));
    }

    /** The account the invite is reserved for, or null. */
    public UUID reservedFor(String tokenHash) {
        RegistrationInvite invite = byHash.get(tokenHash);
        return invite == null ? null : reservedBy.get(invite.id());
    }

    public boolean spent(String tokenHash) {
        return byHash.get(tokenHash).consumedAt() != null;
    }

    private RegistrationInvite byId(UUID id) {
        return byHash.values().stream().filter(invite -> invite.id().equals(id)).findFirst().orElse(null);
    }
}
