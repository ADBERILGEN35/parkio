package com.parkio.auth.application.port;

import com.parkio.auth.domain.PasswordResetToken;
import java.time.Instant;
import java.util.Optional;
import java.util.UUID;

/** Persistence port for password reset tokens (stored hashed). */
public interface PasswordResetRepository {

    PasswordResetToken save(PasswordResetToken token);

    Optional<PasswordResetToken> findByTokenHash(String tokenHash);

    int consumeActiveForUser(UUID userId, Instant consumedAt);

    /** Whether the user has a link that still works. */
    boolean hasActiveForUser(UUID userId, Instant now);

    /**
     * D-P22: counts one "choose a different password" answer on a live link; the {@code maxAnswers}-th uses the
     * link up. Atomic per link.
     *
     * @return true when the answer was counted (the link was live), false when the link was already dead
     */
    boolean recordUnchangedPasswordAnswer(String tokenHash, int maxAnswers, Instant now);
}
