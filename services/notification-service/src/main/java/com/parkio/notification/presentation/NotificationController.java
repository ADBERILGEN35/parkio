package com.parkio.notification.presentation;

import com.parkio.notification.application.NotificationApplicationService;
import com.parkio.notification.application.NotificationCursor;
import com.parkio.notification.application.command.RegisterDeviceTokenCommand;
import com.parkio.notification.application.command.UpdatePreferencesCommand;
import com.parkio.notification.domain.DeviceToken;
import com.parkio.notification.domain.exception.NotificationErrorCode;
import com.parkio.notification.domain.exception.NotificationException;
import com.parkio.notification.presentation.dto.DeviceTokenResponse;
import com.parkio.notification.presentation.dto.MarkAllReadResponse;
import com.parkio.notification.presentation.dto.NotificationResponse;
import com.parkio.notification.presentation.dto.PreferencesRequest;
import com.parkio.notification.presentation.dto.PreferencesResponse;
import com.parkio.notification.presentation.dto.RegisterDeviceTokenRequest;
import com.parkio.notification.presentation.dto.UnreadCountResponse;
import com.parkio.notification.presentation.openapi.StandardApiResponses;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.security.SecurityRequirement;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import java.net.URI;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.springframework.dao.OptimisticLockingFailureException;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.MissingServletRequestParameterException;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * Notification API. Translates HTTP into application calls and domain objects into
 * response DTOs — JPA entities never cross this boundary.
 *
 * <p>The authenticated user id is read from the {@code X-User-Id} header
 * (gateway-injected). Requests without a valid id fail closed. A user may only
 * read/modify their own notifications and device tokens. A device-token registration also reads the
 * {@code X-Parkio-Session-Id} header, the sign-in session the gateway names for the request (C23), so ending that
 * session stops the device's pushes; a request without one, or with a value that is no session id, registers the
 * token all the same.
 */
@Tag(name = "Notifications", description = "In-app notifications, device tokens and preferences")
@StandardApiResponses
@RestController
@RequestMapping("/api/v1/notifications")
public class NotificationController {

    private static final String USER_ID_HEADER = "X-User-Id";
    private static final String SESSION_ID_HEADER = "X-Parkio-Session-Id";

    private static final Instant LATEST_CURSOR = Instant.parse("9999-12-31T23:59:59Z");

    private final NotificationApplicationService notificationService;

    public NotificationController(NotificationApplicationService notificationService) {
        this.notificationService = notificationService;
    }

    /**
     * One page of the caller's notifications. The answer is the bare list installed clients read, so it carries no
     * link to the next page: a caller takes {@code before} and {@code beforeId} from the last notification it holds,
     * and learns whether there are more by asking for one more than it shows.
     */
    @Operation(summary = "List current user's notifications",
            description = "Newest first. Without parameters: the 50 most recent. limit: 1-100, a value outside is "
                    + "brought into that range. before and beforeId, always together: createdAt and id of the last "
                    + "notification of the page before; the answer continues right after it.")
    @SecurityRequirement(name = "bearerAuth")
    @GetMapping("/me")
    public List<NotificationResponse> getMyNotifications(
            @RequestHeader(value = USER_ID_HEADER, required = false) String userId,
            @RequestParam(value = "before", required = false) Instant before,
            @RequestParam(value = "beforeId", required = false) UUID beforeId,
            @RequestParam(value = "limit", required = false) Integer limit)
            throws MissingServletRequestParameterException {
        UUID caller = requireUserId(userId);
        return notificationService.getMyNotifications(caller, cursorOrNull(before, beforeId), limit).stream()
                .map(NotificationResponse::from)
                .toList();
    }

    /** The unread count for the apps' badges: all of the caller's unread, where the list above is one page. */
    @Operation(summary = "Count current user's unread notifications")
    @SecurityRequirement(name = "bearerAuth")
    @GetMapping("/me/unread-count")
    public UnreadCountResponse getMyUnreadCount(
            @RequestHeader(value = USER_ID_HEADER, required = false) String userId) {
        return new UnreadCountResponse(notificationService.countMyUnread(requireUserId(userId)));
    }

    /** Marks every unread notification of the caller read, whatever pages a list has loaded. Idempotent. */
    @Operation(summary = "Mark all of the current user's notifications as read")
    @SecurityRequirement(name = "bearerAuth")
    @PatchMapping("/me/read-all")
    public MarkAllReadResponse markAllRead(
            @RequestHeader(value = USER_ID_HEADER, required = false) String userId) {
        return new MarkAllReadResponse(notificationService.markAllMyNotificationsRead(requireUserId(userId)));
    }

    /**
     * Marks one notification read. Idempotent, also when it races (#753): if read-all, or another mark-read,
     * commits between this call's read and its write, the write is refused as stale. The call then reads the row
     * once more, in a new transaction, finds it READ, writes nothing and answers it.
     */
    @Operation(summary = "Mark notification as read")
    @SecurityRequirement(name = "bearerAuth")
    @PatchMapping("/{notificationId}/read")
    public NotificationResponse markRead(@RequestHeader(value = USER_ID_HEADER, required = false) String userId,
                                         @PathVariable("notificationId") UUID notificationId) {
        UUID caller = requireUserId(userId);
        try {
            return NotificationResponse.from(notificationService.markRead(caller, notificationId));
        } catch (OptimisticLockingFailureException stale) {
            return NotificationResponse.from(notificationService.markRead(caller, notificationId));
        }
    }

    @Operation(summary = "Register a push device token")
    @SecurityRequirement(name = "bearerAuth")
    @PostMapping("/device-token")
    public ResponseEntity<DeviceTokenResponse> registerDeviceToken(
            @RequestHeader(value = USER_ID_HEADER, required = false) String userId,
            @RequestHeader(value = SESSION_ID_HEADER, required = false) String sessionId,
            @Valid @RequestBody RegisterDeviceTokenRequest request) {
        DeviceToken token = notificationService.registerDeviceToken(new RegisterDeviceTokenCommand(
                requireUserId(userId), request.token(), request.platform(), sessionIdOrNull(sessionId)));
        return ResponseEntity
                .created(URI.create("/api/v1/notifications/device-token/" + token.id()))
                .body(DeviceTokenResponse.from(token));
    }

    @Operation(summary = "Deactivate a device token")
    @SecurityRequirement(name = "bearerAuth")
    @DeleteMapping("/device-token/{tokenId}")
    public ResponseEntity<Void> deleteDeviceToken(
            @RequestHeader(value = USER_ID_HEADER, required = false) String userId,
            @PathVariable("tokenId") UUID tokenId) {
        notificationService.deactivateDeviceToken(requireUserId(userId), tokenId);
        return ResponseEntity.noContent().build();
    }

    @Operation(summary = "Get notification preferences")
    @SecurityRequirement(name = "bearerAuth")
    @GetMapping("/me/preferences")
    public PreferencesResponse getMyPreferences(
            @RequestHeader(value = USER_ID_HEADER, required = false) String userId) {
        return PreferencesResponse.from(notificationService.getMyPreferences(requireUserId(userId)));
    }

    @Operation(summary = "Update notification preferences")
    @SecurityRequirement(name = "bearerAuth")
    @PatchMapping("/me/preferences")
    public PreferencesResponse updateMyPreferences(
            @RequestHeader(value = USER_ID_HEADER, required = false) String userId,
            @RequestBody PreferencesRequest request) {
        UpdatePreferencesCommand command =
                new UpdatePreferencesCommand(request.pushEnabled(), request.emailEnabled(), request.inAppEnabled());
        return PreferencesResponse.from(notificationService.updateMyPreferences(requireUserId(userId), command));
    }

    /** Half a cursor is refused: several notifications can share one instant, so it names no position. */
    private static NotificationCursor cursorOrNull(Instant before, UUID beforeId)
            throws MissingServletRequestParameterException {
        if (before == null && beforeId == null) {
            return null;
        }
        if (before == null) {
            throw new MissingServletRequestParameterException("before", "Instant");
        }
        if (beforeId == null) {
            throw new MissingServletRequestParameterException("beforeId", "UUID");
        }
        // PostgreSQL cannot hold every time an Instant can. No notification lies outside these two, so the
        // nearer one gives the same answer.
        if (before.isBefore(Instant.EPOCH)) {
            return new NotificationCursor(Instant.EPOCH, beforeId);
        }
        return new NotificationCursor(before.isAfter(LATEST_CURSOR) ? LATEST_CURSOR : before, beforeId);
    }

    /** Never refuses a registration: a session that cannot be read only leaves the token without one. */
    private static UUID sessionIdOrNull(String headerValue) {
        if (headerValue == null || headerValue.isBlank()) {
            return null;
        }
        try {
            return UUID.fromString(headerValue.trim());
        } catch (IllegalArgumentException notASessionId) {
            return null;
        }
    }

    /** Resolves the authenticated user id from the header; fails closed if absent/invalid. */
    private static UUID requireUserId(String headerValue) {
        if (headerValue == null || headerValue.isBlank()) {
            throw new NotificationException(NotificationErrorCode.MISSING_USER_ID, "Missing authenticated user id.");
        }
        try {
            return UUID.fromString(headerValue.trim());
        } catch (IllegalArgumentException ex) {
            throw new NotificationException(NotificationErrorCode.MISSING_USER_ID, "Invalid authenticated user id.");
        }
    }
}
