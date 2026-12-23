package com.parkio.auth.application.port;

import com.parkio.auth.application.admin.AdminUserSearchQuery;
import com.parkio.auth.application.result.PageResult;
import com.parkio.auth.domain.AuthUser;
import com.parkio.auth.domain.AuthUserStatus;
import com.parkio.auth.domain.RoleName;
import com.parkio.auth.domain.EmailLocale;
import java.time.Instant;
import java.util.Collection;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * Persistence port for {@link AuthUser}. Implemented by an infrastructure
 * adapter; the application depends only on this interface.
 */
public interface AuthUserRepository {

    AuthUser save(AuthUser user);

    Optional<AuthUser> findById(UUID id);

    /** Serializes authorization mutations for one account inside the caller's transaction. */
    default Optional<AuthUser> findByIdForUpdate(UUID id) {
        return findById(id);
    }

    Optional<AuthUser> findByEmail(String email);

    /**
     * The account of an address, read under its row lock in the caller's transaction, so concurrent registrations
     * of one address run one after the other and each sees the other's result. The lock is taken by this read
     * itself: a plain read followed by a locking re-read would hand back the copy already loaded.
     */
    default Optional<AuthUser> findByEmailForUpdate(String email) {
        return findByEmail(email);
    }

    Optional<AuthUser> findByEmailVerificationTokenHash(String tokenHash);

    boolean existsByEmail(String email);

    PageResult<AuthUser> search(AdminUserSearchQuery query);

    /** The addresses of these accounts, read at once; an account that is unknown, erased or being erased is absent. */
    Map<UUID, String> findEmails(Collection<UUID> ids);

    long count();

    long countByStatus(AuthUserStatus status);

    /** Accounts with a verified email, leaving out accounts that are erased or being erased. */
    long countVerified();

    /**
     * Accounts without a verified email, leaving out accounts that are erased or being erased:
     * erasure clears email verification, and an erased account can never verify (#809).
     */
    long countUnverified();

    long countCreatedSince(Instant since);

    long countByRole(RoleName roleName);

    /** The holders of the role, leaving out accounts that are erased or being erased. */
    long countUndeletedByRole(RoleName roleName);

    long countByRoleAndStatus(RoleName roleName, AuthUserStatus status);

    /**
     * Sets the account's e-mail language when this change is not older than the last one applied (on a tie
     * the later arrival wins; the inbox keeps a redelivery out), and the
     * account exists and is not being erased or erased. Bumps the row version, so a writer that read the
     * account before cannot write the old language back. Returns whether a row changed.
     */
    boolean applyPreferredLocale(UUID userId, EmailLocale locale, Instant occurredAt);

    /**
     * S5 (D-D1 pace): one row write that changes nothing, for the registration paths that would otherwise write
     * nothing, so every registration does the same kind of database work. No-op by default (test doubles).
     */
    default void touchForRegistration(UUID userId) {
    }
}
