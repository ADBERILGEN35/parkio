package com.parkio.auth.infrastructure.persistence.jpa;

import com.parkio.auth.domain.RefreshTokenRevocationReason;
import com.parkio.auth.infrastructure.persistence.entity.RefreshTokenEntity;
import java.time.Instant;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface RefreshTokenJpaRepository extends JpaRepository<RefreshTokenEntity, UUID> {

    Optional<RefreshTokenEntity> findByTokenHash(String tokenHash);

    Optional<RefreshTokenEntity> findByIdAndUserId(UUID id, UUID userId);

    @Query("""
            SELECT token FROM RefreshTokenEntity token
             WHERE token.userId = :userId
               AND token.revoked = false
               AND token.expiresAt > :now
             ORDER BY token.familyStartedAt DESC
            """)
    List<RefreshTokenEntity> findActiveSessionsForUser(@Param("userId") UUID userId, @Param("now") Instant now);

    @Query("""
            SELECT COUNT(token) FROM RefreshTokenEntity token
             WHERE token.userId = :userId
               AND token.revoked = false
               AND token.expiresAt > :now
            """)
    long countActiveForUser(@Param("userId") UUID userId, @Param("now") Instant now);

    @Query("""
            SELECT token.userId AS userId, COUNT(token) AS activeSessions FROM RefreshTokenEntity token
             WHERE token.userId IN :userIds
               AND token.revoked = false
               AND token.expiresAt > :now
             GROUP BY token.userId
            """)
    List<ActiveSessionsOfUser> countActiveForUsers(@Param("userIds") Collection<UUID> userIds,
                                                   @Param("now") Instant now);

    interface ActiveSessionsOfUser {
        UUID getUserId();

        long getActiveSessions();
    }

    @Query("""
            SELECT COUNT(token) FROM RefreshTokenEntity token
             WHERE token.revoked = false
               AND token.expiresAt > :now
            """)
    long countAllActive(@Param("now") Instant now);

    long countByReusedDetectedTrue();

    // Native: the column is read-only for the entity. The version is left alone on purpose, so a second
    // replay that read the parent earlier can still record the reuse on it.
    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query(nativeQuery = true, value = """
            UPDATE refresh_tokens
               SET grace_replayed_at = :now
             WHERE id = :parentId
               AND grace_replayed_at IS NULL
               AND revoked = TRUE
               AND revoked_reason = 'ROTATED'
               AND revoked_at >= :rotatedNoEarlierThan
               AND EXISTS (SELECT 1 FROM refresh_tokens successor
                            WHERE successor.id = :successorId
                              AND successor.parent_token_id = :parentId
                              AND successor.revoked = FALSE
                              AND successor.expires_at > :now)
            """)
    int claimSuccessorReplay(
            @Param("parentId") UUID parentId,
            @Param("successorId") UUID successorId,
            @Param("rotatedNoEarlierThan") Instant rotatedNoEarlierThan,
            @Param("now") Instant now);

    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("""
            update RefreshTokenEntity token
               set token.revoked = true,
                   token.revokedReason = :reason,
                   token.revokedAt = :revokedAt,
                   token.version = token.version + 1
             where token.tokenFamilyId = :tokenFamilyId
               and token.revoked = false
            """)
    int revokeActiveFamily(
            @Param("tokenFamilyId") UUID tokenFamilyId,
            @Param("reason") RefreshTokenRevocationReason reason,
            @Param("revokedAt") Instant revokedAt);

    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("""
            update RefreshTokenEntity token
               set token.revoked = true,
                   token.revokedReason = :reason,
                   token.revokedAt = :revokedAt,
                   token.version = token.version + 1
             where token.userId = :userId
               and token.revoked = false
            """)
    int revokeAllActiveForUser(
            @Param("userId") UUID userId,
            @Param("reason") RefreshTokenRevocationReason reason,
            @Param("revokedAt") Instant revokedAt);

    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("""
            update RefreshTokenEntity token
               set token.revoked = true,
                   token.revokedReason = :reason,
                   token.revokedAt = :revokedAt,
                   token.version = token.version + 1
             where token.id = :sessionId
               and token.userId = :userId
               and token.revoked = false
            """)
    int revokeById(
            @Param("sessionId") UUID sessionId,
            @Param("userId") UUID userId,
            @Param("reason") RefreshTokenRevocationReason reason,
            @Param("revokedAt") Instant revokedAt);
}
