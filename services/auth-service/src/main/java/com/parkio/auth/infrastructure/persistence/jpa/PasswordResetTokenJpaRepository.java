package com.parkio.auth.infrastructure.persistence.jpa;

import com.parkio.auth.infrastructure.persistence.entity.PasswordResetTokenEntity;
import java.time.Instant;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface PasswordResetTokenJpaRepository extends JpaRepository<PasswordResetTokenEntity, UUID> {

    /** D-P22: see {@link #recordUnchangedPasswordAnswer}; a constant so a Postgres test runs the same statement. */
    String RECORD_UNCHANGED_PASSWORD_ANSWER = """
            update password_reset_tokens
               set unchanged_password_answers = coalesce(unchanged_password_answers, 0) + 1,
                   consumed_at = case when coalesce(unchanged_password_answers, 0) + 1 >= :maxAnswers
                                      then :now else consumed_at end,
                   version = version + 1
             where token_hash = :tokenHash
               and consumed_at is null
               and expires_at > :now
               and coalesce(unchanged_password_answers, 0) < :maxAnswers
            """;

    Optional<PasswordResetTokenEntity> findByTokenHash(String tokenHash);

    boolean existsByUserIdAndConsumedAtIsNullAndExpiresAtAfter(UUID userId, Instant now);

    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("""
            update PasswordResetTokenEntity token
               set token.consumedAt = :consumedAt,
                   token.version = token.version + 1
             where token.userId = :userId
               and token.consumedAt is null
               and token.expiresAt > :consumedAt
            """)
    int consumeActiveForUser(@Param("userId") UUID userId, @Param("consumedAt") Instant consumedAt);

    /**
     * D-P22: counts one PASSWORD_UNCHANGED answer on a live link and uses the link up with the last allowed one.
     * One statement, so two submits of the same link are counted one after the other under the row lock.
     *
     * @return 1 when the answer was counted, 0 when the link was already used up, expired or unknown
     */
    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query(value = RECORD_UNCHANGED_PASSWORD_ANSWER, nativeQuery = true)
    int recordUnchangedPasswordAnswer(@Param("tokenHash") String tokenHash, @Param("maxAnswers") int maxAnswers,
                                      @Param("now") Instant now);
}
