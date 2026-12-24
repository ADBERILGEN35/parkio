package com.parkio.auth.application.admin;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.parkio.auth.application.AuthApplicationService;
import com.parkio.auth.application.command.RefreshTokenCommand;
import com.parkio.auth.application.LoginFailureTracker;
import com.parkio.auth.application.PasswordResetLimiter;
import com.parkio.auth.application.RegistrationGateService;
import com.parkio.auth.application.VerificationResendLimiter;
import com.parkio.auth.application.event.UserRestoredEvent;
import com.parkio.auth.application.event.UserSuspendedEvent;
import com.parkio.auth.domain.event.UserSessionsRevokedEvent;
import com.parkio.auth.application.port.AdminAuditEventRepository;
import com.parkio.auth.application.port.AuthUserRepository;
import com.parkio.auth.application.port.EmailVerificationSender;
import com.parkio.auth.application.port.InboxEventRepository;
import com.parkio.auth.application.port.OutboxEventAppender;
import com.parkio.auth.application.port.PasswordHasher;
import com.parkio.auth.application.port.PasswordResetEmailSender;
import com.parkio.auth.application.port.PasswordResetRepository;
import com.parkio.auth.application.port.RefreshTokenHasher;
import com.parkio.auth.application.port.RefreshTokenRepository;
import com.parkio.auth.application.port.RegistrationInviteRepository;
import com.parkio.auth.application.port.RoleRepository;
import com.parkio.auth.application.port.SecureTokenGenerator;
import com.parkio.auth.application.result.AdminAuditSummary;
import com.parkio.auth.application.result.AdminUserSummary;
import com.parkio.auth.application.result.PageResult;
import com.parkio.auth.domain.AuthUser;
import com.parkio.auth.domain.AuthUserStatus;
import com.parkio.auth.domain.EmailLocale;
import com.parkio.auth.domain.RefreshToken;
import com.parkio.auth.domain.RegistrationInvite;
import com.parkio.auth.domain.Role;
import com.parkio.auth.domain.RoleName;
import com.parkio.auth.domain.RegistrationMode;
import com.parkio.auth.domain.admin.AdminAuditAction;
import com.parkio.auth.domain.admin.AdminAuditEvent;
import com.parkio.auth.domain.admin.AdminAuditResult;
import com.parkio.auth.domain.event.UserRegisteredEvent;
import com.parkio.auth.domain.exception.AuthErrorCode;
import com.parkio.auth.domain.exception.AuthException;
import com.parkio.auth.domain.exception.RateLimitedException;
import com.parkio.auth.infrastructure.config.RegistrationProperties;
import com.parkio.auth.infrastructure.metrics.AdminMetrics;
import com.parkio.auth.infrastructure.security.JwtProperties;
import com.parkio.auth.infrastructure.security.JwtService;
import com.parkio.auth.infrastructure.security.RsaKeyProvider;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;

class AdminApplicationServiceTest {

    private static final Instant NOW = Instant.parse("2026-07-14T09:00:00Z");
    private static final Role USER_ROLE =
            new Role(UUID.fromString("00000000-0000-0000-0000-000000000001"), RoleName.USER);
    private static final Role MODERATOR_ROLE =
            new Role(UUID.fromString("00000000-0000-0000-0000-000000000002"), RoleName.MODERATOR);
    private static final Role ADMIN_ROLE =
            new Role(UUID.fromString("00000000-0000-0000-0000-000000000003"), RoleName.ADMIN);
    private static final Role SUPER_ADMIN_ROLE =
            new Role(UUID.fromString("00000000-0000-0000-0000-000000000004"), RoleName.SUPER_ADMIN);

    private FakeAuthUserRepository authUsers;
    private FakeRefreshTokenRepository refreshTokens;
    private FakeAdminAuditRepository auditEvents;
    private FakeOutboxEventAppender outbox;
    private FakeInboxEventRepository inbox;
    private FakeEmailVerificationSender emailVerificationSender;
    private FakeVerificationResendLimiter verificationResendLimiter;
    private AdminApplicationService adminService;
    private AuthApplicationService authService;
    private JwtService jwtService;
    private UUID adminId;
    private UUID superAdminId;
    private UUID regularUserId;

    @BeforeEach
    void setUp() {
        authUsers = new FakeAuthUserRepository();
        refreshTokens = new FakeRefreshTokenRepository();
        auditEvents = new FakeAdminAuditRepository();
        outbox = new FakeOutboxEventAppender();
        inbox = new FakeInboxEventRepository();
        emailVerificationSender = new FakeEmailVerificationSender();
        verificationResendLimiter = new FakeVerificationResendLimiter();
        RoleRepository roles = name -> switch (name) {
            case USER -> Optional.of(USER_ROLE);
            case MODERATOR -> Optional.of(MODERATOR_ROLE);
            case ADMIN -> Optional.of(ADMIN_ROLE);
            case SUPER_ADMIN -> Optional.of(SUPER_ADMIN_ROLE);
        };
        JwtProperties jwtProperties = new JwtProperties();
        jwtProperties.setGenerateEphemeralKey(true);
        jwtProperties.setIssuer("parkio-test");
        jwtProperties.setAudience("parkio-test-api");
        jwtProperties.setAccessTokenTtl(Duration.ofMinutes(15));
        jwtService = new JwtService(jwtProperties, new RsaKeyProvider(jwtProperties),
                Clock.fixed(NOW, ZoneOffset.UTC), new ObjectMapper());
        AdminMetrics metrics = new AdminMetrics(new SimpleMeterRegistry());
        AdminAuditRecorder audit = new AdminAuditRecorder(auditEvents, metrics, Clock.fixed(NOW, ZoneOffset.UTC));
        authService = buildAuthService(roles);
        authService.useAdminAudit(audit);
        adminService = new AdminApplicationService(
                authUsers, refreshTokens, roles, auditEvents, outbox, inbox, authService, audit, metrics,
                Clock.fixed(NOW, ZoneOffset.UTC));

        adminId = seedUser("admin@parkio.example", Set.of(USER_ROLE, ADMIN_ROLE), AuthUserStatus.ACTIVE, true);
        superAdminId = seedUser("super@parkio.example", Set.of(SUPER_ADMIN_ROLE), AuthUserStatus.ACTIVE, true);
        regularUserId = seedUser("user@parkio.example", Set.of(USER_ROLE), AuthUserStatus.ACTIVE, true);
    }

    @Test
    void userRoleIsForbidden() {
        assertThatThrownBy(() -> adminService.suspendUser(
                        regularUserId, Set.of("USER"), regularUserId, "test"))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.FORBIDDEN);
    }

    @Test
    void adminCanSuspendRegularUser() {
        adminService.suspendUser(adminId, Set.of("ADMIN"), regularUserId, "policy violation");

        AuthUser suspended = authUsers.findById(regularUserId).orElseThrow();
        assertThat(suspended.status()).isEqualTo(AuthUserStatus.SUSPENDED);
        assertThat(suspended.sessionEpoch()).isGreaterThan(0L);
        assertThat(outbox.suspended).hasSize(1);
        assertThat(inbox.claimed).contains(outbox.suspended.getFirst().eventId());
        assertThat(auditEvents.saved).singleElement()
                .extracting(AdminAuditEvent::actionType)
                .isEqualTo(AdminAuditAction.ADMIN_USER_SUSPENDED);
    }

    @Test
    void everyAdminSuspensionNamesAFreshDecision() {
        adminService.suspendUser(adminId, Set.of("ADMIN"), regularUserId, "policy violation");
        adminService.reactivateUser(adminId, Set.of("ADMIN"), regularUserId, "appeal accepted");
        adminService.suspendUser(adminId, Set.of("ADMIN"), regularUserId, "policy violation again");

        assertThat(outbox.suspended).hasSize(2)
                .allSatisfy(event -> assertThat(event.origin()).isEqualTo(UserSuspendedEvent.ORIGIN_ADMIN_PANEL));
        UUID first = outbox.suspended.get(0).caseId();
        UUID second = outbox.suspended.get(1).caseId();
        assertThat(first).isNotNull().isNotEqualTo(new UUID(0L, 0L));
        assertThat(second).isNotNull().isNotEqualTo(new UUID(0L, 0L)).isNotEqualTo(first);
        // The account keeps the decision behind its current suspension.
        assertThat(authUsers.findById(regularUserId).orElseThrow().suspensionCaseId()).isEqualTo(second);
        // The panel's own restore names no decision, so it lifts whatever suspension is in place.
        assertThat(outbox.restored).singleElement().extracting(UserRestoredEvent::caseId).isEqualTo(new UUID(0L, 0L));
    }

    @Test
    void aModerationRestoreOfAnotherDecisionDoesNotLiftAnAdminSuspension() {
        adminService.suspendUser(adminId, Set.of("ADMIN"), regularUserId, "policy violation");

        authService.handleUserRestored(new UserRestoredEvent(
                UUID.randomUUID(), UUID.randomUUID(), regularUserId, adminId, NOW.plusSeconds(60)));

        assertThat(authUsers.findById(regularUserId).orElseThrow().status()).isEqualTo(AuthUserStatus.SUSPENDED);
    }

    @Test
    void aModerationRestoreOfTheAdminDecisionLiftsIt() {
        adminService.suspendUser(adminId, Set.of("ADMIN"), regularUserId, "policy violation");
        UUID decision = outbox.suspended.getFirst().caseId();

        authService.handleUserRestored(new UserRestoredEvent(
                UUID.randomUUID(), decision, regularUserId, adminId, NOW.plusSeconds(60)));

        assertThat(authUsers.findById(regularUserId).orElseThrow().status()).isEqualTo(AuthUserStatus.ACTIVE);
    }

    @Test
    void adminCannotSuspendSuperAdmin() {
        assertThatThrownBy(() -> adminService.suspendUser(
                        adminId, Set.of("ADMIN"), superAdminId, "attempt"))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.FORBIDDEN);
    }

    @Test
    void adminCannotGrantAdminRole() {
        assertThatThrownBy(() -> adminService.grantRole(
                        adminId, Set.of("ADMIN"), regularUserId, RoleName.ADMIN, "promote"))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.PRIVILEGE_ESCALATION);
    }

    @Test
    void superAdminCanGrantAdminRole() {
        adminService.grantRole(superAdminId, Set.of("SUPER_ADMIN"), regularUserId, RoleName.ADMIN, "promote");

        AuthUser updated = authUsers.findById(regularUserId).orElseThrow();
        assertThat(updated.hasRole(RoleName.ADMIN)).isTrue();
        assertThat(auditEvents.saved).singleElement()
                .extracting(AdminAuditEvent::actionType)
                .isEqualTo(AdminAuditAction.ADMIN_USER_ROLE_GRANTED);
    }

    @Test
    void revokingAdminInvalidatesPreviouslyIssuedAccessTokens() {
        long previousEpoch = authUsers.findById(adminId).orElseThrow().sessionEpoch();
        String oldToken = jwtService.issue(authUsers.findById(adminId).orElseThrow(), null).token();
        assertThat(jwtService.parse(oldToken).roles()).contains("ADMIN");
        refreshTokens.save(RefreshToken.issueRoot(adminId, "hash-raw-refresh", NOW.plus(Duration.ofDays(30)), NOW));

        adminService.revokeRole(superAdminId, Set.of("SUPER_ADMIN"), adminId, RoleName.ADMIN, "demote");

        AuthUser demoted = authUsers.findById(adminId).orElseThrow();
        assertThat(demoted.hasRole(RoleName.ADMIN)).isFalse();
        assertThat(demoted.sessionEpoch()).isEqualTo(previousEpoch + 1);
        assertThat(jwtService.parse(oldToken).roles()).contains("ADMIN"); // signed, but stale at the gateway
        var refreshed = authService.refresh(new RefreshTokenCommand("raw-refresh"));
        assertThat(jwtService.parse(refreshed.accessToken()).roles()).containsExactly("USER");
        assertThat(refreshed.user().sessionEpoch()).isEqualTo(previousEpoch + 1);
        assertThat(authUsers.findById(regularUserId).orElseThrow().sessionEpoch()).isZero();
    }

    @Test
    void repeatedRoleRevocationDoesNotAdvanceEpoch() {
        adminService.revokeRole(superAdminId, Set.of("SUPER_ADMIN"), adminId, RoleName.ADMIN, "demote");
        assertThatThrownBy(() -> adminService.revokeRole(
                superAdminId, Set.of("SUPER_ADMIN"), adminId, RoleName.ADMIN, "again"))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode()).isEqualTo(AuthErrorCode.CONFLICT);
        assertThat(authUsers.findById(adminId).orElseThrow().sessionEpoch()).isEqualTo(1L);
    }

    @Test
    void grantingRoleAlsoInvalidatesOldRoleSnapshot() {
        adminService.grantRole(superAdminId, Set.of("SUPER_ADMIN"), regularUserId, RoleName.ADMIN, "promote");
        assertThat(authUsers.findById(regularUserId).orElseThrow().sessionEpoch()).isEqualTo(1L);
    }

    @Test
    void revokingAllSessionsInvalidatesIssuedAccessTokens() {
        long previousEpoch = authUsers.findById(regularUserId).orElseThrow().sessionEpoch();
        RefreshToken first = RefreshToken.issueRoot(regularUserId, "hash-first", NOW.plus(Duration.ofDays(30)), NOW);
        RefreshToken second = RefreshToken.issueRoot(regularUserId, "hash-second", NOW.plus(Duration.ofDays(30)), NOW);
        refreshTokens.save(first);
        refreshTokens.save(second);

        adminService.revokeAllSessions(adminId, Set.of("ADMIN"), regularUserId, "security reset");

        assertThat(first.isRevoked()).isTrue();
        assertThat(second.isRevoked()).isTrue();
        assertThat(outbox.sessionsRevoked).singleElement().satisfies(event -> {
            assertThat(event.userId()).isEqualTo(regularUserId);
            assertThat(event.reason()).isEqualTo(UserSessionsRevokedEvent.Reason.ADMIN_ENDED_ALL);
            assertThat(event.endedSessionId()).isNull();
        });
        assertThat(authUsers.findById(regularUserId).orElseThrow().sessionEpoch())
                .isEqualTo(previousEpoch + 1);
        assertThat(authUsers.findById(adminId).orElseThrow().sessionEpoch()).isZero();
    }

    @Test
    void repeatedRevokeAllSessionsAdvancesEpochEvenWithoutRefreshTokens() {
        adminService.revokeAllSessions(adminId, Set.of("ADMIN"), regularUserId, "first");
        adminService.revokeAllSessions(adminId, Set.of("ADMIN"), regularUserId, "again");
        assertThat(authUsers.findById(regularUserId).orElseThrow().sessionEpoch()).isEqualTo(2L);
    }

    /**
     * The ended device's access token stops too, not only its refresh token: an access token is checked by the
     * account's epoch, so the other device renews its own with the refresh token it still has.
     */
    @Test
    void revokingOneSessionEndsItsAccessTokenAndLeavesOtherDevicesTheirRefreshToken() {
        RefreshToken first = RefreshToken.issueRoot(regularUserId, "hash-first", NOW.plus(Duration.ofDays(30)), NOW);
        RefreshToken second = RefreshToken.issueRoot(regularUserId, "hash-second", NOW.plus(Duration.ofDays(30)), NOW);
        refreshTokens.save(first);
        refreshTokens.save(second);

        adminService.revokeSession(adminId, Set.of("ADMIN"), regularUserId, first.id(), "one device");

        assertThat(first.isRevoked()).isTrue();
        assertThat(second.isRevoked()).isFalse();
        assertThat(outbox.sessionsRevoked).singleElement().satisfies(event -> {
            assertThat(event.reason()).isEqualTo(UserSessionsRevokedEvent.Reason.ADMIN_ENDED_ONE);
            assertThat(event.endedSessionId()).isEqualTo(first.tokenFamilyId());
        });
        assertThat(authUsers.findById(regularUserId).orElseThrow().sessionEpoch()).isEqualTo(1L);
        assertThatThrownBy(() -> adminService.revokeSession(
                adminId, Set.of("ADMIN"), regularUserId, first.id(), "again"))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode()).isEqualTo(AuthErrorCode.SESSION_NOT_FOUND);
        assertThat(authUsers.findById(regularUserId).orElseThrow().sessionEpoch()).isEqualTo(1L);
        assertThat(authService.refresh(new RefreshTokenCommand("second")).user().sessionEpoch()).isEqualTo(1L);
    }

    /** Ending one session makes the account's other devices renew, so the next id on the open page is an old one. */
    @Test
    void aSessionThatWasRenewedSinceThePageWasReadIsStillEnded() {
        RefreshToken listed = RefreshToken.issueRoot(regularUserId, "hash-listed", NOW.plus(Duration.ofDays(30)), NOW);
        refreshTokens.save(listed);
        authService.refresh(new RefreshTokenCommand("listed"));
        assertThat(refreshTokens.findActiveSessionsForUser(regularUserId, NOW)).singleElement()
                .satisfies(live -> assertThat(live.id()).isNotEqualTo(listed.id()));

        adminService.revokeSession(adminId, Set.of("ADMIN"), regularUserId, listed.id(), "one device");

        assertThat(refreshTokens.findActiveSessionsForUser(regularUserId, NOW)).isEmpty();
        assertThat(outbox.sessionsRevoked).singleElement()
                .satisfies(event -> assertThat(event.endedSessionId()).isEqualTo(listed.tokenFamilyId()));
    }

    @Test
    void theUserRoleCannotBeRemoved() {
        assertThatThrownBy(() -> adminService.revokeRole(
                        superAdminId, Set.of("SUPER_ADMIN"), regularUserId, RoleName.USER, "lock out"))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.INVALID_ADMIN_ACTION);
        assertThat(authUsers.findById(regularUserId).orElseThrow().hasRole(RoleName.USER)).isTrue();
        assertThat(authUsers.findById(regularUserId).orElseThrow().sessionEpoch()).isZero();
        assertThat(auditEvents.saved).isEmpty();
    }

    /** Verified and unverified accounts leave out the erased ones, so their share of the total would sink. */
    @Test
    void theVerificationRateLeavesOutErasedAccounts() {
        seedUser("pending@parkio.example", Set.of(USER_ROLE), AuthUserStatus.PENDING_VERIFICATION, false);
        double before = adminService.getDashboardSummary().verificationConversionRate();
        assertThat(before).isEqualTo(0.75);

        seedErasureLocked(AuthUserStatus.ERASED, Set.of(USER_ROLE));
        seedErasureLocked(AuthUserStatus.ERASURE_IN_PROGRESS, Set.of(USER_ROLE));

        assertThat(adminService.getDashboardSummary().verificationConversionRate()).isEqualTo(0.75);
    }

    /** One query for the page, not one per listed account. */
    @Test
    void theUserListCountsSessionsOnceForThePage() {
        refreshTokens.save(RefreshToken.issueRoot(regularUserId, "hash-a", NOW.plus(Duration.ofDays(30)), NOW));
        refreshTokens.save(RefreshToken.issueRoot(regularUserId, "hash-b", NOW.plus(Duration.ofDays(30)), NOW));

        PageResult<AdminUserSummary> page = adminService.listUsers(
                new AdminUserSearchQuery(null, null, null, null, null, null, null, null, 0, 20, null));

        assertThat(page.content()).hasSize(3).allSatisfy(user -> assertThat(user.activeSessionCount())
                .isEqualTo(user.id().equals(regularUserId) ? 2 : 0));
        assertThat(refreshTokens.groupedCounts).isEqualTo(1);
        assertThat(refreshTokens.singleCounts).isZero();
    }

    @Test
    void theAuditLogNamesActorTargetAndWhatTheActionDid() {
        refreshTokens.save(RefreshToken.issueRoot(regularUserId, "hash-a", NOW.plus(Duration.ofDays(30)), NOW));
        adminService.revokeAllSessions(adminId, Set.of("ADMIN"), regularUserId, "security reset");
        adminService.grantRole(superAdminId, Set.of("SUPER_ADMIN"), regularUserId, RoleName.MODERATOR, "help out");

        List<AdminAuditSummary> rows = adminService.listAuditEvents(
                new AdminAuditSearchQuery(null, null, null, null, null, null, null, 0, 20, null)).content();

        assertThat(rows).extracting(AdminAuditSummary::actorEmail)
                .containsExactly("admin@parkio.example", "super@parkio.example");
        assertThat(rows).extracting(AdminAuditSummary::targetEmail).containsOnly("user@parkio.example");
        assertThat(rows.get(0).details()).isEqualTo(AdminAuditDetails.ofRevokedSessions(1));
        assertThat(rows.get(1).details()).isEqualTo(AdminAuditDetails.ofRole("MODERATOR"));
        assertThat(authUsers.emailLookups).isEqualTo(1);
    }

    /** Endpoints that take the reason from a query or an optional body are bounded here, before the audit insert. */
    @Test
    void aReasonLongerThanTheAuditColumnIsRefused() {
        assertThatThrownBy(() -> adminService.revokeAllSessions(adminId, Set.of("ADMIN"), regularUserId, "r".repeat(513)))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.INVALID_ADMIN_ACTION);
        assertThat(auditEvents.saved).isEmpty();
    }

    /** The mail cannot be taken back, so the reason is checked before it goes out. */
    @Test
    void aResendWithAReasonLongerThanTheAuditColumnSendsNothing() {
        UUID target = seedUser("pending@parkio.example", Set.of(USER_ROLE), AuthUserStatus.PENDING_VERIFICATION, false);

        assertThatThrownBy(() -> adminService.resendVerification(adminId, Set.of("ADMIN"), target, "r".repeat(513)))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.INVALID_ADMIN_ACTION);
        assertThat(emailVerificationSender.sentTo).isEmpty();
        assertThat(auditEvents.saved).isEmpty();
    }

    @Test
    void aResendDuringTheCooldownSaysHowLongItLasts() {
        UUID target = seedUser("pending@parkio.example", Set.of(USER_ROLE), AuthUserStatus.PENDING_VERIFICATION, false);
        verificationResendLimiter.running = Duration.ofSeconds(42);

        assertThatThrownBy(() -> adminService.resendVerification(adminId, Set.of("ADMIN"), target, "support"))
                .isInstanceOfSatisfying(RateLimitedException.class, limited -> {
                    assertThat(limited.errorCode()).isEqualTo(AuthErrorCode.RATE_LIMITED);
                    assertThat(limited.retryAfter()).isEqualTo(Duration.ofSeconds(42));
                });
        assertThat(emailVerificationSender.sentTo).isEmpty();
        assertThat(auditEvents.saved).isEmpty();
    }

    @Test
    void anAdminCannotSuspendTheirOwnAccount() {
        assertThatThrownBy(() -> adminService.suspendUser(adminId, Set.of("ADMIN"), adminId, "self"))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.INVALID_ADMIN_ACTION);
        assertThatThrownBy(() -> adminService.suspendUser(
                        superAdminId, Set.of("SUPER_ADMIN"), superAdminId, "self"))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.INVALID_ADMIN_ACTION);
        assertThat(authUsers.findById(superAdminId).orElseThrow().status()).isEqualTo(AuthUserStatus.ACTIVE);
        assertThat(outbox.suspended).isEmpty();
    }

    @Test
    void theLastActiveSuperAdminCannotBeSuspended() {
        seedUser("suspended-super@parkio.example", Set.of(SUPER_ADMIN_ROLE), AuthUserStatus.SUSPENDED, true);

        // An access token still naming a SUPER_ADMIN role the actor no longer holds.
        assertThatThrownBy(() -> adminService.suspendUser(
                        adminId, Set.of("SUPER_ADMIN"), superAdminId, "takeover"))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.LAST_SUPER_ADMIN);
        assertThat(authUsers.findById(superAdminId).orElseThrow().status()).isEqualTo(AuthUserStatus.ACTIVE);
    }

    @Test
    void theLastActiveSuperAdminKeepsTheRoleWhileTheOtherHoldersAreSuspended() {
        seedUser("suspended-super@parkio.example", Set.of(SUPER_ADMIN_ROLE), AuthUserStatus.SUSPENDED, true);

        assertThatThrownBy(() -> adminService.revokeRole(
                        superAdminId, Set.of("SUPER_ADMIN"), superAdminId, RoleName.SUPER_ADMIN, "demote"))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.LAST_SUPER_ADMIN);
        assertThat(authUsers.findById(superAdminId).orElseThrow().hasRole(RoleName.SUPER_ADMIN)).isTrue();
    }

    @Test
    void aModerationSuspensionOfASuperAdminAppliesOnlyWhenASuperAdminDecidedIt() {
        authService.handleUserSuspended(new UserSuspendedEvent(
                UUID.randomUUID(), UUID.randomUUID(), superAdminId, adminId, NOW, null));
        assertThat(authUsers.findById(superAdminId).orElseThrow().status()).isEqualTo(AuthUserStatus.ACTIVE);

        UUID otherSuper = seedUser("other-super@parkio.example", Set.of(SUPER_ADMIN_ROLE), AuthUserStatus.ACTIVE, true);
        authService.handleUserSuspended(new UserSuspendedEvent(
                UUID.randomUUID(), UUID.randomUUID(), superAdminId, otherSuper, NOW, null));
        assertThat(authUsers.findById(superAdminId).orElseThrow().status()).isEqualTo(AuthUserStatus.SUSPENDED);
        assertThat(auditEvents.saved).extracting(AdminAuditEvent::result)
                .containsExactly(AdminAuditResult.FAILURE, AdminAuditResult.SUCCESS);
        assertThat(AdminAuditDetails.parse(auditEvents.saved.getFirst().metadataJson()).errorCode())
                .isEqualTo("FORBIDDEN");
    }

    /** The admin panel refuses it (LAST_SUPER_ADMIN); a decision on a case about themselves went around that. */
    @Test
    void aModerationDecisionCannotSuspendTheLastSuperAdminWhoCanSignIn() {
        seedUser("suspended-super@parkio.example", Set.of(SUPER_ADMIN_ROLE), AuthUserStatus.SUSPENDED, true);

        authService.handleUserSuspended(new UserSuspendedEvent(
                UUID.randomUUID(), UUID.randomUUID(), superAdminId, superAdminId, NOW, null));

        AuthUser untouched = authUsers.findById(superAdminId).orElseThrow();
        assertThat(untouched.status()).isEqualTo(AuthUserStatus.ACTIVE);
        assertThat(untouched.sessionEpoch()).isZero();
        assertThat(auditEvents.saved).singleElement().satisfies(row -> {
            assertThat(row.result()).isEqualTo(AdminAuditResult.FAILURE);
            assertThat(AdminAuditDetails.parse(row.metadataJson()).errorCode()).isEqualTo("LAST_SUPER_ADMIN");
        });
    }

    /** Its rows were just cleared of cases; a decision that arrives late must not bring one back. */
    @Test
    void aModerationDecisionOnAnErasedSuperAdminLeavesNoRow() {
        UUID erased = seedUser("erased-super@parkio.example", Set.of(SUPER_ADMIN_ROLE), AuthUserStatus.ERASED, false);

        authService.handleUserSuspended(new UserSuspendedEvent(
                UUID.randomUUID(), UUID.randomUUID(), erased, adminId, NOW, null, "ABUSE_REPORT"));

        assertThat(authUsers.findById(erased).orElseThrow().status()).isEqualTo(AuthUserStatus.ERASED);
        assertThat(auditEvents.saved).isEmpty();
    }

    /** The decision can still be on its way when the moderator's own account is deleted; it applies all the same. */
    @Test
    void aDecisionOfAnErasedModeratorIsRecordedWithoutItsCase() {
        UUID erased = seedUser("erased-mod@parkio.example", Set.of(ADMIN_ROLE), AuthUserStatus.ERASED, false);

        authService.handleUserSuspended(new UserSuspendedEvent(
                UUID.randomUUID(), UUID.randomUUID(), regularUserId, erased, NOW, null, "ABUSE_REPORT"));

        assertThat(authUsers.findById(regularUserId).orElseThrow().status()).isEqualTo(AuthUserStatus.SUSPENDED);
        assertThat(auditEvents.saved).singleElement().satisfies(row -> {
            assertThat(row.actorUserId()).isEqualTo(erased);
            assertThat(row.reason()).isNull();
            assertThat(row.metadataJson()).isEqualTo("{\"revokedCount\":0,\"origin\":\"MODERATION\"}");
        });
    }

    /** Only a super admin lifts a super admin's suspension in the panel, so a moderation decision needs one too. */
    @Test
    void aModerationRestoreOfASuperAdminNeedsASuperAdmin() {
        UUID suspended = seedUser("suspended-super@parkio.example", Set.of(SUPER_ADMIN_ROLE),
                AuthUserStatus.SUSPENDED, true);

        authService.handleUserRestored(new UserRestoredEvent(
                UUID.randomUUID(), UserRestoredEvent.NO_CASE, suspended, adminId, NOW.plusSeconds(60)));
        assertThat(authUsers.findById(suspended).orElseThrow().status()).isEqualTo(AuthUserStatus.SUSPENDED);

        authService.handleUserRestored(new UserRestoredEvent(
                UUID.randomUUID(), UserRestoredEvent.NO_CASE, suspended, superAdminId, NOW.plusSeconds(60)));
        assertThat(authUsers.findById(suspended).orElseThrow().status()).isEqualTo(AuthUserStatus.ACTIVE);
        assertThat(auditEvents.saved).extracting(AdminAuditEvent::result)
                .containsExactly(AdminAuditResult.FAILURE, AdminAuditResult.SUCCESS);
    }

    /** The other services do not know the role and have applied the decision; the correction undoes it there. */
    @Test
    void aRefusedSuspensionOfASuperAdminIsTakenBackForTheOtherServices() {
        UserSuspendedEvent refused = new UserSuspendedEvent(
                UUID.randomUUID(), UUID.randomUUID(), superAdminId, adminId, NOW.minusSeconds(5), null, "ABUSE_REPORT");

        authService.handleUserSuspended(refused);
        authService.handleUserSuspended(refused);

        assertThat(authUsers.findById(superAdminId).orElseThrow().status()).isEqualTo(AuthUserStatus.ACTIVE);
        assertThat(outbox.suspended).isEmpty();
        assertThat(outbox.restored).singleElement().satisfies(correction -> {
            assertThat(correction.userId()).isEqualTo(superAdminId);
            assertThat(correction.caseId()).isEqualTo(UserRestoredEvent.NO_CASE);
            assertThat(correction.moderatorId()).isNull();
            assertThat(correction.caseReason()).isNull();
            // Later than the refused decision, whichever of the two a service reads first, and no later than that:
            // a decision made since, which may already be on its way, has to win over the correction.
            assertThat(correction.occurredAt()).isAfter(refused.occurredAt())
                    .isBeforeOrEqualTo(refused.occurredAt().plusMillis(1));
            assertThat(inbox.claimed).as("its own consumer skips it").contains(correction.eventId());
        });
    }

    @Test
    void theRefusedSuspensionOfTheLastSuperAdminIsTakenBackToo() {
        authService.handleUserSuspended(new UserSuspendedEvent(
                UUID.randomUUID(), UUID.randomUUID(), superAdminId, superAdminId, NOW, null));

        assertThat(outbox.restored).singleElement()
                .satisfies(correction -> assertThat(correction.userId()).isEqualTo(superAdminId));
    }

    /** The other services hold the account as suspended already, which is what it is. */
    @Test
    void aRefusedSuspensionOfASuspendedSuperAdminNeedsNoCorrection() {
        UUID suspended = seedUser("suspended-super@parkio.example", Set.of(SUPER_ADMIN_ROLE),
                AuthUserStatus.SUSPENDED, true);

        authService.handleUserSuspended(new UserSuspendedEvent(
                UUID.randomUUID(), UUID.randomUUID(), suspended, adminId, NOW, null));

        assertThat(auditEvents.saved).singleElement()
                .satisfies(row -> assertThat(row.result()).isEqualTo(AdminAuditResult.FAILURE));
        assertThat(outbox.suspended).isEmpty();
        assertThat(outbox.restored).isEmpty();
    }

    @Test
    void aRefusedRestoreOfASuperAdminIsTakenBackForTheOtherServices() {
        UUID suspended = seedUser("suspended-super@parkio.example", Set.of(SUPER_ADMIN_ROLE),
                AuthUserStatus.SUSPENDED, true);
        UserRestoredEvent refused = new UserRestoredEvent(
                UUID.randomUUID(), UUID.randomUUID(), suspended, adminId, NOW.minusSeconds(5));

        authService.handleUserRestored(refused);
        authService.handleUserRestored(refused);

        assertThat(authUsers.findById(suspended).orElseThrow().status()).isEqualTo(AuthUserStatus.SUSPENDED);
        assertThat(outbox.restored).isEmpty();
        assertThat(outbox.suspended).singleElement().satisfies(correction -> {
            assertThat(correction.userId()).isEqualTo(suspended);
            assertThat(correction.caseId()).isEqualTo(UserRestoredEvent.NO_CASE);
            assertThat(correction.moderatorId()).isNull();
            // Not the panel's origin: moderation-service would record a decision that nobody made.
            assertThat(correction.origin()).isNull();
            assertThat(correction.occurredAt()).isAfter(refused.occurredAt())
                    .isBeforeOrEqualTo(refused.occurredAt().plusMillis(1));
            assertThat(inbox.claimed).as("its own consumer skips it").contains(correction.eventId());
        });
    }

    @Test
    void aDecisionThatAppliesIsNotTakenBack() {
        UUID caseId = UUID.randomUUID();
        authService.handleUserSuspended(new UserSuspendedEvent(
                UUID.randomUUID(), caseId, regularUserId, adminId, NOW, null));
        authService.handleUserRestored(new UserRestoredEvent(
                UUID.randomUUID(), caseId, regularUserId, adminId, NOW.plusSeconds(60)));
        UUID otherSuper = seedUser("other-super@parkio.example", Set.of(SUPER_ADMIN_ROLE), AuthUserStatus.ACTIVE, true);
        authService.handleUserSuspended(new UserSuspendedEvent(
                UUID.randomUUID(), UUID.randomUUID(), superAdminId, otherSuper, NOW, null));

        assertThat(outbox.suspended).isEmpty();
        assertThat(outbox.restored).isEmpty();
    }
    /** A suspension decided on a moderation case was in no audit log an admin can read. */
    @Test
    void aModerationDecisionOnAnAccountIsInTheAuditLog() {
        UUID caseId = UUID.randomUUID();
        refreshTokens.save(RefreshToken.issueRoot(regularUserId, "hash-a", NOW.plus(Duration.ofDays(30)), NOW));

        authService.handleUserSuspended(new UserSuspendedEvent(
                UUID.randomUUID(), caseId, regularUserId, adminId, NOW, null, "ABUSE_REPORT"));
        authService.handleUserRestored(new UserRestoredEvent(
                UUID.randomUUID(), caseId, regularUserId, adminId, NOW.plusSeconds(60)));
        // A restore of an account that is active changes nothing and is no row.
        authService.handleUserRestored(new UserRestoredEvent(
                UUID.randomUUID(), caseId, regularUserId, adminId, NOW.plusSeconds(120)));

        assertThat(auditEvents.saved).extracting(AdminAuditEvent::actionType).containsExactly(
                AdminAuditAction.ADMIN_USER_SUSPENDED, AdminAuditAction.ADMIN_USER_REACTIVATED);
        AdminAuditEvent suspension = auditEvents.saved.getFirst();
        assertThat(suspension.result()).isEqualTo(AdminAuditResult.SUCCESS);
        assertThat(suspension.actorUserId()).isEqualTo(adminId);
        assertThat(suspension.actorRoles()).isEqualTo("ADMIN,USER");
        assertThat(suspension.targetResourceId()).isEqualTo(regularUserId);
        assertThat(suspension.reason()).isEqualTo("ABUSE_REPORT");
        assertThat(AdminAuditDetails.parse(suspension.metadataJson()))
                .isEqualTo(AdminAuditDetails.ofModerationCase(caseId, "ABUSE_REPORT").withRevokedCount(1));
    }

    @Test
    void aModerationRestoreDoesNotLiftABan() {
        UUID banned = seedUser("banned@parkio.example", Set.of(USER_ROLE), AuthUserStatus.BANNED, true);

        authService.handleUserRestored(new UserRestoredEvent(
                UUID.randomUUID(), UUID.randomUUID(), banned, adminId, NOW.plusSeconds(60)));

        assertThat(authUsers.findById(banned).orElseThrow().status()).isEqualTo(AuthUserStatus.BANNED);
    }

    @Test
    void cannotRemoveLastSuperAdmin() {
        assertThatThrownBy(() -> adminService.revokeRole(
                        superAdminId, Set.of("SUPER_ADMIN"), superAdminId, RoleName.SUPER_ADMIN, "demote"))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.LAST_SUPER_ADMIN);
    }

    @Test
    void auditEventCreatedOnSuccess() {
        adminService.revokeAllSessions(adminId, Set.of("ADMIN"), regularUserId, "security reset");

        assertThat(auditEvents.saved).singleElement()
                .satisfies(event -> {
                    assertThat(event.result()).isEqualTo(AdminAuditResult.SUCCESS);
                    assertThat(event.actorUserId()).isEqualTo(adminId);
                    assertThat(event.targetResourceId()).isEqualTo(regularUserId);
                });
    }

    @Test
    void summariesExcludeSensitiveFields() {
        PageResult<AdminUserSummary> page = adminService.listUsers(
                new AdminUserSearchQuery(null, null, regularUserId, null, null, null, null, null, 0, 20, null));

        assertThat(page.content()).singleElement().satisfies(summary -> {
            assertThat(summary.email()).isEqualTo("user@parkio.example");
            assertThat(summary).hasOnlyFields(
                    "id", "email", "status", "emailVerified", "roles", "createdAt", "activeSessionCount");
        });
    }

    @ParameterizedTest
    @EnumSource(value = AuthUserStatus.class, names = {"ERASURE_IN_PROGRESS", "ERASED"})
    void suspendRefusesErasureLockedAccountAndRecordsNothing(AuthUserStatus status) {
        UUID target = seedErasureLocked(status, Set.of(USER_ROLE));

        assertThatThrownBy(() -> adminService.suspendUser(adminId, Set.of("ADMIN"), target, "spam"))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.INVALID_ADMIN_ACTION);

        AuthUser after = authUsers.findById(target).orElseThrow();
        assertThat(after.status()).isEqualTo(status);
        assertThat(after.sessionEpoch()).isZero();
        assertThat(outbox.suspended).isEmpty();
        assertThat(inbox.claimed).isEmpty();
        assertThat(auditEvents.saved).isEmpty();
    }

    @Test
    void suspendRecordsNothingWhenANewerStatusChangeAlreadyApplied() {
        AuthUser user = new AuthUser(
                UUID.randomUUID(), "later@parkio.example", "bcrypt-hash-secret", AuthUserStatus.ACTIVE,
                NOW.plus(Duration.ofMinutes(1)), true, NOW, null, null, null, EmailLocale.TR, 0L,
                Set.of(USER_ROLE), NOW.minus(Duration.ofDays(1)), null);
        authUsers.save(user);

        assertThatThrownBy(() -> adminService.suspendUser(adminId, Set.of("ADMIN"), user.id(), "spam"))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.CONFLICT);

        assertThat(user.status()).isEqualTo(AuthUserStatus.ACTIVE);
        assertThat(user.sessionEpoch()).isZero();
        assertThat(outbox.suspended).isEmpty();
        assertThat(auditEvents.saved).isEmpty();
    }

    @Test
    void reactivateRecordsNothingWhenANewerStatusChangeAlreadyApplied() {
        AuthUser user = new AuthUser(
                UUID.randomUUID(), "later@parkio.example", "bcrypt-hash-secret", AuthUserStatus.SUSPENDED,
                NOW.plus(Duration.ofMinutes(1)), true, NOW, null, null, null, EmailLocale.TR, 0L,
                Set.of(USER_ROLE), NOW.minus(Duration.ofDays(1)), null);
        authUsers.save(user);

        assertThatThrownBy(() -> adminService.reactivateUser(adminId, Set.of("ADMIN"), user.id(), "appeal"))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.CONFLICT);

        assertThat(user.status()).isEqualTo(AuthUserStatus.SUSPENDED);
        assertThat(outbox.restored).isEmpty();
        assertThat(auditEvents.saved).isEmpty();
    }

    @ParameterizedTest
    @EnumSource(value = AuthUserStatus.class, names = {"ERASURE_IN_PROGRESS", "ERASED"})
    void reactivateRefusesErasureLockedAccountAndRecordsNothing(AuthUserStatus status) {
        UUID target = seedErasureLocked(status, Set.of(USER_ROLE));

        assertThatThrownBy(() -> adminService.reactivateUser(adminId, Set.of("ADMIN"), target, "appeal"))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.INVALID_ADMIN_ACTION);

        assertThat(authUsers.findById(target).orElseThrow().status()).isEqualTo(status);
        assertThat(outbox.restored).isEmpty();
        assertThat(auditEvents.saved).isEmpty();
    }

    @ParameterizedTest
    @EnumSource(value = AuthUserStatus.class, names = {"ERASURE_IN_PROGRESS", "ERASED"})
    void grantRoleRefusesErasureLockedAccountAndRecordsNothing(AuthUserStatus status) {
        UUID target = seedErasureLocked(status, Set.of(USER_ROLE));

        assertThatThrownBy(() -> adminService.grantRole(
                        superAdminId, Set.of("SUPER_ADMIN"), target, RoleName.MODERATOR, "promote"))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.INVALID_ADMIN_ACTION);

        AuthUser after = authUsers.findById(target).orElseThrow();
        assertThat(after.hasRole(RoleName.MODERATOR)).isFalse();
        assertThat(after.sessionEpoch()).isZero();
        assertThat(auditEvents.saved).isEmpty();
    }

    @Test
    void resendVerificationSendsALinkToAnUnverifiedAccount() {
        UUID target = seedUser("pending@parkio.example", Set.of(USER_ROLE), AuthUserStatus.PENDING_VERIFICATION, false);

        adminService.resendVerification(adminId, Set.of("ADMIN"), target, "support ticket");

        assertThat(authUsers.findById(target).orElseThrow().emailVerificationTokenHash()).isNotNull();
        assertThat(emailVerificationSender.sentTo).containsExactly("pending@parkio.example");
        assertThat(auditEvents.saved).singleElement()
                .extracting(AdminAuditEvent::actionType)
                .isEqualTo(AdminAuditAction.ADMIN_VERIFICATION_RESENT);
    }

    /** AU-5: an account that never verified its address is not made active by lifting its suspension. */
    @Test
    void reactivatingAnAccountThatNeverVerifiedLeavesItWaitingForItsVerification() {
        UUID target = seedUser("pending@parkio.example", Set.of(USER_ROLE), AuthUserStatus.PENDING_VERIFICATION, false);
        adminService.suspendUser(adminId, Set.of("ADMIN"), target, "synthetic suspension");

        adminService.reactivateUser(adminId, Set.of("ADMIN"), target, "synthetic mistake");

        assertThat(authUsers.findById(target).orElseThrow().status()).isEqualTo(AuthUserStatus.PENDING_VERIFICATION);
    }

    /** Erasure clears emailVerified, so only the erasure lock keeps a link off the tombstone address. */
    @ParameterizedTest
    @EnumSource(value = AuthUserStatus.class, names = {"ERASURE_IN_PROGRESS", "ERASED"})
    void resendVerificationRefusesErasureLockedAccountAndSendsNothing(AuthUserStatus status) {
        UUID target = seedErasureLocked(status, Set.of(USER_ROLE));

        assertThatThrownBy(() -> adminService.resendVerification(adminId, Set.of("ADMIN"), target, "support"))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.INVALID_ADMIN_ACTION);

        assertThat(authUsers.findById(target).orElseThrow().emailVerificationTokenHash()).isNull();
        assertThat(emailVerificationSender.sentTo).isEmpty();
        assertThat(auditEvents.saved).isEmpty();
    }

    /** Taking access away stays possible on an account being erased: refusing it would only weaken containment. */
    @ParameterizedTest
    @EnumSource(value = AuthUserStatus.class, names = {"ERASURE_IN_PROGRESS", "ERASED"})
    void erasureLockedAccountStillLosesSessionsAndRoles(AuthUserStatus status) {
        UUID target = seedErasureLocked(status, Set.of(USER_ROLE, MODERATOR_ROLE));

        adminService.revokeAllSessions(adminId, Set.of("ADMIN"), target, "containment");
        adminService.revokeRole(superAdminId, Set.of("SUPER_ADMIN"), target, RoleName.MODERATOR, "cleanup");

        AuthUser after = authUsers.findById(target).orElseThrow();
        assertThat(after.hasRole(RoleName.MODERATOR)).isFalse();
        assertThat(after.sessionEpoch()).isEqualTo(2L);
        assertThat(auditEvents.saved)
                .extracting(AdminAuditEvent::actionType)
                .containsExactly(
                        AdminAuditAction.ADMIN_USER_SESSIONS_REVOKED, AdminAuditAction.ADMIN_USER_ROLE_REVOKED);
    }

    private UUID seedErasureLocked(AuthUserStatus status, Set<Role> roles) {
        // AuthUser#finishErasure leaves the row unverified at a tombstone address.
        String email = status == AuthUserStatus.ERASED
                ? "erased-" + UUID.randomUUID() + "@invalid.localhost"
                : "leaving@parkio.example";
        return seedUser(email, roles, status, false);
    }

    private AuthApplicationService buildAuthService(RoleRepository roles) {
        return new AuthApplicationService(
                authUsers,
                roles,
                refreshTokens,
                new FakePasswordResetRepository(),
                outbox,
                inbox,
                new FakePasswordHasher(),
                jwtService,
                new FakeRefreshTokenHasher(),
                new FakeSecureTokenGenerator(),
                new FakeLoginFailureTracker(),
                verificationResendLimiter,
                new FakePasswordResetLimiter(),
                emailVerificationSender,
                new FakePasswordResetEmailSender(),
                new com.parkio.auth.application.PasswordPolicy(),
                openRegistrationGate(),
                Clock.fixed(NOW, ZoneOffset.UTC),
                org.springframework.transaction.support.TransactionOperations.withoutTransaction(),
                Duration.ofDays(30),
                Duration.ofDays(90),
                Duration.ofHours(24),
                Duration.ofHours(1),
                raw -> "next-" + raw,
                Duration.ZERO,
                new io.micrometer.core.instrument.simple.SimpleMeterRegistry(),
                new NoopRegistrationInviteRepository(),
                org.mockito.Mockito.mock(com.parkio.auth.application.RegistrationMailLimiter.class),
                (email, locale) -> { },
                com.parkio.auth.application.LoginThrottleKeys.ephemeral(),
                true);
    }

    private static RegistrationGateService openRegistrationGate() {
        RegistrationProperties properties = new RegistrationProperties();
        properties.setMode(RegistrationMode.OPEN);
        return new RegistrationGateService(
                properties,
                new NoopRegistrationInviteRepository(),
                new FakeRefreshTokenHasher(),
                Clock.fixed(NOW, ZoneOffset.UTC));
    }

    private UUID seedUser(String email, Set<Role> roles, AuthUserStatus status, boolean verified) {
        AuthUser user = new AuthUser(
                UUID.randomUUID(),
                email,
                "bcrypt-hash-secret",
                status,
                null,
                verified,
                verified ? NOW : null,
                null,
                null,
                null,
                EmailLocale.TR,
                0L,
                roles,
                NOW.minus(Duration.ofDays(1)),
                null);
        authUsers.save(user);
        return user.id();
    }

    private static final class FakeAuthUserRepository implements AuthUserRepository {
        private final Map<UUID, AuthUser> byId = new HashMap<>();
        private int emailLookups;

        @Override
        public Map<UUID, String> findEmails(Collection<UUID> ids) {
            emailLookups++;
            return byId.values().stream()
                    .filter(u -> ids.contains(u.id()) && !u.status().isErasureLocked())
                    .collect(Collectors.toMap(AuthUser::id, AuthUser::email));
        }

        @Override
        public AuthUser save(AuthUser user) {
            byId.put(user.id(), user);
            return user;
        }

        @Override
        public Optional<AuthUser> findById(UUID id) {
            return Optional.ofNullable(byId.get(id));
        }

        @Override
        public Optional<AuthUser> findByEmail(String email) {
            return byId.values().stream().filter(u -> u.email().equals(email)).findFirst();
        }

        @Override
        public Optional<AuthUser> findByEmailVerificationTokenHash(String tokenHash) {
            return Optional.empty();
        }

        @Override
        public boolean existsByEmail(String email) {
            return byId.values().stream().anyMatch(u -> u.email().equals(email));
        }

        @Override
        public PageResult<AuthUser> search(AdminUserSearchQuery query) {
            List<AuthUser> all = new ArrayList<>(byId.values());
            if (query.userId() != null) {
                all = all.stream().filter(u -> u.id().equals(query.userId())).toList();
            }
            return new PageResult<>(all, 0, all.size(), all.size(), 1);
        }

        @Override
        public long count() {
            return byId.size();
        }

        @Override
        public long countByStatus(AuthUserStatus status) {
            return byId.values().stream().filter(u -> u.status() == status).count();
        }

        @Override
        public long countVerified() {
            return byId.values().stream()
                    .filter(u -> u.emailVerified() && !u.status().isErasureLocked()).count();
        }

        @Override
        public long countUnverified() {
            return byId.values().stream()
                    .filter(u -> !u.emailVerified() && !u.status().isErasureLocked()).count();
        }

        @Override
        public long countCreatedSince(Instant since) {
            return byId.values().stream().filter(u -> !u.createdAt().isBefore(since)).count();
        }

        @Override
        public long countByRole(RoleName roleName) {
            return byId.values().stream().filter(u -> u.hasRole(roleName)).count();
        }

        @Override
        public long countUndeletedByRole(RoleName roleName) {
            return byId.values().stream().filter(u -> u.hasRole(roleName) && !u.status().isErasureLocked()).count();
        }

        @Override
        public long countByRoleAndStatus(RoleName roleName, AuthUserStatus status) {
            return byId.values().stream().filter(u -> u.hasRole(roleName) && u.status() == status).count();
        }

        @Override
        public boolean applyPreferredLocale(UUID userId, com.parkio.auth.domain.EmailLocale locale,
                                            Instant occurredAt) {
            return false;
        }
    }

    private static final class FakeRefreshTokenRepository implements RefreshTokenRepository {
        private final Map<UUID, RefreshToken> byId = new HashMap<>();
        private int groupedCounts;
        private int singleCounts;

        @Override
        public Map<UUID, Long> countActiveForUsers(Collection<UUID> userIds, Instant now) {
            groupedCounts++;
            return byId.values().stream()
                    .filter(t -> userIds.contains(t.userId()) && t.isActive(now))
                    .collect(Collectors.groupingBy(RefreshToken::userId, Collectors.counting()));
        }

        @Override
        public RefreshToken save(RefreshToken token) {
            byId.put(token.id(), token);
            return token;
        }

        @Override
        public Optional<RefreshToken> findByTokenHash(String tokenHash) {
            return byId.values().stream().filter(token -> token.tokenHash().equals(tokenHash)).findFirst();
        }

        @Override
        public boolean claimSuccessorReplay(UUID parentId, UUID successorId, Instant rotatedNoEarlierThan,
                                            Instant now) {
            return false;
        }

        @Override
        public int revokeActiveFamily(UUID tokenFamilyId, com.parkio.auth.domain.RefreshTokenRevocationReason reason,
                                      Instant revokedAt) {
            int revoked = 0;
            for (RefreshToken token : byId.values()) {
                if (token.tokenFamilyId().equals(tokenFamilyId) && !token.isRevoked()) {
                    token.revoke(reason, revokedAt);
                    revoked++;
                }
            }
            return revoked;
        }

        @Override
        public int revokeAllActiveForUser(UUID userId,
                                          com.parkio.auth.domain.RefreshTokenRevocationReason reason,
                                          Instant revokedAt) {
            int revoked = 0;
            for (RefreshToken token : byId.values()) {
                if (token.userId().equals(userId) && !token.isRevoked()) {
                    token.revoke(reason, revokedAt);
                    revoked++;
                }
            }
            return revoked;
        }

        @Override
        public List<RefreshToken> findActiveSessionsForUser(UUID userId, Instant now) {
            return byId.values().stream().filter(t -> t.userId().equals(userId) && t.isActive(now)).toList();
        }

        @Override
        public long countActiveForUser(UUID userId, Instant now) {
            singleCounts++;
            return findActiveSessionsForUser(userId, now).size();
        }

        @Override
        public long countAllActive(Instant now) {
            return byId.values().stream().filter(t -> t.isActive(now)).count();
        }

        @Override
        public long countReuseDetected() {
            return 0;
        }

        @Override
        public Optional<RefreshToken> findByIdAndUserId(UUID sessionId, UUID userId) {
            RefreshToken token = byId.get(sessionId);
            if (token != null && token.userId().equals(userId)) {
                return Optional.of(token);
            }
            return Optional.empty();
        }
    }

    private static final class FakeAdminAuditRepository implements AdminAuditEventRepository {
        private final List<AdminAuditEvent> saved = new ArrayList<>();

        @Override
        public void save(AdminAuditEvent event) {
            saved.add(event);
        }

        @Override
        public PageResult<AdminAuditEvent> search(AdminAuditSearchQuery query) {
            return new PageResult<>(saved, 0, saved.size(), saved.size(), 1);
        }

        @Override
        public List<AdminAuditEvent> findRecentForTarget(String targetResourceType, UUID targetResourceId, int limit) {
            return saved.stream()
                    .filter(e -> targetResourceId.equals(e.targetResourceId()))
                    .limit(limit)
                    .toList();
        }

        @Override
        public void forgetModerationCases(UUID accountId) {
            throw new UnsupportedOperationException("erasure only");
        }
    }

    private static final class FakeOutboxEventAppender implements OutboxEventAppender {
        private final List<UserSuspendedEvent> suspended = new ArrayList<>();
        private final List<UserRestoredEvent> restored = new ArrayList<>();
        private final List<UserSessionsRevokedEvent> sessionsRevoked = new ArrayList<>();

        @Override
        public void append(UserRegisteredEvent event) {
        }

        @Override
        public void append(UserSuspendedEvent event) {
            suspended.add(event);
        }

        @Override
        public void append(UserRestoredEvent event) {
            restored.add(event);
        }

        @Override
        public void append(com.parkio.auth.domain.event.UserErasureRequestedEvent event) {
        }

        @Override
        public void append(com.parkio.auth.domain.event.UserErasureRestoreReplayRequestedEvent event) {
        }

        @Override
        public void append(UserSessionsRevokedEvent event) {
            sessionsRevoked.add(event);
        }

        @Override
        public void append(com.parkio.auth.domain.event.UserRegistrationRestartedEvent event) {
        }

        @Override
        public int forgetRegistrationDetails(java.util.UUID userId, String tombstoneEmail) {
            return 0;
        }
    }

    private static final class FakeInboxEventRepository implements InboxEventRepository {
        private final java.util.Set<UUID> claimed = java.util.concurrent.ConcurrentHashMap.newKeySet();

        @Override
        public boolean tryClaim(UUID eventId, String eventType, Instant processedAt) {
            return claimed.add(eventId);
        }
    }

    private static final class NoopRegistrationInviteRepository implements RegistrationInviteRepository {
        @Override
        public void lockById(java.util.UUID inviteId) {
        }

        @Override
        public RegistrationInvite save(RegistrationInvite invite) {
            return invite;
        }

        @Override
        public java.util.Optional<HeldInvite> lockUsable(String tokenHash, Instant now) {
            return java.util.Optional.empty();
        }

        @Override
        public void reserve(UUID inviteId, UUID userId, Instant now) {
        }

        @Override
        public int releaseReservationsOf(UUID userId, UUID keptInviteId) {
            return 0;
        }

        @Override
        public boolean spendReservedFor(UUID inviteId, UUID userId, Instant now) {
            return false;
        }

        @Override
        public boolean isReservedUnspentFor(UUID inviteId, UUID userId) {
            return false;
        }
    }

    private static final class FakePasswordResetRepository implements PasswordResetRepository {
        @Override
        public com.parkio.auth.domain.PasswordResetToken save(com.parkio.auth.domain.PasswordResetToken token) {
            return token;
        }

        @Override
        public Optional<com.parkio.auth.domain.PasswordResetToken> findByTokenHash(String tokenHash) {
            return Optional.empty();
        }

        @Override
        public int consumeActiveForUser(UUID userId, Instant consumedAt) {
            return 0;
        }

        @Override
        public boolean hasActiveForUser(UUID userId, Instant now) {
            return false;
        }

        @Override
        public boolean recordUnchangedPasswordAnswer(String tokenHash, int maxAnswers, Instant now) {
            return false;
        }
    }

    private static final class FakePasswordHasher implements PasswordHasher {
        @Override
        public String hash(String rawPassword) {
            return "hash";
        }

        @Override
        public boolean matches(String rawPassword, String hash) {
            return true;
        }

        @Override
        public void compareWithoutAccount(String rawPassword) {
        }
    }

    private static final class FakeRefreshTokenHasher implements RefreshTokenHasher {
        @Override
        public String hash(String rawToken) {
            return "hash-" + rawToken;
        }
    }

    private static final class FakeEmailVerificationSender implements EmailVerificationSender {
        private final List<String> sentTo = new ArrayList<>();

        @Override
        public void sendVerificationLink(String email, String rawToken, EmailLocale locale) {
            sentTo.add(email);
        }
    }

    private static final class FakePasswordResetEmailSender implements PasswordResetEmailSender {
        @Override
        public void sendResetLink(String email, String rawToken, EmailLocale locale) {
        }
    }

    private static final class FakeSecureTokenGenerator implements SecureTokenGenerator {
        @Override
        public String generate() {
            return "raw-token";
        }
    }

    private static final class FakeLoginFailureTracker implements LoginFailureTracker {
        @Override
        public java.time.Duration admit(String normalizedEmail, String clientKey, Instant now) {
            return java.time.Duration.ZERO;
        }

        @Override
        public java.time.Duration retryAfter(String normalizedEmail, String clientKey, Instant now) {
            return java.time.Duration.ZERO;
        }

        @Override
        public LoginFailureOutcome recordFailure(String normalizedEmail, String clientKey, Instant now) {
            return new LoginFailureOutcome(0, 0, java.time.Duration.ZERO, null);
        }

        @Override
        public void clearAfterSuccess(String normalizedEmail, String clientKey) {
        }

        @Override
        public void clearAfterPasswordReset(String normalizedEmail, String resettingClientKey) {
        }

        @Override
        public void refreshKnownClient(String normalizedEmail, String clientKey) {
        }

        @Override
        public void forgetAccount(String normalizedEmail) {
        }
    }

    private static final class FakeVerificationResendLimiter implements VerificationResendLimiter {
        private Duration running = Duration.ZERO;

        @Override
        public boolean tryAcquire(String normalizedEmail) {
            return running.isZero();
        }

        @Override
        public Duration retryAfter(String normalizedEmail) {
            return running;
        }

        @Override
        public void release(String normalizedEmail) {
        }
    }

    private static final class FakePasswordResetLimiter implements PasswordResetLimiter {
        @Override
        public boolean tryAcquire(String normalizedEmail) {
            return true;
        }

        @Override
        public void release(String normalizedEmail) {
        }
    }
}
