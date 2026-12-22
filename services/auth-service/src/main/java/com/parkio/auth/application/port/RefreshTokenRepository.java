package com.parkio.auth.application.port;

import com.parkio.auth.domain.RefreshToken;
import com.parkio.auth.domain.RefreshTokenRevocationReason;
import java.time.Instant;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/** Persistence port for refresh tokens (stored hashed). */
public interface RefreshTokenRepository {

    RefreshToken save(RefreshToken token);

    Optional<RefreshToken> findByTokenHash(String tokenHash);

    /**
     * Grants the one replay of a rotated token: true only when {@code parentId} was rotated at or after
     * {@code rotatedNoEarlierThan}, has not been replayed before, and {@code successorId} is its child and still
     * unused and unexpired. Atomic, so of two concurrent replays at most one is granted.
     */
    boolean claimSuccessorReplay(UUID parentId, UUID successorId, Instant rotatedNoEarlierThan, Instant now);

    int revokeActiveFamily(UUID tokenFamilyId, RefreshTokenRevocationReason reason, Instant revokedAt);

    /** Revokes every active token across all of the user's families (e.g. on suspension). */
    int revokeAllActiveForUser(UUID userId, RefreshTokenRevocationReason reason, Instant revokedAt);

    List<RefreshToken> findActiveSessionsForUser(UUID userId, Instant now);

    long countActiveForUser(UUID userId, Instant now);

    /** Active sessions of each of these users, read at once; a user without any is absent. */
    Map<UUID, Long> countActiveForUsers(Collection<UUID> userIds, Instant now);

    long countAllActive(Instant now);

    long countReuseDetected();

    Optional<RefreshToken> findByIdAndUserId(UUID sessionId, UUID userId);

    boolean revokeById(UUID sessionId, UUID userId, RefreshTokenRevocationReason reason, Instant revokedAt);
}
