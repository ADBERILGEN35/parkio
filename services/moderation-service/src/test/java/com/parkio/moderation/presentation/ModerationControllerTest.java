package com.parkio.moderation.presentation;

import static org.hamcrest.Matchers.hasKey;
import static org.hamcrest.Matchers.nullValue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.parkio.moderation.application.AccountErasureHandler;
import com.parkio.moderation.application.CaseAboutUser;
import com.parkio.moderation.application.ModerationApplicationService;
import com.parkio.moderation.application.ReportIntake;
import com.parkio.moderation.application.SharerCases;
import com.parkio.moderation.application.command.DecideSpotReviewCommand;
import com.parkio.moderation.application.command.ResolveCaseCommand;
import com.parkio.moderation.domain.Appeal;
import com.parkio.moderation.domain.AppealStatus;
import com.parkio.moderation.domain.ModerationAction;
import com.parkio.moderation.domain.ModerationCase;
import com.parkio.moderation.domain.ModerationReason;
import com.parkio.moderation.domain.ModerationSeverity;
import com.parkio.moderation.domain.ModerationStatus;
import com.parkio.moderation.domain.ModerationTargetType;
import com.parkio.moderation.domain.SharerCaseLink;
import com.parkio.moderation.domain.exception.ModerationErrorCode;
import com.parkio.moderation.domain.exception.ModerationException;
import com.parkio.moderation.domain.exception.ModerationRateLimitedException;
import org.springframework.http.MediaType;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.test.json.JsonCompareMode;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

/**
 * Verifies the header-based auth gate on the controller: identity is required and
 * moderator endpoints require a MODERATOR/ADMIN role. Uses standalone MockMvc with a
 * mocked application service — no Spring context, no DB.
 */
class ModerationControllerTest {

    private static final Clock CLOCK = Clock.fixed(Instant.parse("2026-06-08T12:00:00Z"), ZoneOffset.UTC);

    private ModerationApplicationService service;
    private ReportIntake reportIntake;
    private SharerCases sharerCases;
    private MockMvc mockMvc;

    @BeforeEach
    void setUp() {
        service = mock(ModerationApplicationService.class);
        reportIntake = mock(ReportIntake.class);
        sharerCases = mock(SharerCases.class);
        mockMvc = MockMvcBuilders.standaloneSetup(new ModerationController(service, reportIntake, sharerCases))
                .setControllerAdvice(new GlobalExceptionHandler(CLOCK))
                .build();
    }

    @Test
    void moderatorEndpointWithoutUserIdReturns401() throws Exception {
        mockMvc.perform(get("/api/v1/moderation/cases"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("MISSING_USER_ID"));
    }

    @Test
    void moderatorEndpointWithoutModeratorRoleReturns403() throws Exception {
        mockMvc.perform(get("/api/v1/moderation/cases")
                        .header("X-User-Id", UUID.randomUUID().toString())
                        .header("X-User-Roles", "USER"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("FORBIDDEN"));
    }

    @Test
    void moderatorEndpointWithModeratorRoleIsAllowed() throws Exception {
        when(service.listCases(null, null, null)).thenReturn(List.of());

        mockMvc.perform(get("/api/v1/moderation/cases")
                        .header("X-User-Id", UUID.randomUUID().toString())
                        .header("X-User-Roles", "MODERATOR"))
                .andExpect(status().isOk());
    }

    @Test
    void staffListsTakeOptionalPagingAndStayPlainArrays() throws Exception {
        when(service.listCases(ModerationStatus.RESOLVED, 1, 50)).thenReturn(List.of());
        when(service.listAppeals(null, 2, 10)).thenReturn(List.of());

        mockMvc.perform(get("/api/v1/moderation/cases").param("status", "RESOLVED").param("page", "1")
                        .param("size", "50")
                        .header("X-User-Id", UUID.randomUUID().toString())
                        .header("X-User-Roles", "MODERATOR"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$").isArray());
        mockMvc.perform(get("/api/v1/moderation/appeals").param("page", "2").param("size", "10")
                        .header("X-User-Id", UUID.randomUUID().toString())
                        .header("X-User-Roles", "MODERATOR"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$").isArray());
        verify(service).listCases(ModerationStatus.RESOLVED, 1, 50);
        verify(service).listAppeals(null, 2, 10);
    }

    /** Additive: the appeal list takes an optional status; an unknown one is a bad request. */
    @Test
    void staffPickTheAppealsWithOneStatus() throws Exception {
        when(service.listAppeals(AppealStatus.OPEN, 0, 50)).thenReturn(List.of());

        mockMvc.perform(get("/api/v1/moderation/appeals").param("status", "OPEN").param("page", "0")
                        .param("size", "50")
                        .header("X-User-Id", UUID.randomUUID().toString())
                        .header("X-User-Roles", "MODERATOR"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$").isArray());
        mockMvc.perform(get("/api/v1/moderation/appeals").param("status", "WITHDRAWN")
                        .header("X-User-Id", UUID.randomUUID().toString())
                        .header("X-User-Roles", "MODERATOR"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("MALFORMED_REQUEST"));
        // Only the first request reached the service.
        verify(service, org.mockito.Mockito.times(1)).listAppeals(any(), any(), any());
        verify(service).listAppeals(AppealStatus.OPEN, 0, 50);
    }

    // --- #667: the decisions about the caller are user-facing ---

    @Test
    void userListsTheCasesAboutThemWithoutAModeratorRole() throws Exception {
        UUID user = UUID.randomUUID();
        Instant resolvedAt = CLOCK.instant();
        ModerationCase resolved = new ModerationCase(UUID.randomUUID(), ModerationTargetType.USER, user, null,
                ModerationReason.SPAM_BEHAVIOR, ModerationSeverity.MEDIUM, ModerationStatus.RESOLVED,
                UUID.randomUUID(), 1, ModerationAction.DEDUCT_POINTS, "internal note", resolvedAt, resolvedAt,
                resolvedAt, 0L);
        when(service.getCasesAboutUser(user)).thenReturn(List.of(new CaseAboutUser(resolved, null, true,
                resolvedAt.plus(java.time.Duration.ofDays(30)))));

        mockMvc.perform(get("/api/v1/moderation/cases/me")
                        .header("X-User-Id", user.toString())
                        .header("X-User-Roles", "USER"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].id").value(resolved.id().toString()))
                .andExpect(jsonPath("$[0].reason").value("SPAM_BEHAVIOR"))
                .andExpect(jsonPath("$[0].resolutionAction").value("DEDUCT_POINTS"))
                .andExpect(jsonPath("$[0].resolvedAt").exists())
                .andExpect(jsonPath("$[0].appealable").value(true))
                .andExpect(jsonPath("$[0].appealStatus").value(nullValue()))
                .andExpect(jsonPath("$[0].targetType").value("USER"))
                .andExpect(jsonPath("$[0].spotId").value(nullValue()))
                .andExpect(jsonPath("$[0].appealDeadline").exists())
                // The moderator's identity and note stay internal.
                .andExpect(jsonPath("$[0].assignedModeratorId").doesNotExist())
                .andExpect(jsonPath("$[0].resolvedBy").doesNotExist())
                .andExpect(jsonPath("$[0].resolutionNote").doesNotExist());
        verify(service, never()).decidersOf(any());
    }

    @Test
    void appealAgainstADecisionInTheUsersFavourIsAConflict() throws Exception {
        when(service.createAppeal(any(), any(), any()))
                .thenThrow(new ModerationException(ModerationErrorCode.CASE_NOT_APPEALABLE));

        mockMvc.perform(post("/api/v1/moderation/appeals")
                        .header("X-User-Id", UUID.randomUUID().toString())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"caseId\":\"" + UUID.randomUUID() + "\"}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("CASE_NOT_APPEALABLE"));
    }

    @Test
    void casesAboutMeWithoutUserIdReturns401() throws Exception {
        mockMvc.perform(get("/api/v1/moderation/cases/me"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("MISSING_USER_ID"));
        verify(service, never()).getCasesAboutUser(any());
    }

    // --- RBAC: account-level actions are ADMIN-only ---

    @Test
    void moderatorCannotSuspendUserViaResolveCase() throws Exception {
        mockMvc.perform(post("/api/v1/moderation/cases/" + UUID.randomUUID() + "/resolve")
                        .header("X-User-Id", UUID.randomUUID().toString())
                        .header("X-User-Roles", "MODERATOR")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"action\":\"SUSPEND_USER\",\"note\":\"abuse\"}"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("FORBIDDEN"));
        verify(service, never()).resolveCase(any());
    }

    @Test
    void moderatorCanRejectSpotViaResolveCase() throws Exception {
        when(service.resolveCase(any(ResolveCaseCommand.class))).thenReturn(mock(ModerationCase.class));

        mockMvc.perform(post("/api/v1/moderation/cases/" + UUID.randomUUID() + "/resolve")
                        .header("X-User-Id", UUID.randomUUID().toString())
                        .header("X-User-Roles", "MODERATOR")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"action\":\"REJECT\",\"note\":\"confirmed\"}"))
                .andExpect(status().isOk());
    }

    @Test
    void adminCanSuspendUserViaResolveCase() throws Exception {
        when(service.resolveCase(any(ResolveCaseCommand.class))).thenReturn(mock(ModerationCase.class));

        mockMvc.perform(post("/api/v1/moderation/cases/" + UUID.randomUUID() + "/resolve")
                        .header("X-User-Id", UUID.randomUUID().toString())
                        .header("X-User-Roles", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"action\":\"SUSPEND_USER\",\"note\":\"abuse\"}"))
                .andExpect(status().isOk());
    }

    @Test
    void moderatorCannotResolveAppeal() throws Exception {
        mockMvc.perform(post("/api/v1/moderation/appeals/" + UUID.randomUUID() + "/resolve")
                        .header("X-User-Id", UUID.randomUUID().toString())
                        .header("X-User-Roles", "MODERATOR")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"accepted\":true,\"note\":\"ok\"}"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("FORBIDDEN"));
        verify(service, never()).resolveAppeal(any(), any(), anyBoolean(), any(), anyBoolean(), anyBoolean());
    }

    @Test
    void adminCanResolveAppeal() throws Exception {
        when(service.resolveAppeal(any(), any(), anyBoolean(), any(), anyBoolean(), anyBoolean()))
                .thenReturn(mock(Appeal.class));

        mockMvc.perform(post("/api/v1/moderation/appeals/" + UUID.randomUUID() + "/resolve")
                        .header("X-User-Id", UUID.randomUUID().toString())
                        .header("X-User-Roles", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"accepted\":true,\"note\":\"ok\"}"))
                .andExpect(status().isOk());
    }

    /** D-P7: the resolve answer shows a resolver whose account was erased as the sentinel, like every staff answer. */
    @Test
    void theResolveAnswerShowsAnErasedResolverAsTheSentinel() throws Exception {
        UUID admin = UUID.randomUUID();
        Appeal resolved = Appeal.create(UUID.randomUUID(), UUID.randomUUID(), "unfair", CLOCK.instant());
        resolved.resolve(false, admin, "stands", CLOCK.instant());
        when(service.resolveAppeal(any(), any(), anyBoolean(), any(), anyBoolean(), anyBoolean()))
                .thenReturn(resolved);
        when(service.erasedAmong(java.util.Set.of(admin))).thenReturn(java.util.Set.of(admin));

        mockMvc.perform(post("/api/v1/moderation/appeals/" + resolved.id() + "/resolve")
                        .header("X-User-Id", admin.toString())
                        .header("X-User-Roles", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"accepted\":false,\"note\":\"stands\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.resolverModeratorId")
                        .value(AccountErasureHandler.ERASED_USER_SENTINEL.toString()));
    }

    // --- #808: deciding a spot waiting in the review queue ---

    @Test
    void spotReviewDecisionRequiresAModeratorRole() throws Exception {
        mockMvc.perform(post("/api/v1/moderation/spot-reviews/" + UUID.randomUUID() + "/decision")
                        .header("X-User-Id", UUID.randomUUID().toString())
                        .header("X-User-Roles", "USER")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"decision\":\"APPROVE\"}"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("FORBIDDEN"));
        verify(service, never()).decideSpotReview(any());
    }

    @Test
    void moderatorDecidesASpotReviewAndGetsTheRecordedCase() throws Exception {
        UUID spot = UUID.randomUUID();
        UUID moderator = UUID.randomUUID();
        Instant now = CLOCK.instant();
        ModerationCase decided = new ModerationCase(ModerationCase.spotReviewCaseId(spot),
                ModerationTargetType.PARKING_SPOT, spot, null, ModerationReason.AI_UNCERTAIN,
                ModerationSeverity.LOW, ModerationStatus.RESOLVED, null, 0, ModerationAction.REJECT,
                "blurry", now, now, now, 1L);
        when(service.decideSpotReview(any())).thenReturn(decided);

        mockMvc.perform(post("/api/v1/moderation/spot-reviews/" + spot + "/decision")
                        .header("X-User-Id", moderator.toString())
                        .header("X-User-Roles", "MODERATOR")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"decision\":\"REJECT\",\"note\":\"blurry\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.targetId").value(spot.toString()))
                .andExpect(jsonPath("$.reason").value("AI_UNCERTAIN"))
                .andExpect(jsonPath("$.resolutionAction").value("REJECT"));
        verify(service).decideSpotReview(
                new DecideSpotReviewCommand(spot, moderator, ModerationAction.REJECT, "blurry"));
    }

    @Test
    void spotReviewDecisionIsOnlyApproveOrReject() throws Exception {
        mockMvc.perform(post("/api/v1/moderation/spot-reviews/" + UUID.randomUUID() + "/decision")
                        .header("X-User-Id", UUID.randomUUID().toString())
                        .header("X-User-Roles", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"decision\":\"SUSPEND_USER\"}"))
                .andExpect(status().isBadRequest());
        mockMvc.perform(post("/api/v1/moderation/spot-reviews/" + UUID.randomUUID() + "/decision")
                        .header("X-User-Id", UUID.randomUUID().toString())
                        .header("X-User-Roles", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"decision\":\"APPROVE\",\"note\":\"" + "x".repeat(1001) + "\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("VALIDATION_FAILED"));
        verify(service, never()).decideSpotReview(any());
    }

    @Test
    void decidingAnAlreadyDecidedSpotIsAConflict() throws Exception {
        when(service.decideSpotReview(any())).thenThrow(new ModerationException(
                ModerationErrorCode.INVALID_CASE_STATE, "This spot already has a moderation decision."));

        mockMvc.perform(post("/api/v1/moderation/spot-reviews/" + UUID.randomUUID() + "/decision")
                        .header("X-User-Id", UUID.randomUUID().toString())
                        .header("X-User-Roles", "MODERATOR")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"decision\":\"APPROVE\"}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("INVALID_CASE_STATE"));
    }

    // --- #814: a case closed because the spot's review ended in parking-service ---

    @Test
    void decidingAnExpiredCaseIsAConflictThatSaysWhy() throws Exception {
        String why = "Case expired: the spot's review ended in parking-service (STALE_BEFORE_PUBLICATION).";
        when(service.resolveCase(any(ResolveCaseCommand.class)))
                .thenThrow(new ModerationException(ModerationErrorCode.CASE_EXPIRED, why));
        when(service.decideSpotReview(any()))
                .thenThrow(new ModerationException(ModerationErrorCode.CASE_EXPIRED, why));

        mockMvc.perform(post("/api/v1/moderation/cases/" + UUID.randomUUID() + "/resolve")
                        .header("X-User-Id", UUID.randomUUID().toString())
                        .header("X-User-Roles", "MODERATOR")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"action\":\"REJECT\"}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("CASE_EXPIRED"))
                .andExpect(jsonPath("$.message").value(why));
        mockMvc.perform(post("/api/v1/moderation/spot-reviews/" + UUID.randomUUID() + "/decision")
                        .header("X-User-Id", UUID.randomUUID().toString())
                        .header("X-User-Roles", "MODERATOR")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"decision\":\"APPROVE\"}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("CASE_EXPIRED"));
    }

    @Test
    void anExpiredCaseShowsWhyItClosed() throws Exception {
        UUID spot = UUID.randomUUID();
        Instant now = CLOCK.instant();
        ModerationCase expired = new ModerationCase(UUID.randomUUID(), ModerationTargetType.PARKING_SPOT, spot,
                null, ModerationReason.ILLEGAL_OR_RISKY, ModerationSeverity.MEDIUM, ModerationStatus.EXPIRED,
                null, 1, null, null, now, now, now, "STALE_BEFORE_PUBLICATION", 2L);
        when(service.getCase(expired.id())).thenReturn(expired);

        mockMvc.perform(get("/api/v1/moderation/cases/" + expired.id())
                        .header("X-User-Id", UUID.randomUUID().toString())
                        .header("X-User-Roles", "MODERATOR"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("EXPIRED"))
                .andExpect(jsonPath("$.expiryReason").value("STALE_BEFORE_PUBLICATION"))
                .andExpect(jsonPath("$.resolutionAction").value(nullValue()));
    }

    @Test
    void decidingOnASpotTheModeratorSubmittedIsForbidden() throws Exception {
        // Owner decision for #808: a moderator may not decide on their own spot.
        when(service.decideSpotReview(any())).thenThrow(new ModerationException(
                ModerationErrorCode.OWN_SPOT_DECISION, "A moderator cannot decide on a spot they submitted."));
        when(service.resolveCase(any())).thenThrow(new ModerationException(
                ModerationErrorCode.OWN_SPOT_DECISION, "A moderator cannot decide on a spot they submitted."));

        mockMvc.perform(post("/api/v1/moderation/spot-reviews/" + UUID.randomUUID() + "/decision")
                        .header("X-User-Id", UUID.randomUUID().toString())
                        .header("X-User-Roles", "MODERATOR")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"decision\":\"APPROVE\"}"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("OWN_SPOT_DECISION"));
        mockMvc.perform(post("/api/v1/moderation/cases/" + UUID.randomUUID() + "/resolve")
                        .header("X-User-Id", UUID.randomUUID().toString())
                        .header("X-User-Roles", "MODERATOR")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"action\":\"APPROVE\"}"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("OWN_SPOT_DECISION"));
    }

    @Test
    void aSpotDecisionWhoseSubmitterCannotBeCheckedIsUnavailable() throws Exception {
        when(service.decideSpotReview(any())).thenThrow(new ModerationException(
                ModerationErrorCode.PARKING_UNAVAILABLE, "Could not check who submitted the spot."));

        mockMvc.perform(post("/api/v1/moderation/spot-reviews/" + UUID.randomUUID() + "/decision")
                        .header("X-User-Id", UUID.randomUUID().toString())
                        .header("X-User-Roles", "MODERATOR")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"decision\":\"REJECT\"}"))
                .andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.code").value("PARKING_UNAVAILABLE"));
    }

    // --- Text limits match the stored columns (1000 characters) ---

    @Test
    void textLongerThanItsColumnIsRefusedBeforeTheServiceIsCalled() throws Exception {
        String tooLong = "x".repeat(1001);
        UUID user = UUID.randomUUID();
        mockMvc.perform(post("/api/v1/moderation/cases/" + UUID.randomUUID() + "/resolve")
                        .header("X-User-Id", user.toString())
                        .header("X-User-Roles", "MODERATOR")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"action\":\"REJECT\",\"note\":\"" + tooLong + "\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("VALIDATION_FAILED"));
        mockMvc.perform(post("/api/v1/moderation/appeals/" + UUID.randomUUID() + "/resolve")
                        .header("X-User-Id", user.toString())
                        .header("X-User-Roles", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"accepted\":true,\"note\":\"" + tooLong + "\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("VALIDATION_FAILED"));
        mockMvc.perform(post("/api/v1/moderation/appeals")
                        .header("X-User-Id", user.toString())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"caseId\":\"" + UUID.randomUUID() + "\",\"note\":\"" + tooLong + "\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("VALIDATION_FAILED"));
        mockMvc.perform(post("/api/v1/moderation/reports")
                        .header("X-User-Id", user.toString())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"targetType\":\"PARKING_SPOT\",\"targetId\":\"" + UUID.randomUUID()
                                + "\",\"reason\":\"OLD_PHOTO\",\"description\":\"" + tooLong + "\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("VALIDATION_FAILED"));
        verify(service, never()).resolveCase(any());
        verify(service, never()).resolveAppeal(any(), any(), anyBoolean(), any(), anyBoolean(), anyBoolean());
        verify(service, never()).createAppeal(any(), any(), any());
        verify(reportIntake, never()).file(any());
    }

    @Test
    void aNoteAtTheColumnLimitIsAccepted() throws Exception {
        Instant now = CLOCK.instant();
        ModerationCase resolved = new ModerationCase(UUID.randomUUID(), ModerationTargetType.PARKING_SPOT,
                UUID.randomUUID(), null, ModerationReason.ILLEGAL_OR_RISKY, ModerationSeverity.CRITICAL,
                ModerationStatus.RESOLVED, null, 1, ModerationAction.REJECT, "x".repeat(1000), now, now, now, 1L);
        when(service.resolveCase(any())).thenReturn(resolved);

        mockMvc.perform(post("/api/v1/moderation/cases/" + resolved.id() + "/resolve")
                        .header("X-User-Id", UUID.randomUUID().toString())
                        .header("X-User-Roles", "MODERATOR")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"action\":\"REJECT\",\"note\":\"" + "x".repeat(1000) + "\"}"))
                .andExpect(status().isOk());
    }

    // --- A malformed request is the client's error, not a server error ---

    @Test
    void anUnknownStatusOrAMalformedIdIsABadRequest() throws Exception {
        mockMvc.perform(get("/api/v1/moderation/cases").param("status", "FOO")
                        .header("X-User-Id", UUID.randomUUID().toString())
                        .header("X-User-Roles", "MODERATOR"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("MALFORMED_REQUEST"));
        mockMvc.perform(get("/api/v1/moderation/cases/not-a-uuid")
                        .header("X-User-Id", UUID.randomUUID().toString())
                        .header("X-User-Roles", "MODERATOR"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("MALFORMED_REQUEST"));
    }

    @Test
    void anUnreadableBodyOrAnUnknownPathIsAClientError() throws Exception {
        mockMvc.perform(post("/api/v1/moderation/reports")
                        .header("X-User-Id", UUID.randomUUID().toString())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{not json"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("MALFORMED_REQUEST"));
        mockMvc.perform(get("/api/v1/moderation/no-such-path")
                        .header("X-User-Id", UUID.randomUUID().toString())
                        .header("X-User-Roles", "MODERATOR"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("NOT_FOUND"));
    }

    /** The report limit answers like every other throttle: 429 RATE_LIMITED with Retry-After in whole seconds. */
    @Test
    void aReporterOverTheLimitGets429WithRetryAfter() throws Exception {
        when(reportIntake.file(any())).thenThrow(new ModerationRateLimitedException(
                "You filed the most reports allowed in 24 hours.", java.time.Duration.ofMillis(90_500)));

        mockMvc.perform(post("/api/v1/moderation/reports")
                        .header("X-User-Id", UUID.randomUUID().toString())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"targetType\":\"USER\",\"targetId\":\"" + UUID.randomUUID()
                                + "\",\"reason\":\"ABUSE_REPORT\"}"))
                .andExpect(status().isTooManyRequests())
                .andExpect(header().string("Retry-After", "91"))
                .andExpect(jsonPath("$.code").value("RATE_LIMITED"));
    }

    @Test
    void aReportOnASpotThatEndedTooLongAgoIsAConflictWithItsOwnCode() throws Exception {
        when(reportIntake.file(any())).thenThrow(new ModerationException(
                ModerationErrorCode.SPOT_REPORT_WINDOW_CLOSED, "The spot ended too long ago to be reported."));

        mockMvc.perform(post("/api/v1/moderation/reports")
                        .header("X-User-Id", UUID.randomUUID().toString())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"targetType\":\"PARKING_SPOT\",\"targetId\":\"" + UUID.randomUUID()
                                + "\",\"reason\":\"FAKE_PHOTO\"}"))
                .andExpect(status().isConflict())
                .andExpect(header().doesNotExist("Retry-After"))
                .andExpect(jsonPath("$.code").value("SPOT_REPORT_WINDOW_CLOSED"));
    }

    @Test
    void aDecisionAboutOnesOwnAccountIsForbiddenWithItsOwnCode() throws Exception {
        when(service.assignCase(any(), any(), anyBoolean(), anyBoolean())).thenThrow(new ModerationException(
                ModerationErrorCode.OWN_CASE_DECISION, "A moderator cannot handle a case about their own account."));

        mockMvc.perform(post("/api/v1/moderation/cases/" + UUID.randomUUID() + "/assign")
                        .header("X-User-Id", UUID.randomUUID().toString())
                        .header("X-User-Roles", "MODERATOR"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("OWN_CASE_DECISION"));
    }

    @Test
    void onlyTheSuperAdminRoleIsPassedOnAsSuperAdmin() throws Exception {
        UUID caseId = UUID.randomUUID();
        UUID superAdmin = UUID.randomUUID();
        UUID admin = UUID.randomUUID();
        Instant now = CLOCK.instant();
        ModerationCase assigned = new ModerationCase(caseId, ModerationTargetType.USER, superAdmin, null,
                ModerationReason.ABUSE_REPORT, ModerationSeverity.HIGH, ModerationStatus.IN_REVIEW, superAdmin, 1,
                null, null, now, now, null, 1L);
        when(service.assignCase(any(), any(), anyBoolean(), anyBoolean())).thenReturn(assigned);

        mockMvc.perform(post("/api/v1/moderation/cases/" + caseId + "/assign")
                        .header("X-User-Id", superAdmin.toString())
                        .header("X-User-Roles", "SUPER_ADMIN"))
                .andExpect(status().isOk());
        mockMvc.perform(post("/api/v1/moderation/cases/" + caseId + "/assign")
                        .header("X-User-Id", admin.toString())
                        .header("X-User-Roles", "ADMIN,MODERATOR"))
                .andExpect(status().isOk());

        verify(service).assignCase(caseId, superAdmin, true, false);
        verify(service).assignCase(caseId, admin, false, false);
    }

    @Test
    void aSuperAdminReachesTheDecisionAndTheAppealAboutTheirOwnAccountAndAnAdminDoesNot() throws Exception {
        UUID caseId = UUID.randomUUID();
        UUID appealId = UUID.randomUUID();
        Instant now = CLOCK.instant();
        ModerationCase decided = new ModerationCase(caseId, ModerationTargetType.USER, UUID.randomUUID(), null,
                ModerationReason.ABUSE_REPORT, ModerationSeverity.HIGH, ModerationStatus.REJECTED, null, 1,
                ModerationAction.APPROVE, null, now, now, now, 1L);
        Appeal appeal = Appeal.create(UUID.randomUUID(), caseId, "reconsider", now);
        appeal.resolve(false, UUID.randomUUID(), null, now);
        ModerationException ownCase = new ModerationException(ModerationErrorCode.OWN_CASE_DECISION,
                "A moderator cannot handle a case about their own account.");
        // The service refuses a caller about their own account unless the controller says SUPER_ADMIN.
        when(service.resolveCase(org.mockito.ArgumentMatchers.argThat(c -> c != null && c.callerIsSuperAdmin())))
                .thenReturn(decided);
        when(service.resolveCase(org.mockito.ArgumentMatchers.argThat(c -> c != null && !c.callerIsSuperAdmin())))
                .thenThrow(ownCase);
        when(service.resolveAppeal(any(), any(), anyBoolean(), any(), anyBoolean(),
                org.mockito.ArgumentMatchers.eq(true))).thenReturn(appeal);
        when(service.resolveAppeal(any(), any(), anyBoolean(), any(), anyBoolean(),
                org.mockito.ArgumentMatchers.eq(false))).thenThrow(ownCase);

        for (String roles : List.of("SUPER_ADMIN", " super_Admin , moderator ")) {
            mockMvc.perform(post("/api/v1/moderation/cases/" + caseId + "/resolve")
                            .header("X-User-Id", UUID.randomUUID().toString())
                            .header("X-User-Roles", roles)
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"action\":\"APPROVE\"}"))
                    .andExpect(status().isOk());
            mockMvc.perform(post("/api/v1/moderation/appeals/" + appealId + "/resolve")
                            .header("X-User-Id", UUID.randomUUID().toString())
                            .header("X-User-Roles", roles)
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"accepted\":false}"))
                    .andExpect(status().isOk());
        }
        for (String roles : List.of("ADMIN", " Admin , moderator ")) {
            mockMvc.perform(post("/api/v1/moderation/cases/" + caseId + "/resolve")
                            .header("X-User-Id", UUID.randomUUID().toString())
                            .header("X-User-Roles", roles)
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"action\":\"APPROVE\"}"))
                    .andExpect(status().isForbidden())
                    .andExpect(jsonPath("$.code").value("OWN_CASE_DECISION"));
            mockMvc.perform(post("/api/v1/moderation/appeals/" + appealId + "/resolve")
                            .header("X-User-Id", UUID.randomUUID().toString())
                            .header("X-User-Roles", roles)
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"accepted\":false}"))
                    .andExpect(status().isForbidden())
                    .andExpect(jsonPath("$.code").value("OWN_CASE_DECISION"));
        }
        verify(service, org.mockito.Mockito.times(2)).resolveCase(
                org.mockito.ArgumentMatchers.argThat(c -> c != null && c.callerIsSuperAdmin()));
        verify(service, org.mockito.Mockito.times(2)).resolveAppeal(any(), any(), anyBoolean(), any(), anyBoolean(),
                org.mockito.ArgumentMatchers.eq(true));
    }

    @Test
    void aPageTooFarToReachIsABadRequest() throws Exception {
        for (String path : List.of("/api/v1/moderation/cases", "/api/v1/moderation/appeals")) {
            mockMvc.perform(get(path).param("page", "10001")
                            .header("X-User-Id", UUID.randomUUID().toString())
                            .header("X-User-Roles", "MODERATOR"))
                    .andExpect(status().isBadRequest())
                    .andExpect(jsonPath("$.code").value("MALFORMED_REQUEST"));
        }
        verify(service, never()).listCases(any(), any(), any());
        verify(service, never()).listAppeals(any(), any(), any());
    }

    @Test
    void aReviewDecisionOnAnUnknownSpotIsNotFound() throws Exception {
        when(service.decideSpotReview(any())).thenThrow(new ModerationException(
                ModerationErrorCode.SPOT_NOT_FOUND, "parking-service does not know this spot."));

        mockMvc.perform(post("/api/v1/moderation/spot-reviews/" + UUID.randomUUID() + "/decision")
                        .header("X-User-Id", UUID.randomUUID().toString())
                        .header("X-User-Roles", "MODERATOR")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"decision\":\"APPROVE\"}"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("SPOT_NOT_FOUND"));
    }

    @Test
    void anUnsupportedMethodIsMethodNotAllowed() throws Exception {
        mockMvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                        .delete("/api/v1/moderation/cases")
                        .header("X-User-Id", UUID.randomUUID().toString())
                        .header("X-User-Roles", "MODERATOR"))
                .andExpect(status().isMethodNotAllowed())
                .andExpect(jsonPath("$.code").value("METHOD_NOT_ALLOWED"));
    }

    @Test
    void aBodyThatIsNotJsonIsUnsupportedMediaTypeInTheServiceFormat() throws Exception {
        mockMvc.perform(post("/api/v1/moderation/reports")
                        .header("X-User-Id", UUID.randomUUID().toString())
                        .contentType(MediaType.TEXT_PLAIN)
                        .content("targetType=USER"))
                .andExpect(status().isUnsupportedMediaType())
                .andExpect(jsonPath("$.code").value("MALFORMED_REQUEST"));
        verify(reportIntake, never()).file(any());
    }

    // --- a reporter sees whether the case their report fed is still open, and nothing more ---

    /** A report that fed no case says so with a null {@code caseState}; the field is always there. */
    @Test
    void aReportThatFedNoCaseHasANullCaseState() throws Exception {
        UUID reporter = UUID.randomUUID();
        com.parkio.moderation.domain.UserReport report = new com.parkio.moderation.domain.UserReport(
                UUID.randomUUID(), reporter, ModerationTargetType.USER, UUID.randomUUID(),
                ModerationReason.SPAM_BEHAVIOR, "not serious enough for a case", null, CLOCK.instant());
        when(service.getMyReports(reporter)).thenReturn(List.of(report));

        mockMvc.perform(get("/api/v1/moderation/reports/me").header("X-User-Id", reporter.toString()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].caseId").value(nullValue()))
                .andExpect(jsonPath("$[0]").value(hasKey("caseState")))
                .andExpect(jsonPath("$[0].caseState").value(nullValue()));
    }

    @Test
    void aReportOnAnOpenCaseSaysOpen() throws Exception {
        expectCaseStateOfMyReport(ModerationStatus.OPEN, "OPEN");
    }

    @Test
    void aReportOnACaseInReviewSaysOpen() throws Exception {
        expectCaseStateOfMyReport(ModerationStatus.IN_REVIEW, "OPEN");
    }

    @Test
    void aReportOnAResolvedCaseSaysClosed() throws Exception {
        expectCaseStateOfMyReport(ModerationStatus.RESOLVED, "CLOSED");
    }

    @Test
    void aReportOnADismissedCaseSaysClosed() throws Exception {
        expectCaseStateOfMyReport(ModerationStatus.REJECTED, "CLOSED");
    }

    @Test
    void aReportOnAnExpiredCaseSaysClosed() throws Exception {
        expectCaseStateOfMyReport(ModerationStatus.EXPIRED, "CLOSED");
    }

    /**
     * The reporter's exact view of a report on an open case and one on a closed case: the state and nothing
     * about the outcome, with the states of the whole list asked for once.
     */
    @Test
    void theReporterSeesOpenOrClosedAndNothingAboutTheOutcome() throws Exception {
        UUID reporter = UUID.fromString("00000000-0000-4000-8000-0000000000b1");
        UUID openCase = UUID.fromString("00000000-0000-4000-8000-0000000000d1");
        UUID closedCase = UUID.fromString("00000000-0000-4000-8000-0000000000d2");
        com.parkio.moderation.domain.UserReport onOpen = new com.parkio.moderation.domain.UserReport(
                UUID.fromString("00000000-0000-4000-8000-0000000000a1"), reporter, ModerationTargetType.PARKING_SPOT,
                UUID.fromString("00000000-0000-4000-8000-0000000000c1"), ModerationReason.FAKE_PHOTO,
                "not this street", openCase, CLOCK.instant());
        com.parkio.moderation.domain.UserReport onClosed = new com.parkio.moderation.domain.UserReport(
                UUID.fromString("00000000-0000-4000-8000-0000000000a2"), reporter, ModerationTargetType.USER,
                UUID.fromString("00000000-0000-4000-8000-0000000000c2"), ModerationReason.ABUSE_REPORT,
                "abusive messages", closedCase, CLOCK.instant().minusSeconds(3600));
        when(service.getMyReports(reporter)).thenReturn(List.of(onOpen, onClosed));
        when(service.caseStatusesOf(List.of(onOpen, onClosed))).thenReturn(java.util.Map.of(
                openCase, ModerationStatus.IN_REVIEW, closedCase, ModerationStatus.RESOLVED));

        mockMvc.perform(get("/api/v1/moderation/reports/me").header("X-User-Id", reporter.toString()))
                .andExpect(status().isOk())
                .andExpect(content().json("""
                        [{"id":"00000000-0000-4000-8000-0000000000a1",
                          "reporterUserId":"00000000-0000-4000-8000-0000000000b1",
                          "targetType":"PARKING_SPOT","targetId":"00000000-0000-4000-8000-0000000000c1",
                          "reason":"FAKE_PHOTO","description":"not this street",
                          "caseId":"00000000-0000-4000-8000-0000000000d1",
                          "createdAt":"2026-06-08T12:00:00Z","caseState":"OPEN"},
                         {"id":"00000000-0000-4000-8000-0000000000a2",
                          "reporterUserId":"00000000-0000-4000-8000-0000000000b1",
                          "targetType":"USER","targetId":"00000000-0000-4000-8000-0000000000c2",
                          "reason":"ABUSE_REPORT","description":"abusive messages",
                          "caseId":"00000000-0000-4000-8000-0000000000d2",
                          "createdAt":"2026-06-08T11:00:00Z","caseState":"CLOSED"}]
                        """, JsonCompareMode.STRICT));
        verify(service, org.mockito.Mockito.times(1)).caseStatusesOf(any());
    }

    /** The answer to a new report and both staff report lists carry the same field, asked for once per answer. */
    @Test
    void aNewReportAndTheStaffReportListsCarryTheCaseState() throws Exception {
        UUID openCase = UUID.randomUUID();
        UUID closedCase = UUID.randomUUID();
        com.parkio.moderation.domain.UserReport filed = new com.parkio.moderation.domain.UserReport(
                UUID.randomUUID(), UUID.randomUUID(), ModerationTargetType.USER, UUID.randomUUID(),
                ModerationReason.ABUSE_REPORT, "abusive messages", openCase, CLOCK.instant());
        com.parkio.moderation.domain.UserReport decided = new com.parkio.moderation.domain.UserReport(
                UUID.randomUUID(), UUID.randomUUID(), ModerationTargetType.PARKING_SPOT, UUID.randomUUID(),
                ModerationReason.FAKE_PHOTO, "not this street", closedCase, CLOCK.instant());
        com.parkio.moderation.domain.UserReport withoutCase = new com.parkio.moderation.domain.UserReport(
                UUID.randomUUID(), UUID.randomUUID(), ModerationTargetType.USER, UUID.randomUUID(),
                ModerationReason.SPAM_BEHAVIOR, "not serious enough for a case", null, CLOCK.instant());
        when(reportIntake.file(any())).thenReturn(filed);
        when(service.caseStatusesOf(any())).thenReturn(java.util.Map.of(
                openCase, ModerationStatus.OPEN, closedCase, ModerationStatus.REJECTED));
        when(service.listReports(anyBoolean(), any(), anyBoolean(), any(), any())).thenReturn(List.of(
                new com.parkio.moderation.application.StaffListedReport(decided, false),
                new com.parkio.moderation.application.StaffListedReport(withoutCase, false)));
        when(service.listCaseReports(any(), any(), anyBoolean(), any(), any())).thenReturn(List.of(decided));

        mockMvc.perform(post("/api/v1/moderation/reports")
                        .header("X-User-Id", filed.reporterUserId().toString())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"targetType\":\"USER\",\"targetId\":\"" + filed.targetId()
                                + "\",\"reason\":\"ABUSE_REPORT\",\"description\":\"abusive messages\"}"))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.caseState").value("OPEN"));
        mockMvc.perform(get("/api/v1/moderation/reports")
                        .header("X-User-Id", UUID.randomUUID().toString())
                        .header("X-User-Roles", "MODERATOR"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].caseState").value("CLOSED"))
                .andExpect(jsonPath("$[1].caseState").value(nullValue()));
        mockMvc.perform(get("/api/v1/moderation/cases/" + closedCase + "/reports")
                        .header("X-User-Id", UUID.randomUUID().toString())
                        .header("X-User-Roles", "MODERATOR"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].caseState").value("CLOSED"));
        verify(service, org.mockito.Mockito.times(3)).caseStatusesOf(any());
    }

    private void expectCaseStateOfMyReport(ModerationStatus caseStatus, String caseState) throws Exception {
        UUID reporter = UUID.randomUUID();
        UUID caseId = UUID.randomUUID();
        com.parkio.moderation.domain.UserReport report = new com.parkio.moderation.domain.UserReport(
                UUID.randomUUID(), reporter, ModerationTargetType.USER, UUID.randomUUID(),
                ModerationReason.ABUSE_REPORT, "abusive messages", caseId, CLOCK.instant());
        when(service.getMyReports(reporter)).thenReturn(List.of(report));
        when(service.caseStatusesOf(List.of(report))).thenReturn(java.util.Map.of(caseId, caseStatus));

        mockMvc.perform(get("/api/v1/moderation/reports/me").header("X-User-Id", reporter.toString()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].caseId").value(caseId.toString()))
                .andExpect(jsonPath("$[0].caseState").value(caseState));
    }

    // --- staff read the reports; a user never does ---

    @Test
    void staffReadTheReportsBehindACaseWithTheirReporters() throws Exception {
        UUID caseId = UUID.randomUUID();
        UUID reporter = UUID.randomUUID();
        com.parkio.moderation.domain.UserReport report = new com.parkio.moderation.domain.UserReport(
                UUID.randomUUID(), reporter, ModerationTargetType.PARKING_SPOT, UUID.randomUUID(),
                ModerationReason.FAKE_PHOTO, "not this street", caseId, CLOCK.instant());
        when(service.listCaseReports(any(), any(), anyBoolean(), any(), any())).thenReturn(List.of(report));

        mockMvc.perform(get("/api/v1/moderation/cases/" + caseId + "/reports").param("page", "1")
                        .param("size", "20")
                        .header("X-User-Id", UUID.randomUUID().toString())
                        .header("X-User-Roles", "MODERATOR"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].reporterUserId").value(reporter.toString()))
                .andExpect(jsonPath("$[0].reason").value("FAKE_PHOTO"))
                .andExpect(jsonPath("$[0].description").value("not this street"))
                .andExpect(jsonPath("$[0].caseId").value(caseId.toString()))
                .andExpect(jsonPath("$[0].createdAt").exists());
        verify(service).listCaseReports(org.mockito.ArgumentMatchers.eq(caseId), any(),
                org.mockito.ArgumentMatchers.eq(false), org.mockito.ArgumentMatchers.eq(1),
                org.mockito.ArgumentMatchers.eq(20));
    }

    @Test
    void theStaffViewHidesTheTextOfAReportByOrAboutAnErasedAccount() throws Exception {
        UUID erased = com.parkio.moderation.application.AccountErasureHandler.ERASED_USER_SENTINEL;
        com.parkio.moderation.domain.UserReport byErased = new com.parkio.moderation.domain.UserReport(
                UUID.randomUUID(), erased, ModerationTargetType.PARKING_SPOT, UUID.randomUUID(),
                ModerationReason.FAKE_PHOTO, "written by an erased account", null, CLOCK.instant());
        com.parkio.moderation.domain.UserReport aboutErased = new com.parkio.moderation.domain.UserReport(
                UUID.randomUUID(), UUID.randomUUID(), ModerationTargetType.USER, erased,
                ModerationReason.SPAM_BEHAVIOR, "about an erased account", null, CLOCK.instant());
        com.parkio.moderation.domain.UserReport kept = new com.parkio.moderation.domain.UserReport(
                UUID.randomUUID(), UUID.randomUUID(), ModerationTargetType.USER, UUID.randomUUID(),
                ModerationReason.SPAM_BEHAVIOR, "still shown", null, CLOCK.instant());
        when(service.listReports(anyBoolean(), any(), anyBoolean(), any(), any())).thenReturn(List.of(
                new com.parkio.moderation.application.StaffListedReport(byErased, false),
                new com.parkio.moderation.application.StaffListedReport(aboutErased, false),
                new com.parkio.moderation.application.StaffListedReport(kept, false)));
        when(service.listCaseReports(any(), any(), anyBoolean(), any(), any())).thenReturn(List.of(byErased));

        mockMvc.perform(get("/api/v1/moderation/reports")
                        .header("X-User-Id", UUID.randomUUID().toString())
                        .header("X-User-Roles", "MODERATOR"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].description").value(nullValue()))
                .andExpect(jsonPath("$[0].reason").value("FAKE_PHOTO"))
                .andExpect(jsonPath("$[1].description").value(nullValue()))
                .andExpect(jsonPath("$[2].description").value("still shown"));
        mockMvc.perform(get("/api/v1/moderation/cases/" + UUID.randomUUID() + "/reports")
                        .header("X-User-Id", UUID.randomUUID().toString())
                        .header("X-User-Roles", "MODERATOR"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].description").value(nullValue()));
    }

    @Test
    void aListedReportWhoseSpotOwnerIsUnknownShowsNeitherReporterNorText() throws Exception {
        com.parkio.moderation.domain.UserReport report = new com.parkio.moderation.domain.UserReport(
                UUID.randomUUID(), UUID.randomUUID(), ModerationTargetType.PARKING_SPOT, UUID.randomUUID(),
                ModerationReason.FAKE_PHOTO, "who wrote this", null, CLOCK.instant());
        when(service.listReports(anyBoolean(), any(), anyBoolean(), any(), any())).thenReturn(List.of(
                new com.parkio.moderation.application.StaffListedReport(report, true)));

        mockMvc.perform(get("/api/v1/moderation/reports")
                        .header("X-User-Id", UUID.randomUUID().toString())
                        .header("X-User-Roles", "MODERATOR"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].reporterUserId").value(nullValue()))
                .andExpect(jsonPath("$[0].description").value(nullValue()))
                .andExpect(jsonPath("$[0].reason").value("FAKE_PHOTO"))
                .andExpect(jsonPath("$[0].targetId").value(report.targetId().toString()));
    }

    @Test
    void readingTheReportsOfACaseAboutOneselfIsRefusedWithTheDecisionCodes() throws Exception {
        UUID viewer = UUID.randomUUID();
        UUID ownAccountCase = UUID.randomUUID();
        UUID ownSpotCase = UUID.randomUUID();
        when(service.listCaseReports(org.mockito.ArgumentMatchers.eq(ownAccountCase), any(), anyBoolean(), any(),
                any())).thenThrow(new ModerationException(ModerationErrorCode.OWN_CASE_DECISION, "own account"));
        when(service.listCaseReports(org.mockito.ArgumentMatchers.eq(ownSpotCase), any(), anyBoolean(), any(),
                any())).thenThrow(new ModerationException(ModerationErrorCode.OWN_SPOT_DECISION, "own spot"));

        mockMvc.perform(get("/api/v1/moderation/cases/" + ownAccountCase + "/reports")
                        .header("X-User-Id", viewer.toString())
                        .header("X-User-Roles", "MODERATOR"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("OWN_CASE_DECISION"));
        mockMvc.perform(get("/api/v1/moderation/cases/" + ownSpotCase + "/reports")
                        .header("X-User-Id", viewer.toString())
                        .header("X-User-Roles", "admin, super_admin"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("OWN_SPOT_DECISION"));
        verify(service).listCaseReports(ownAccountCase, viewer, false, null, null);
        verify(service).listCaseReports(ownSpotCase, viewer, true, null, null);
    }

    @Test
    void staffListTheReportsThatOpenedNoCase() throws Exception {
        UUID viewer = UUID.randomUUID();
        when(service.listReports(true, viewer, true, null, null)).thenReturn(List.of());

        mockMvc.perform(get("/api/v1/moderation/reports").param("withoutCase", "true")
                        .header("X-User-Id", viewer.toString())
                        .header("X-User-Roles", "SUPER_ADMIN"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$").isArray());
        verify(service).listReports(true, viewer, true, null, null);
    }

    @Test
    void aUserReadsNeitherTheReportsOfACaseNorTheStaffReportList() throws Exception {
        mockMvc.perform(get("/api/v1/moderation/cases/" + UUID.randomUUID() + "/reports")
                        .header("X-User-Id", UUID.randomUUID().toString())
                        .header("X-User-Roles", "USER"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("FORBIDDEN"));
        mockMvc.perform(get("/api/v1/moderation/reports")
                        .header("X-User-Id", UUID.randomUUID().toString())
                        .header("X-User-Roles", "USER"))
                .andExpect(status().isForbidden());
        mockMvc.perform(get("/api/v1/moderation/reports").param("page", "-1")
                        .header("X-User-Id", UUID.randomUUID().toString())
                        .header("X-User-Roles", "MODERATOR"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("MALFORMED_REQUEST"));
        verify(service, never()).listCaseReports(any(), any(), anyBoolean(), any(), any());
        verify(service, never()).listReports(anyBoolean(), any(), anyBoolean(), any(), any());
    }

    // --- owner decisions 2026-12-10 ---

    @Test
    void aTakeOverIsPassedOnAndACaseHeldByAnotherModeratorIsAConflict() throws Exception {
        UUID caseId = UUID.randomUUID();
        UUID moderator = UUID.randomUUID();
        when(service.assignCase(caseId, moderator, false, false)).thenThrow(new ModerationException(
                ModerationErrorCode.CASE_ASSIGNED, "assigned to another moderator"));
        Instant now = CLOCK.instant();
        when(service.assignCase(caseId, moderator, false, true)).thenReturn(new ModerationCase(caseId,
                ModerationTargetType.PARKING_SPOT, UUID.randomUUID(), null, ModerationReason.ABUSE_REPORT,
                ModerationSeverity.HIGH, ModerationStatus.IN_REVIEW, moderator, 1, null, null, now, now, null, 1L));

        mockMvc.perform(post("/api/v1/moderation/cases/" + caseId + "/assign")
                        .header("X-User-Id", moderator.toString())
                        .header("X-User-Roles", "MODERATOR"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("CASE_ASSIGNED"));
        mockMvc.perform(post("/api/v1/moderation/cases/" + caseId + "/assign").param("takeOver", "true")
                        .header("X-User-Id", moderator.toString())
                        .header("X-User-Roles", "MODERATOR"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.assignedModeratorId").value(moderator.toString()));
    }

    @Test
    void anAssignThatLosesOnTheCaseVersionIsAnsweredAsAnAssignedCase() throws Exception {
        UUID caseId = UUID.randomUUID();
        when(service.assignCase(any(), any(), anyBoolean(), anyBoolean())).thenThrow(
                new org.springframework.orm.ObjectOptimisticLockingFailureException("ModerationCaseEntity", caseId));

        mockMvc.perform(post("/api/v1/moderation/cases/" + caseId + "/assign")
                        .header("X-User-Id", UUID.randomUUID().toString())
                        .header("X-User-Roles", "MODERATOR"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("CASE_ASSIGNED"));
    }

    @Test
    void staffSeeOnTheCaseThatItsSpotEnded() throws Exception {
        UUID spot = UUID.randomUUID();
        Instant now = CLOCK.instant();
        ModerationCase open = new ModerationCase(UUID.randomUUID(), ModerationTargetType.PARKING_SPOT, spot, null,
                ModerationReason.ILLEGAL_OR_RISKY, ModerationSeverity.CRITICAL, ModerationStatus.OPEN, null, 1, null,
                null, now, now, null, 0L);
        when(service.getCase(open.id())).thenReturn(open);
        when(service.spotEndingsOf(List.of(open))).thenReturn(java.util.Map.of(spot,
                new com.parkio.moderation.application.port.SpotEndingRepository.SpotEnding(spot, "EXPIRED", now)));

        mockMvc.perform(get("/api/v1/moderation/cases/" + open.id())
                        .header("X-User-Id", UUID.randomUUID().toString())
                        .header("X-User-Roles", "MODERATOR"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("OPEN"))
                .andExpect(jsonPath("$.spotEndReason").value("EXPIRED"))
                .andExpect(jsonPath("$.spotEndedAt").exists());
    }

    /** Additive fields: who decided the case, and whether its approval came too late to publish the spot. */
    @Test
    void staffSeeWhoDecidedACaseAndWhetherItsApprovalCameTooLate() throws Exception {
        Instant now = CLOCK.instant();
        UUID moderator = UUID.randomUUID();
        ModerationCase late = new ModerationCase(UUID.randomUUID(), ModerationTargetType.PARKING_SPOT,
                UUID.randomUUID(), null, ModerationReason.AI_UNCERTAIN, ModerationSeverity.LOW,
                ModerationStatus.REJECTED, null, 0, ModerationAction.APPROVE, null, now, now, now, 0L);
        ModerationCase open = new ModerationCase(UUID.randomUUID(), ModerationTargetType.USER, UUID.randomUUID(),
                null, ModerationReason.ABUSE_REPORT, ModerationSeverity.HIGH, ModerationStatus.OPEN, null, 1, null,
                null, now, now, null, 0L);
        when(service.listCases(null, null, null)).thenReturn(List.of(late, open));
        when(service.decidersOf(List.of(late, open))).thenReturn(java.util.Map.of(late.id(), moderator));
        when(service.lateApprovalsOf(List.of(late, open))).thenReturn(java.util.Set.of(late.id()));

        mockMvc.perform(get("/api/v1/moderation/cases")
                        .header("X-User-Id", UUID.randomUUID().toString())
                        .header("X-User-Roles", "MODERATOR"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].resolvedBy").value(moderator.toString()))
                .andExpect(jsonPath("$[0].approvalTooLate").value(true))
                .andExpect(jsonPath("$[0].resolutionAction").value("APPROVE"))
                .andExpect(jsonPath("$[1].resolvedBy").value(nullValue()))
                .andExpect(jsonPath("$[1].approvalTooLate").value(false));
    }

    @Test
    void staffReadTheAppealedDecisionWithEachAppeal() throws Exception {
        Instant now = CLOCK.instant();
        UUID user = UUID.randomUUID();
        ModerationCase decided = new ModerationCase(UUID.randomUUID(), ModerationTargetType.USER, user, null,
                ModerationReason.SPAM_BEHAVIOR, ModerationSeverity.MEDIUM, ModerationStatus.RESOLVED, null, 1,
                ModerationAction.DEDUCT_POINTS, null, now, now, now, 0L);
        Appeal appeal = Appeal.create(user, decided.id(), "unfair", now);
        when(service.listAppeals(null, null, null)).thenReturn(List.of(appeal));
        when(service.casesOfAppeals(List.of(appeal))).thenReturn(java.util.Map.of(decided.id(), decided));

        mockMvc.perform(get("/api/v1/moderation/appeals")
                        .header("X-User-Id", UUID.randomUUID().toString())
                        .header("X-User-Roles", "ADMIN"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].caseTargetType").value("USER"))
                .andExpect(jsonPath("$[0].caseReason").value("SPAM_BEHAVIOR"))
                .andExpect(jsonPath("$[0].caseResolutionAction").value("DEDUCT_POINTS"))
                .andExpect(jsonPath("$[0].caseResolvedAt").exists());
    }

    /**
     * D-P7: staff never read the note of an appellant who was erased. Erasure deletes it now; an erasure from
     * before that rule left it stored under the sentinel, and it stays hidden.
     */
    @Test
    void staffDoNotReadTheNoteOfAnErasedAppellant() throws Exception {
        Instant now = CLOCK.instant();
        Appeal byErased = Appeal.create(AccountErasureHandler.ERASED_USER_SENTINEL, UUID.randomUUID(),
                "words of an erased user", now);
        Appeal byUser = Appeal.create(UUID.randomUUID(), UUID.randomUUID(), "unfair", now);
        when(service.listAppeals(null, null, null)).thenReturn(List.of(byErased, byUser));

        mockMvc.perform(get("/api/v1/moderation/appeals")
                        .header("X-User-Id", UUID.randomUUID().toString())
                        .header("X-User-Roles", "ADMIN"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].appealUserId").value(AccountErasureHandler.ERASED_USER_SENTINEL.toString()))
                .andExpect(jsonPath("$[0].note").value(nullValue()))
                .andExpect(jsonPath("$[1].note").value("unfair"));
    }

    /** The answer to an appeal the user files names no staff member: no decider, no resolver. */
    @Test
    void anAppealTheUserFilesNamesNoStaff() throws Exception {
        UUID user = UUID.randomUUID();
        UUID caseId = UUID.randomUUID();
        when(service.createAppeal(user, caseId, "unfair"))
                .thenReturn(Appeal.create(user, caseId, "unfair", CLOCK.instant()));

        mockMvc.perform(post("/api/v1/moderation/appeals").header("X-User-Id", user.toString())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"caseId\":\"" + caseId + "\",\"note\":\"unfair\"}"))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.resolvedBy").doesNotExist())
                .andExpect(jsonPath("$.resolverModeratorId").value(nullValue()));
        verify(service, never()).decidersOf(any());
        verify(service, never()).erasedAmong(any());
    }

    /** The restricted appeal session forwards a user id and no roles: the two appeal routes work with that. */
    @Test
    void aCallerWithOnlyAUserIdListsTheDecisionsAndAppealsButReachesNoStaffRoute() throws Exception {
        UUID user = UUID.randomUUID();
        UUID spot = UUID.randomUUID();
        Instant now = CLOCK.instant();
        ModerationCase rejected = new ModerationCase(UUID.randomUUID(), ModerationTargetType.PARKING_SPOT, spot, user,
                ModerationReason.ILLEGAL_OR_RISKY, ModerationSeverity.CRITICAL, ModerationStatus.RESOLVED, null, 1,
                ModerationAction.REJECT, null, now, now, now, 0L);
        when(service.getCasesAboutUser(user)).thenReturn(List.of(new CaseAboutUser(rejected, null, true,
                now.plus(java.time.Duration.ofDays(30)))));
        when(service.createAppeal(user, rejected.id(), "legal"))
                .thenReturn(Appeal.create(user, rejected.id(), "legal", now));

        mockMvc.perform(get("/api/v1/moderation/cases/me").header("X-User-Id", user.toString()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].targetType").value("PARKING_SPOT"))
                .andExpect(jsonPath("$[0].spotId").value(spot.toString()))
                .andExpect(jsonPath("$[0].appealable").value(true));
        mockMvc.perform(post("/api/v1/moderation/appeals").header("X-User-Id", user.toString())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"caseId\":\"" + rejected.id() + "\",\"note\":\"legal\"}"))
                .andExpect(status().isCreated());
        mockMvc.perform(get("/api/v1/moderation/appeals").header("X-User-Id", user.toString()))
                .andExpect(status().isForbidden());
        mockMvc.perform(get("/api/v1/moderation/cases").header("X-User-Id", user.toString()))
                .andExpect(status().isForbidden());
    }

    // --- PG-18: a case about the account that shared a spot is an administrator's step ---

    /** The service is not even asked: its answer names the account. */
    @Test
    void onlyAnAdminOpensOrListsTheCasesAboutASharer() throws Exception {
        String ofCase = "/api/v1/moderation/cases/" + UUID.randomUUID() + "/sharer-cases";
        String ofReview = "/api/v1/moderation/spot-reviews/" + UUID.randomUUID() + "/sharer-cases";
        for (String roles : List.of("USER", "MODERATOR", "")) {
            for (var request : List.of(post(ofCase), post(ofReview), get(ofCase))) {
                mockMvc.perform(request.header("X-User-Id", UUID.randomUUID().toString())
                                .header("X-User-Roles", roles)
                                .contentType(MediaType.APPLICATION_JSON).content("{\"reason\":\"ABUSE_REPORT\"}"))
                        .andExpect(status().isForbidden())
                        .andExpect(jsonPath("$.code").value("FORBIDDEN"));
            }
        }
        for (var request : List.of(post(ofCase), post(ofReview), get(ofCase))) {
            mockMvc.perform(request.header("X-User-Roles", "ADMIN")
                            .contentType(MediaType.APPLICATION_JSON).content("{\"reason\":\"ABUSE_REPORT\"}"))
                    .andExpect(status().isUnauthorized())
                    .andExpect(jsonPath("$.code").value("MISSING_USER_ID"));
        }
        org.mockito.Mockito.verifyNoInteractions(sharerCases);
    }

    @Test
    void openingACaseAboutASharerSaysWhetherItIsNew() throws Exception {
        UUID admin = UUID.randomUUID();
        UUID spotCase = UUID.randomUUID();
        UUID spot = UUID.randomUUID();
        ModerationCase accountCase = ModerationCase.openAboutSharer(UUID.randomUUID(), ModerationReason.ABUSE_REPORT,
                CLOCK.instant());
        when(sharerCases.openFromCase(spotCase, admin, true, ModerationReason.ABUSE_REPORT))
                .thenReturn(new SharerCases.Opened(accountCase, true));
        when(sharerCases.openFromSpotReview(spot, admin, true, ModerationReason.FAKE_PHOTO))
                .thenReturn(new SharerCases.Opened(accountCase, false));

        mockMvc.perform(post("/api/v1/moderation/cases/" + spotCase + "/sharer-cases")
                        .header("X-User-Id", admin.toString()).header("X-User-Roles", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON).content("{\"reason\":\"ABUSE_REPORT\"}"))
                .andExpect(status().isCreated())
                .andExpect(header().string("Location", "/api/v1/moderation/cases/" + accountCase.id()))
                .andExpect(jsonPath("$.id").value(accountCase.id().toString()))
                .andExpect(jsonPath("$.targetId").value(accountCase.targetId().toString()));
        mockMvc.perform(post("/api/v1/moderation/spot-reviews/" + spot + "/sharer-cases")
                        .header("X-User-Id", admin.toString()).header("X-User-Roles", "SUPER_ADMIN")
                        .contentType(MediaType.APPLICATION_JSON).content("{\"reason\":\"FAKE_PHOTO\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.id").value(accountCase.id().toString()));
        mockMvc.perform(post("/api/v1/moderation/cases/" + spotCase + "/sharer-cases")
                        .header("X-User-Id", admin.toString()).header("X-User-Roles", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON).content("{}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("VALIDATION_FAILED"))
                .andExpect(jsonPath("$.fieldErrors[0].field").value("reason"));
    }

    @Test
    void theLinksOfACaseNameNoAccountAndNoErasedAdmin() throws Exception {
        UUID admin = UUID.randomUUID();
        UUID erasedAdmin = UUID.randomUUID();
        UUID accountCase = UUID.randomUUID();
        UUID spot = UUID.randomUUID();
        when(sharerCases.linksOf(accountCase, admin, true, false)).thenReturn(List.of(
                new SharerCaseLink(UUID.randomUUID(), accountCase, null, spot, ModerationReason.ABUSE_REPORT, erasedAdmin,
                        true, CLOCK.instant())));
        when(service.erasedAmong(java.util.Set.of(erasedAdmin))).thenReturn(java.util.Set.of(erasedAdmin));

        mockMvc.perform(get("/api/v1/moderation/cases/" + accountCase + "/sharer-cases")
                        .header("X-User-Id", admin.toString()).header("X-User-Roles", "ADMIN"))
                .andExpect(status().isOk())
                .andExpect(content().json("""
                        [{"caseId":"%s","originCaseId":null,"parkingSpotId":"%s","reason":"ABUSE_REPORT",
                          "openedBy":"%s","openedAt":"2026-06-08T12:00:00Z"}]
                        """.formatted(accountCase, spot, AccountErasureHandler.ERASED_USER_SENTINEL),
                        JsonCompareMode.STRICT));
    }
}
