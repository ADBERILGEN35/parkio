package com.parkio.auth.infrastructure.persistence.jpa;

import com.parkio.auth.infrastructure.persistence.entity.RegistrationInviteEntity;
import jakarta.persistence.LockModeType;
import java.time.Instant;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface RegistrationInviteJpaRepository extends JpaRepository<RegistrationInviteEntity, UUID> {

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select invite from RegistrationInviteEntity invite where invite.id = :id")
    Optional<RegistrationInviteEntity> lockById(@Param("id") UUID id);

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("""
            select invite from RegistrationInviteEntity invite
             where invite.tokenHash = :tokenHash
               and invite.consumedAt is null
               and invite.expiresAt > :now
            """)
    Optional<RegistrationInviteEntity> lockUsable(@Param("tokenHash") String tokenHash, @Param("now") Instant now);

    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("""
            update RegistrationInviteEntity invite
               set invite.reservedByUserId = :userId,
                   invite.reservedAt = :reservedAt,
                   invite.version = invite.version + 1
             where invite.id = :inviteId
            """)
    int reserve(@Param("inviteId") UUID inviteId,
                @Param("userId") UUID userId,
                @Param("reservedAt") Instant reservedAt);

    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("""
            update RegistrationInviteEntity invite
               set invite.reservedByUserId = null,
                   invite.reservedAt = null,
                   invite.version = invite.version + 1
             where invite.id = :inviteId
            """)
    int releaseReservation(@Param("inviteId") UUID inviteId);

    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("""
            update RegistrationInviteEntity invite
               set invite.reservedByUserId = null,
                   invite.reservedAt = null,
                   invite.version = invite.version + 1
             where invite.reservedByUserId = :userId
               and invite.consumedAt is null
            """)
    int releaseReservationsOf(@Param("userId") UUID userId);

    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("""
            update RegistrationInviteEntity invite
               set invite.reservedByUserId = null,
                   invite.reservedAt = null,
                   invite.version = invite.version + 1
             where invite.reservedByUserId = :userId
               and invite.consumedAt is null
               and invite.id <> :keptInviteId
            """)
    int releaseReservationsOfExcept(@Param("userId") UUID userId, @Param("keptInviteId") UUID keptInviteId);

    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("""
            update RegistrationInviteEntity invite
               set invite.consumedAt = :consumedAt,
                   invite.version = invite.version + 1
             where invite.id = :inviteId
               and invite.reservedByUserId = :userId
               and invite.consumedAt is null
            """)
    int spendReservedFor(@Param("inviteId") UUID inviteId,
                         @Param("userId") UUID userId,
                         @Param("consumedAt") Instant consumedAt);

    boolean existsByIdAndReservedByUserIdAndConsumedAtIsNull(UUID id, UUID reservedByUserId);
}
