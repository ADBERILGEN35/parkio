package com.parkio.auth.infrastructure.persistence.jpa;

import com.parkio.auth.domain.AuthUserStatus;
import com.parkio.auth.domain.RoleName;
import com.parkio.auth.infrastructure.persistence.entity.AuthUserEntity;
import java.time.Instant;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import jakarta.persistence.LockModeType;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.JpaSpecificationExecutor;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface AuthUserJpaRepository
        extends JpaRepository<AuthUserEntity, UUID>, JpaSpecificationExecutor<AuthUserEntity> {

    Optional<AuthUserEntity> findByEmail(String email);

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT u FROM AuthUserEntity u WHERE u.id = :id")
    Optional<AuthUserEntity> findByIdForUpdate(@Param("id") UUID id);

    /** The account of an address, read under its row lock (registration of an existing address, B1 of #994). */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT u FROM AuthUserEntity u WHERE u.email = :email")
    Optional<AuthUserEntity> findByEmailForUpdate(@Param("email") String email);

    Optional<AuthUserEntity> findByEmailVerificationTokenHash(String tokenHash);

    boolean existsByEmail(String email);

    @Query("SELECT u.id AS id, u.email AS email FROM AuthUserEntity u WHERE u.id IN :ids AND u.status NOT IN :excluded")
    List<EmailOfUser> findEmails(@Param("ids") Collection<UUID> ids,
                                 @Param("excluded") Collection<AuthUserStatus> excluded);

    interface EmailOfUser {
        UUID getId();

        String getEmail();
    }

    long countByStatus(AuthUserStatus status);

    long countByEmailVerifiedAndStatusNotIn(boolean emailVerified, Collection<AuthUserStatus> statuses);

    long countByCreatedAtGreaterThanEqual(Instant since);

    @Query("SELECT COUNT(DISTINCT u.id) FROM AuthUserEntity u JOIN u.roles r WHERE r.name = :roleName")
    long countByRoleName(@Param("roleName") RoleName roleName);

    @Query("SELECT COUNT(DISTINCT u.id) FROM AuthUserEntity u JOIN u.roles r "
            + "WHERE r.name = :roleName AND u.status = :status")
    long countByRoleNameAndStatus(@Param("roleName") RoleName roleName, @Param("status") AuthUserStatus status);

    @Query("SELECT COUNT(DISTINCT u.id) FROM AuthUserEntity u JOIN u.roles r "
            + "WHERE r.name = :roleName AND u.status NOT IN :excluded")
    long countByRoleNameAndStatusNotIn(@Param("roleName") RoleName roleName,
                                       @Param("excluded") Collection<AuthUserStatus> excluded);

    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query(value = "UPDATE auth_users SET preferred_locale = :locale, preferred_locale_changed_at = :occurredAt, "
            + "version = version + 1, updated_at = now() "
            + "WHERE id = :userId AND status NOT IN ('ERASURE_IN_PROGRESS', 'ERASED') "
            + "AND (preferred_locale_changed_at IS NULL OR preferred_locale_changed_at <= :occurredAt)",
            nativeQuery = true)
    int applyPreferredLocale(@Param("userId") UUID userId, @Param("locale") String locale,
                             @Param("occurredAt") Instant occurredAt);

    /** A write that changes no value (the version stays): only the row's cost, see the port. */
    @Modifying(flushAutomatically = true)
    @Query(value = "UPDATE auth_users SET email = email WHERE id = :userId", nativeQuery = true)
    int touchForRegistration(@Param("userId") UUID userId);
}
