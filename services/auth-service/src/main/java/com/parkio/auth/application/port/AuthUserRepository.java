package com.parkio.auth.application.port;

import com.parkio.auth.application.admin.AdminUserSearchQuery;
import com.parkio.auth.application.result.PageResult;
import com.parkio.auth.domain.AuthUser;
import com.parkio.auth.domain.AuthUserStatus;
import com.parkio.auth.domain.RoleName;
import java.time.Instant;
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

    Optional<AuthUser> findByEmailVerificationTokenHash(String tokenHash);

    boolean existsByEmail(String email);

    PageResult<AuthUser> search(AdminUserSearchQuery query);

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

    long countByRoleAndStatus(RoleName roleName, AuthUserStatus status);
}
