package com.parkio.auth.infrastructure.persistence;

import com.parkio.auth.application.port.RegistrationInviteRepository;
import com.parkio.auth.domain.RegistrationInvite;
import com.parkio.auth.infrastructure.persistence.entity.RegistrationInviteEntity;
import com.parkio.auth.infrastructure.persistence.jpa.RegistrationInviteJpaRepository;
import com.parkio.auth.infrastructure.persistence.mapper.AuthPersistenceMapper;
import java.time.Instant;
import java.util.Optional;
import java.util.UUID;
import org.springframework.stereotype.Component;

/** Adapts the {@link RegistrationInviteRepository} port to Spring Data JPA. */
@Component
public class RegistrationInviteRepositoryAdapter implements RegistrationInviteRepository {

    private final RegistrationInviteJpaRepository jpa;

    public RegistrationInviteRepositoryAdapter(RegistrationInviteJpaRepository jpa) {
        this.jpa = jpa;
    }

    @Override
    public RegistrationInvite save(RegistrationInvite invite) {
        RegistrationInviteEntity saved = jpa.saveAndFlush(AuthPersistenceMapper.toEntity(invite));
        return AuthPersistenceMapper.toDomain(saved);
    }

    @Override
    public void lockById(UUID inviteId) {
        jpa.lockById(inviteId);
    }

    @Override
    public Optional<HeldInvite> lockUsable(String tokenHash, Instant now) {
        return jpa.lockUsable(tokenHash, now)
                .map(invite -> new HeldInvite(invite.getId(), invite.getReservedByUserId()));
    }

    @Override
    public void reserve(UUID inviteId, UUID userId, Instant now) {
        if (userId == null) {
            jpa.releaseReservation(inviteId);
        } else {
            jpa.reserve(inviteId, userId, now);
        }
    }

    @Override
    public int releaseReservationsOf(UUID userId, UUID keptInviteId) {
        return keptInviteId == null
                ? jpa.releaseReservationsOf(userId)
                : jpa.releaseReservationsOfExcept(userId, keptInviteId);
    }

    @Override
    public boolean spendReservedFor(UUID inviteId, UUID userId, Instant now) {
        return jpa.spendReservedFor(inviteId, userId, now) == 1;
    }

    @Override
    public boolean isReservedUnspentFor(UUID inviteId, UUID userId) {
        return jpa.existsByIdAndReservedByUserIdAndConsumedAtIsNull(inviteId, userId);
    }
}
