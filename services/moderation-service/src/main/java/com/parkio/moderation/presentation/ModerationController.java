package com.parkio.moderation.presentation;

import com.parkio.moderation.application.AccountErasureHandler;
import com.parkio.moderation.application.ModerationApplicationService;
import com.parkio.moderation.application.ReportIntake;
import com.parkio.moderation.application.SharerCases;
import com.parkio.moderation.application.StaffListedReport;
import com.parkio.moderation.application.command.CreateReportCommand;
import com.parkio.moderation.application.command.DecideSpotReviewCommand;
import com.parkio.moderation.application.command.ResolveCaseCommand;
import com.parkio.moderation.application.port.SpotEndingRepository.SpotEnding;
import com.parkio.moderation.domain.Appeal;
import com.parkio.moderation.domain.AppealStatus;
import com.parkio.moderation.domain.ModerationCase;
import com.parkio.moderation.domain.ModerationStatus;
import com.parkio.moderation.domain.SharerCaseLink;
import com.parkio.moderation.domain.UserReport;
import com.parkio.moderation.domain.exception.ModerationErrorCode;
import com.parkio.moderation.domain.exception.ModerationException;
import com.parkio.moderation.presentation.dto.AppealResponse;
import com.parkio.moderation.presentation.dto.CaseAboutMeResponse;
import com.parkio.moderation.presentation.dto.CaseResponse;
import com.parkio.moderation.presentation.dto.CreateAppealRequest;
import com.parkio.moderation.presentation.dto.CreateReportRequest;
import com.parkio.moderation.presentation.dto.OpenSharerCaseRequest;
import com.parkio.moderation.presentation.dto.ReportResponse;
import com.parkio.moderation.presentation.dto.ResolveAppealRequest;
import com.parkio.moderation.presentation.dto.ResolveCaseRequest;
import com.parkio.moderation.presentation.dto.SharerCaseLinkResponse;
import com.parkio.moderation.presentation.dto.SpotReviewDecisionRequest;
import com.parkio.moderation.presentation.openapi.StandardApiResponses;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.security.SecurityRequirement;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import java.net.URI;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import java.util.function.UnaryOperator;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import org.springframework.dao.OptimisticLockingFailureException;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * Moderation API. Translates HTTP into application calls and domain objects into
 * response DTOs — JPA entities never cross this boundary.
 *
 * <p>Identity comes from the gateway-injected {@code X-User-Id} header; requests
 * without a valid id fail closed. Moderator endpoints require a {@code MODERATOR} or
 * {@code ADMIN} role in the {@code X-User-Roles} header. Account-level actions —
 * resolving a case with a sanction/override ({@link ModerationAction#requiresAdmin()}),
 * opening a case about the account that shared a spot and resolving appeals — additionally
 * require {@code ADMIN}, enforcing separation of duties (ai-context/07). The application
 * service re-checks these (defense in depth).
 */
@Tag(name = "Moderation", description = "Reports, appeals and moderator case management")
@StandardApiResponses
@RestController
@RequestMapping("/api/v1/moderation")
public class ModerationController {

    private static final String USER_ID_HEADER = "X-User-Id";
    private static final String ROLES_HEADER = "X-User-Roles";
    private static final Set<String> MODERATOR_ROLES = Set.of("MODERATOR", "ADMIN", "SUPER_ADMIN");
    private static final Set<String> ADMIN_ROLES = Set.of("ADMIN", "SUPER_ADMIN");
    private static final String SUPER_ADMIN_ROLE = "SUPER_ADMIN";
    private static final int MAX_PAGE = 10_000;

    private final ModerationApplicationService moderationService;
    private final ReportIntake reportIntake;
    private final SharerCases sharerCases;

    public ModerationController(ModerationApplicationService moderationService, ReportIntake reportIntake,
                                SharerCases sharerCases) {
        this.moderationService = moderationService;
        this.reportIntake = reportIntake;
        this.sharerCases = sharerCases;
    }

    // --- User-facing endpoints ---

    @Operation(summary = "Submit a moderation report")
    @SecurityRequirement(name = "bearerAuth")
    @PostMapping("/reports")
    public ResponseEntity<ReportResponse> createReport(
            @RequestHeader(value = USER_ID_HEADER, required = false) String userId,
            @Valid @RequestBody CreateReportRequest request) {
        UserReport report = reportIntake.file(new CreateReportCommand(
                requireUserId(userId), request.targetType(), request.targetId(),
                request.reason(), request.description()));
        return ResponseEntity
                .created(URI.create("/api/v1/moderation/reports/" + report.id()))
                .body(ReportResponse.from(report, moderationService.caseStatusesOf(List.of(report))));
    }

    @Operation(summary = "List current user's reports",
            description = "The newest 100, newest first. caseState says whether the case the report fed is still open: null when "
                    + "the report fed no case, OPEN while the case waits or is in review, CLOSED once it is "
                    + "resolved, dismissed or expired. Nothing about the outcome is shown.")
    @SecurityRequirement(name = "bearerAuth")
    @GetMapping("/reports/me")
    public List<ReportResponse> getMyReports(
            @RequestHeader(value = USER_ID_HEADER, required = false) String userId) {
        List<UserReport> mine = moderationService.getMyReports(requireUserId(userId));
        Map<UUID, ModerationStatus> caseStatuses = moderationService.caseStatusesOf(mine);
        return mine.stream()
                .map(r -> ReportResponse.from(r, caseStatuses))
                .toList();
    }

    @Operation(summary = "List the resolved cases about the current user, with their appeal state")
    @SecurityRequirement(name = "bearerAuth")
    @GetMapping("/cases/me")
    public List<CaseAboutMeResponse> getCasesAboutMe(
            @RequestHeader(value = USER_ID_HEADER, required = false) String userId) {
        return moderationService.getCasesAboutUser(requireUserId(userId)).stream()
                .map(CaseAboutMeResponse::from)
                .toList();
    }

    @Operation(summary = "Submit an appeal")
    @SecurityRequirement(name = "bearerAuth")
    @PostMapping("/appeals")
    public ResponseEntity<AppealResponse> createAppeal(
            @RequestHeader(value = USER_ID_HEADER, required = false) String userId,
            @Valid @RequestBody CreateAppealRequest request) {
        AppealResponse body = AppealResponse.from(
                moderationService.createAppeal(requireUserId(userId), request.caseId(), request.note()));
        return ResponseEntity
                .created(URI.create("/api/v1/moderation/appeals/" + body.id()))
                .body(body);
    }

    // --- Moderator/admin endpoints ---

    @Operation(summary = "List moderation cases (moderator)",
            description = "Without status: still-open cases first, then the rest, newest first. "
                    + "OPEN or IN_REVIEW without page/size: every such case. Otherwise paged: page from 0, "
                    + "size 1-200 (default 200).")
    @SecurityRequirement(name = "bearerAuth")
    @GetMapping("/cases")
    public List<CaseResponse> listCases(
            @RequestHeader(value = USER_ID_HEADER, required = false) String userId,
            @RequestHeader(value = ROLES_HEADER, required = false) String roles,
            @RequestParam(value = "status", required = false) ModerationStatus status,
            @RequestParam(value = "page", required = false) Integer page,
            @RequestParam(value = "size", required = false) Integer size) {
        requireModerator(userId, roles);
        requireValidPage(page);
        return staffView(moderationService.listCases(status, page, size));
    }

    @Operation(summary = "Get moderation case by id (moderator)")
    @SecurityRequirement(name = "bearerAuth")
    @GetMapping("/cases/{caseId}")
    public CaseResponse getCase(
            @RequestHeader(value = USER_ID_HEADER, required = false) String userId,
            @RequestHeader(value = ROLES_HEADER, required = false) String roles,
            @PathVariable("caseId") UUID caseId) {
        requireModerator(userId, roles);
        return staffView(moderationService.getCase(caseId));
    }

    @Operation(summary = "List the reports behind a moderation case (moderator)",
            description = "Newest first, with reporter id, reason, description, time and caseState (OPEN or "
                    + "CLOSED). Paged: page from 0, "
                    + "size 1-200 (default 200). A case about the caller's own account (403 OWN_CASE_DECISION, "
                    + "SUPER_ADMIN excepted) or own spot (403 OWN_SPOT_DECISION) is refused.")
    @SecurityRequirement(name = "bearerAuth")
    @GetMapping("/cases/{caseId}/reports")
    public List<ReportResponse> listCaseReports(
            @RequestHeader(value = USER_ID_HEADER, required = false) String userId,
            @RequestHeader(value = ROLES_HEADER, required = false) String roles,
            @PathVariable("caseId") UUID caseId,
            @RequestParam(value = "page", required = false) Integer page,
            @RequestParam(value = "size", required = false) Integer size) {
        UUID viewerId = requireModerator(userId, roles);
        requireValidPage(page);
        List<UserReport> listed =
                moderationService.listCaseReports(caseId, viewerId, hasSuperAdminRole(roles), page, size);
        Map<UUID, ModerationStatus> caseStatuses = moderationService.caseStatusesOf(listed);
        return listed.stream()
                .map(r -> ReportResponse.forStaff(r, caseStatuses))
                .toList();
    }

    @Operation(summary = "List reports (moderator)",
            description = "Newest first. withoutCase=true lists only the reports that opened or fed no case. "
                    + "Reports about the caller's own account (SUPER_ADMIN excepted) or own spots are left out; "
                    + "for a spot or photo whose owner moderation cannot tell, reporterUserId and description are "
                    + "null (SUPER_ADMIN excepted). "
                    + "Paged: page from 0, size 1-200 (default 200).")
    @SecurityRequirement(name = "bearerAuth")
    @GetMapping("/reports")
    public List<ReportResponse> listReports(
            @RequestHeader(value = USER_ID_HEADER, required = false) String userId,
            @RequestHeader(value = ROLES_HEADER, required = false) String roles,
            @RequestParam(value = "withoutCase", required = false, defaultValue = "false") boolean withoutCase,
            @RequestParam(value = "page", required = false) Integer page,
            @RequestParam(value = "size", required = false) Integer size) {
        UUID viewerId = requireModerator(userId, roles);
        requireValidPage(page);
        List<StaffListedReport> listed =
                moderationService.listReports(withoutCase, viewerId, hasSuperAdminRole(roles), page, size);
        Map<UUID, ModerationStatus> caseStatuses =
                moderationService.caseStatusesOf(listed.stream().map(StaffListedReport::report).toList());
        return listed.stream()
                .map(l -> ReportResponse.forStaff(l.report(), l.reporterWithheld(), caseStatuses))
                .toList();
    }

    @Operation(summary = "Assign moderation case (moderator)",
            description = "A case another moderator holds answers 409 CASE_ASSIGNED unless takeOver=true.")
    @SecurityRequirement(name = "bearerAuth")
    @PostMapping("/cases/{caseId}/assign")
    public CaseResponse assignCase(
            @RequestHeader(value = USER_ID_HEADER, required = false) String userId,
            @RequestHeader(value = ROLES_HEADER, required = false) String roles,
            @PathVariable("caseId") UUID caseId,
            @RequestParam(value = "takeOver", required = false, defaultValue = "false") boolean takeOver) {
        UUID moderatorId = requireModerator(userId, roles);
        ModerationCase assigned;
        try {
            assigned = moderationService.assignCase(caseId, moderatorId, hasSuperAdminRole(roles), takeOver);
        } catch (OptimisticLockingFailureException concurrentAssign) {
            // Two moderators took the case at the same moment and the other one won: answer as for a
            // case already held, so the caller can confirm a take-over.
            throw new ModerationException(ModerationErrorCode.CASE_ASSIGNED,
                    "The case was just assigned to another moderator.");
        }
        return staffView(assigned);
    }

    @Operation(summary = "Resolve moderation case (moderator)")
    @SecurityRequirement(name = "bearerAuth")
    @PostMapping("/cases/{caseId}/resolve")
    public CaseResponse resolveCase(
            @RequestHeader(value = USER_ID_HEADER, required = false) String userId,
            @RequestHeader(value = ROLES_HEADER, required = false) String roles,
            @PathVariable("caseId") UUID caseId,
            @Valid @RequestBody ResolveCaseRequest request) {
        UUID moderatorId = requireModerator(userId, roles);
        boolean isAdmin = hasAdminRole(roles);
        // Account sanctions and trust/score overrides are ADMIN-only (separation of duties).
        if (request.action().requiresAdmin() && !isAdmin) {
            throw new ModerationException(ModerationErrorCode.FORBIDDEN,
                    "Admin role required to suspend, restore, or apply trust/score penalties.");
        }
        return staffView(moderationService.resolveCase(
                new ResolveCaseCommand(caseId, moderatorId, request.action(), request.note(), isAdmin,
                        hasSuperAdminRole(roles))));
    }

    /**
     * Approves or rejects a spot waiting in the review queue (#808); the queue itself is
     * listed by parking-service. Answers with the case that records the decision.
     */
    @Operation(summary = "Approve or reject a spot waiting for review (moderator)")
    @SecurityRequirement(name = "bearerAuth")
    @PostMapping("/spot-reviews/{spotId}/decision")
    public CaseResponse decideSpotReview(
            @RequestHeader(value = USER_ID_HEADER, required = false) String userId,
            @RequestHeader(value = ROLES_HEADER, required = false) String roles,
            @PathVariable("spotId") UUID spotId,
            @Valid @RequestBody SpotReviewDecisionRequest request) {
        UUID moderatorId = requireModerator(userId, roles);
        return staffView(moderationService.decideSpotReview(new DecideSpotReviewCommand(
                spotId, moderatorId, request.decision().action(), request.note())));
    }

    /**
     * From a case about a spot, or about its photo, to a case about the account that shared it (PG-18). The answer is
     * the first one that names the account.
     */
    @Operation(summary = "Open a case about the account that shared the case's spot (admin)",
            description = "From a case about a spot or a photo of it, open or closed; that case does not change. "
                    + "201 with the new USER case, or 200 with the open case the account already has. Every call that "
                    + "succeeds is recorded. 409 SPOT_OWNER_UNKNOWN when moderation does not know who shared the "
                    + "spot or the account was erased, 409 INVALID_CASE_STATE for a case about an account, 403 "
                    + "OWN_SPOT_DECISION for the caller's own spot.")
    @SecurityRequirement(name = "bearerAuth")
    @PostMapping("/cases/{caseId}/sharer-cases")
    public ResponseEntity<CaseResponse> openSharerCase(
            @RequestHeader(value = USER_ID_HEADER, required = false) String userId,
            @RequestHeader(value = ROLES_HEADER, required = false) String roles,
            @PathVariable("caseId") UUID caseId,
            @Valid @RequestBody OpenSharerCaseRequest request) {
        UUID adminId = requireAdmin(userId, roles);
        return sharerCase(sharerCases.openFromCase(caseId, adminId, true, request.reason()));
    }

    /** The same from the review queue: the spot keeps waiting for its decision. */
    @Operation(summary = "Open a case about the account that shared a spot in review (admin)",
            description = "As from a case about the spot; the review itself is not decided.")
    @SecurityRequirement(name = "bearerAuth")
    @PostMapping("/spot-reviews/{spotId}/sharer-cases")
    public ResponseEntity<CaseResponse> openSharerCaseFromReview(
            @RequestHeader(value = USER_ID_HEADER, required = false) String userId,
            @RequestHeader(value = ROLES_HEADER, required = false) String roles,
            @PathVariable("spotId") UUID spotId,
            @Valid @RequestBody OpenSharerCaseRequest request) {
        UUID adminId = requireAdmin(userId, roles);
        return sharerCase(sharerCases.openFromSpotReview(spotId, adminId, true, request.reason()));
    }

    @Operation(summary = "List what ties a case about a spot to the cases about its sharer (admin)",
            description = "For a case about an account: the spots that led to it. For a case about a spot or its photo: "
                    + "the cases opened about its sharer. Newest first, each pair once. Names no account. 403 "
                    + "OWN_CASE_DECISION when the account is the caller's own (SUPER_ADMIN excepted).")
    @SecurityRequirement(name = "bearerAuth")
    @GetMapping("/cases/{caseId}/sharer-cases")
    public List<SharerCaseLinkResponse> listSharerCases(
            @RequestHeader(value = USER_ID_HEADER, required = false) String userId,
            @RequestHeader(value = ROLES_HEADER, required = false) String roles,
            @PathVariable("caseId") UUID caseId) {
        UUID viewerId = requireAdmin(userId, roles);
        List<SharerCaseLink> links = sharerCases.linksOf(caseId, viewerId, true, hasSuperAdminRole(roles));
        UnaryOperator<UUID> staffShown = staffIdsShown(links.stream().map(SharerCaseLink::openedBy));
        return links.stream().map(link -> SharerCaseLinkResponse.from(link, staffShown)).toList();
    }

    @Operation(summary = "List appeals (moderator)",
            description = "Without status: OPEN appeals first, then the rest, newest first. With status: only "
                    + "the appeals with that status, newest first. Paged: page from 0, size 1-200 (default 200).")
    @SecurityRequirement(name = "bearerAuth")
    @GetMapping("/appeals")
    public List<AppealResponse> listAppeals(
            @RequestHeader(value = USER_ID_HEADER, required = false) String userId,
            @RequestHeader(value = ROLES_HEADER, required = false) String roles,
            @RequestParam(value = "status", required = false) AppealStatus status,
            @RequestParam(value = "page", required = false) Integer page,
            @RequestParam(value = "size", required = false) Integer size) {
        requireModerator(userId, roles);
        requireValidPage(page);
        List<Appeal> listed = moderationService.listAppeals(status, page, size);
        Map<UUID, ModerationCase> appealed = moderationService.casesOfAppeals(listed);
        UnaryOperator<UUID> staffShown = staffIdsShown(listed.stream().map(Appeal::resolverModeratorId));
        return listed.stream()
                .map(appeal -> AppealResponse.from(appeal, appealed.get(appeal.caseId()), staffShown))
                .toList();
    }

    @Operation(summary = "Resolve appeal (admin)")
    @SecurityRequirement(name = "bearerAuth")
    @PostMapping("/appeals/{appealId}/resolve")
    public AppealResponse resolveAppeal(
            @RequestHeader(value = USER_ID_HEADER, required = false) String userId,
            @RequestHeader(value = ROLES_HEADER, required = false) String roles,
            @PathVariable("appealId") UUID appealId,
            @Valid @RequestBody ResolveAppealRequest request) {
        // Resolving an appeal reverses a moderation sanction (can restore a suspended
        // account), so it is reserved to ADMIN — moderators may review the queue only.
        UUID adminId = requireAdmin(userId, roles);
        Appeal resolved = moderationService.resolveAppeal(appealId, adminId, request.accepted(), request.note(),
                true, hasSuperAdminRole(roles));
        return AppealResponse.from(resolved, null, staffIdsShown(Stream.of(resolved.resolverModeratorId())));
    }

    /** 201 for a case this call opened, 200 for the one the account already had open. */
    private ResponseEntity<CaseResponse> sharerCase(SharerCases.Opened opened) {
        CaseResponse body = staffView(opened.accountCase());
        return opened.isNew()
                ? ResponseEntity.created(URI.create("/api/v1/moderation/cases/" + body.id())).body(body)
                : ResponseEntity.ok(body);
    }

    /**
     * Staff case views, with how each case's spot ended where it ended while published, who decided each
     * case, and whether its approval came too late to publish the spot.
     */
    private List<CaseResponse> staffView(List<ModerationCase> listed) {
        Map<UUID, SpotEnding> endings = moderationService.spotEndingsOf(listed);
        Map<UUID, UUID> deciders = moderationService.decidersOf(listed);
        Set<UUID> lateApprovals = moderationService.lateApprovalsOf(listed);
        UnaryOperator<UUID> staffShown = staffIdsShown(Stream.concat(
                listed.stream().map(ModerationCase::assignedModeratorId), deciders.values().stream()));
        return listed.stream()
                .map(c -> CaseResponse.from(c, endings.get(c.targetId()), deciders.get(c.id()),
                        lateApprovals.contains(c.id()), staffShown))
                .toList();
    }

    /**
     * How a staff answer shows the given staff ids: one whose account was erased as the erased-account sentinel
     * (owner decision D-P7), also where an erasure before that rule left it stored. One read per answer.
     */
    private UnaryOperator<UUID> staffIdsShown(Stream<UUID> staffIds) {
        Set<UUID> erased = moderationService.erasedAmong(
                staffIds.filter(Objects::nonNull).collect(Collectors.toSet()));
        return id -> id != null && erased.contains(id) ? AccountErasureHandler.ERASED_USER_SENTINEL : id;
    }

    private CaseResponse staffView(ModerationCase moderationCase) {
        return staffView(List.of(moderationCase)).get(0);
    }

    // --- Auth helpers ---

    /** Resolves the authenticated user id from the header; fails closed if absent/invalid. */
    private static UUID requireUserId(String headerValue) {
        if (headerValue == null || headerValue.isBlank()) {
            throw new ModerationException(ModerationErrorCode.MISSING_USER_ID, "Missing authenticated user id.");
        }
        try {
            return UUID.fromString(headerValue.trim());
        } catch (IllegalArgumentException ex) {
            throw new ModerationException(ModerationErrorCode.MISSING_USER_ID, "Invalid authenticated user id.");
        }
    }

    /**
     * Requires a valid user id <em>and</em> a moderator/admin role. Returns the
     * moderator's user id so callers can attribute the action.
     */
    private static UUID requireModerator(String userIdHeader, String rolesHeader) {
        UUID userId = requireUserId(userIdHeader);
        if (!hasModeratorRole(rolesHeader)) {
            throw new ModerationException(ModerationErrorCode.FORBIDDEN, "Moderator or admin role required.");
        }
        return userId;
    }

    private static boolean hasModeratorRole(String rolesHeader) {
        return parseRoles(rolesHeader).stream().anyMatch(MODERATOR_ROLES::contains);
    }

    /**
     * Requires a valid user id <em>and</em> the ADMIN role. Returns the admin's user id
     * so callers can attribute the action.
     */
    private static UUID requireAdmin(String userIdHeader, String rolesHeader) {
        UUID userId = requireUserId(userIdHeader);
        if (!hasAdminRole(rolesHeader)) {
            throw new ModerationException(ModerationErrorCode.FORBIDDEN, "Admin role required.");
        }
        return userId;
    }

    private static boolean hasSuperAdminRole(String rolesHeader) {
        return parseRoles(rolesHeader).contains(SUPER_ADMIN_ROLE);
    }

    /** A page past {@value #MAX_PAGE} (or below 0) is refused: its offset would overflow. */
    private static void requireValidPage(Integer page) {
        if (page != null && (page < 0 || page > MAX_PAGE)) {
            throw new InvalidRequestParameterException("page must be between 0 and " + MAX_PAGE + ".");
        }
    }

    private static boolean hasAdminRole(String rolesHeader) {
        return parseRoles(rolesHeader).stream().anyMatch(ADMIN_ROLES::contains);
    }

    private static Set<String> parseRoles(String rolesHeader) {
        if (rolesHeader == null || rolesHeader.isBlank()) {
            return Set.of();
        }
        return Arrays.stream(rolesHeader.split(","))
                .map(String::trim)
                .filter(s -> !s.isEmpty())
                .map(s -> s.toUpperCase(java.util.Locale.ROOT))
                .collect(Collectors.toSet());
    }
}
