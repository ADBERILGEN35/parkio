package com.parkio.auth.infrastructure.persistence.mapper;

import com.parkio.auth.domain.AuthUser;
import com.parkio.auth.domain.EmailLocale;
import com.parkio.auth.domain.PasswordResetToken;
import com.parkio.auth.domain.RefreshToken;
import com.parkio.auth.domain.RegistrationInvite;
import com.parkio.auth.domain.Role;
import com.parkio.auth.infrastructure.persistence.entity.AuthUserEntity;
import com.parkio.auth.infrastructure.persistence.entity.PasswordResetTokenEntity;
import com.parkio.auth.infrastructure.persistence.entity.RefreshTokenEntity;
import com.parkio.auth.infrastructure.persistence.entity.RegistrationInviteEntity;
import com.parkio.auth.infrastructure.persistence.entity.RoleEntity;
import java.util.LinkedHashSet;
import java.util.Set;
import java.util.stream.Collectors;

/**
 * Translates between domain models and JPA entities. Keeps the mapping in one
 * place so the adapters stay thin and the domain stays persistence-agnostic.
 */
public final class AuthPersistenceMapper {

    private AuthPersistenceMapper() {
    }

    public static Role toDomain(RoleEntity entity) {
        return new Role(entity.getId(), entity.getName());
    }

    public static RoleEntity toEntity(Role role) {
        return new RoleEntity(role.id(), role.name());
    }

    public static AuthUser toDomain(AuthUserEntity entity) {
        Set<Role> roles = entity.getRoles().stream()
                .map(AuthPersistenceMapper::toDomain)
                .collect(Collectors.toCollection(LinkedHashSet::new));
        AuthUser user = new AuthUser(
                entity.getId(),
                entity.getEmail(),
                entity.getPasswordHash(),
                entity.getStatus(),
                entity.getStatusChangedAt(),
                entity.isEmailVerified(),
                entity.getEmailVerifiedAt(),
                entity.getEmailVerificationTokenHash(),
                entity.getEmailVerificationExpiresAt(),
                entity.getEmailVerificationSentAt(),
                EmailLocale.fromNullable(entity.getPreferredLocale()),
                entity.getSessionEpoch(),
                roles,
                entity.getCreatedAt(),
                entity.getVersion());
        user.assignRegistrationInvite(entity.getRegistrationInviteId());
        user.assignSuspensionCase(entity.getSuspensionCaseId());
        return user;
    }

    public static AuthUserEntity toEntity(AuthUser user) {
        Set<RoleEntity> roles = user.roles().stream()
                .map(AuthPersistenceMapper::toEntity)
                .collect(Collectors.toCollection(LinkedHashSet::new));
        AuthUserEntity entity = new AuthUserEntity(
                user.id(),
                user.email(),
                user.passwordHash(),
                user.status(),
                user.statusChangedAt(),
                user.emailVerified(),
                user.emailVerifiedAt(),
                user.emailVerificationTokenHash(),
                user.emailVerificationExpiresAt(),
                user.emailVerificationSentAt(),
                user.preferredLocale().code(),
                user.sessionEpoch(),
                roles,
                user.createdAt(),
                user.version());
        entity.setRegistrationInviteId(user.registrationInviteId());
        entity.setSuspensionCaseId(user.suspensionCaseId());
        return entity;
    }

    public static RefreshToken toDomain(RefreshTokenEntity entity) {
        return new RefreshToken(
                entity.getId(),
                entity.getUserId(),
                entity.getTokenHash(),
                entity.getExpiresAt(),
                entity.getTokenFamilyId(),
                entity.getFamilyStartedAt(),
                entity.getParentTokenId(),
                entity.isRevoked(),
                entity.isReusedDetected(),
                entity.getRevokedReason(),
                entity.getRevokedAt(),
                entity.getVersion());
    }

    public static RefreshTokenEntity toEntity(RefreshToken token) {
        return new RefreshTokenEntity(
                token.id(),
                token.userId(),
                token.tokenHash(),
                token.expiresAt(),
                token.tokenFamilyId(),
                token.familyStartedAt(),
                token.parentTokenId(),
                token.isRevoked(),
                token.isReusedDetected(),
                token.revokedReason(),
                token.revokedAt(),
                token.version());
    }

    public static PasswordResetToken toDomain(PasswordResetTokenEntity entity) {
        return new PasswordResetToken(
                entity.getId(),
                entity.getUserId(),
                entity.getTokenHash(),
                entity.getExpiresAt(),
                entity.getConsumedAt(),
                entity.getCreatedAt(),
                entity.getVersion());
    }

    public static PasswordResetTokenEntity toEntity(PasswordResetToken token) {
        return new PasswordResetTokenEntity(
                token.id(),
                token.userId(),
                token.tokenHash(),
                token.expiresAt(),
                token.consumedAt(),
                token.createdAt(),
                token.version());
    }

    public static RegistrationInvite toDomain(RegistrationInviteEntity entity) {
        return new RegistrationInvite(
                entity.getId(),
                entity.getTokenHash(),
                entity.getExpiresAt(),
                entity.getConsumedAt(),
                entity.getCreatedAt(),
                entity.getCreatedBy(),
                entity.getVersion());
    }

    public static RegistrationInviteEntity toEntity(RegistrationInvite invite) {
        return new RegistrationInviteEntity(
                invite.id(),
                invite.tokenHash(),
                invite.expiresAt(),
                invite.consumedAt(),
                invite.createdAt(),
                invite.createdBy(),
                invite.version());
    }
}
