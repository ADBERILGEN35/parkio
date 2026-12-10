package com.parkio.notification.application;

import com.parkio.notification.application.command.RegisterDeviceTokenCommand;
import com.parkio.notification.application.command.UpdatePreferencesCommand;
import com.parkio.notification.application.event.AppealResolvedEvent;
import com.parkio.notification.application.event.ModerationCaseResolvedEvent;
import com.parkio.notification.application.event.NotificationsSwitchChangedEvent;
import com.parkio.notification.application.event.ParkingSpotActivatedEvent;
import com.parkio.notification.application.event.ParkingSpotCreatedEvent;
import com.parkio.notification.application.event.ParkingSpotRejectedByModeratorEvent;
import com.parkio.notification.application.event.ParkingSpotRejectedEvent;
import com.parkio.notification.application.event.ParkingSpotRejectionAppliedEvent;
import com.parkio.notification.application.event.ParkingSpotReviewFailedEvent;
import com.parkio.notification.application.event.ParkingSessionReminderRequestedEvent;
import com.parkio.notification.application.event.PointsDeductedEvent;
import com.parkio.notification.application.event.PointsEarnedEvent;
import com.parkio.notification.application.event.TrustScoreUpdatedEvent;
import com.parkio.notification.application.event.UserLevelChangedEvent;
import com.parkio.notification.application.event.UserRestoredEvent;
import com.parkio.notification.application.event.UserSuspendedEvent;
import com.parkio.notification.application.port.DeviceTokenHandover;
import com.parkio.notification.application.port.DeviceTokenRepository;
import com.parkio.notification.application.port.NotificationOwnerFence;
import com.parkio.notification.application.port.InboxEventRepository;
import com.parkio.notification.application.port.NotificationPreferenceRepository;
import com.parkio.notification.application.port.NotificationRepository;
import com.parkio.notification.application.port.OutboxEventAppender;
import com.parkio.notification.application.port.UserLocalePort;
import com.parkio.notification.domain.DeviceToken;
import com.parkio.notification.domain.LocalizedNotificationCatalog;
import com.parkio.notification.domain.Notification;
import com.parkio.notification.domain.NotificationChannel;
import com.parkio.notification.domain.NotificationLocale;
import com.parkio.notification.domain.NotificationPreference;
import com.parkio.notification.domain.NotificationStatus;
import com.parkio.notification.domain.NotificationTemplate;
import com.parkio.notification.domain.NotificationType;
import com.parkio.notification.domain.event.NotificationCreatedEvent;
import com.parkio.notification.domain.exception.NotificationErrorCode;
import com.parkio.notification.domain.exception.NotificationException;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Instant;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Notification use cases: consuming upstream events to create in-app notifications
 * (idempotently), and serving the user's notifications, device tokens and channel
 * preferences. Depends only on domain types and ports (ai-context/01).
 *
 * <p>This service owns notifications, device tokens, delivery records and preference
 * projections only — never profiles, auth, parking, gamification scoring or media
 * (ai-context/03). Each in-app notification is recorded as SENT and, via
 * {@link NotificationDeliveryService}, fans out PUSH delivery attempts for the user's
 * active device tokens (when push is enabled). EMAIL delivery is backlog.
 *
 * <p>Title/body for <em>new</em> notifications are rendered in the recipient's
 * {@code preferredLocale} (default {@code tr}). Structured {@code messageKey} +
 * variables are always stored in metadata so clients can re-render.
 */
@Service
@Transactional
public class NotificationApplicationService {

    /**
     * Active push tokens one user may hold. Each of the user's notifications queues one push per active token,
     * and one worker sends every user's pushes, so an account cannot be allowed to register tokens without limit.
     */
    static final int MAX_ACTIVE_DEVICE_TOKENS = 10;

    /** The inbox event type of the per-spot key that lets one rejection notify its owner once. */
    static final String SPOT_REJECTION_NOTICE = "SpotRejectionNotice";

    /** The inbox event type of the per-activation key that lets one publication notify its owner once. */
    static final String SPOT_PUBLISHED_NOTICE = "SpotPublishedNotice";

    /** The owner parking-service writes in place of an erased user; nobody to tell. */
    static final UUID ERASED_OWNER_SENTINEL = UUID.fromString("00000000-0000-4000-8000-000000000001");

    private final NotificationRepository notifications;
    private final DeviceTokenRepository deviceTokens;
    private final DeviceTokenHandover tokenHandover;
    private final NotificationPreferenceRepository preferences;
    private final InboxEventRepository inbox;
    private final OutboxEventAppender outbox;
    private final NotificationDeliveryService delivery;
    private final UserLocalePort userLocales;
    private final NotificationOwnerFence ownerFence;
    private final Clock clock;

    public NotificationApplicationService(NotificationRepository notifications,
                                          DeviceTokenRepository deviceTokens,
                                          DeviceTokenHandover tokenHandover,
                                          NotificationPreferenceRepository preferences,
                                          InboxEventRepository inbox,
                                          OutboxEventAppender outbox,
                                          NotificationDeliveryService delivery,
                                          UserLocalePort userLocales,
                                          NotificationOwnerFence ownerFence,
                                          Clock clock) {
        this.notifications = notifications;
        this.deviceTokens = deviceTokens;
        this.tokenHandover = tokenHandover;
        this.preferences = preferences;
        this.inbox = inbox;
        this.outbox = outbox;
        this.delivery = delivery;
        this.userLocales = userLocales;
        this.ownerFence = ownerFence;
        this.clock = clock;
    }

    // --- Event handlers (invoked directly for now; a Kafka consumer will call them) ---

    /**
     * Spot created. Fan-out to nearby users is NOT implemented yet (location/user
     * targeting isn't ready) — documented backlog. Recorded as processed so the
     * inbox stays consistent.
     */
    public void handleParkingSpotCreated(ParkingSpotCreatedEvent event) {
        if (!claimEvent(event.eventId(), "ParkingSpotCreated")) {
            return;
        }
        // TODO(backlog): fan out NEARBY_PARKING notifications to nearby users once
        // location-based user targeting exists. No notification is created for now.
    }

    /**
     * Announces a level up. gamification-service also publishes a drop (after a penalty) as {@code UserLevelChanged},
     * for user-service to lower the profile level; a drop or an unchanged level is claimed and not announced.
     */
    public void handleUserLevelChanged(UserLevelChangedEvent event) {
        if (!claimEvent(event.eventId(), "UserLevelChanged")) {
            return;
        }
        if (event.newLevel() <= event.previousLevel()) {
            return;
        }
        createInAppNotification(event.userId(), NotificationType.LEVEL_UP,
                Map.of(
                        "messageKey", "levelUp",
                        "level", Integer.toString(event.newLevel())),
                Map.of("deeplink", "/gamification"));
    }

    /**
     * Tells the user about a reward. The reward for a share belongs to that share's publication, which
     * parking-service announces as well ({@link #handleParkingSpotActivated}); the owner gets one notice for both.
     * The reward names the activation as its related event, so it finds the publication's notice and adds its
     * points to it in place: same row, same read state, no second push. A reward that overtakes its publication
     * is announced as any other reward, under the id the publication will look for. The key expires with the
     * inbox rows and the notice does not, so a notice that is already there counts as much as a claimed key, and
     * a reward replayed after that finds its points in the notice and adds nothing.
     */
    public void handlePointsEarned(PointsEarnedEvent event) {
        if (!claimEvent(event.eventId(), "PointsEarned")) {
            return;
        }
        UUID userId = event.userId();
        Map<String, String> reward = Map.of(
                "messageKey", "pointEarned",
                "points", Long.toString(event.points()),
                "totalPoints", Long.toString(event.totalPoints()));
        Map<String, String> link = Map.of("deeplink", "/gamification");
        if (!event.isUploadReward()) {
            createInAppNotification(userId, NotificationType.POINT_EARNED, reward, link);
            return;
        }
        // The fence runs before the per-activation key, so an erased owner leaves none.
        if (!ownerFence.admitWrite(userId)) {
            return;
        }
        UUID noticeId = spotPublishedNoticeId(event.relatedEventId());
        boolean first = claimEvent(spotPublishedNoticeKey(event.relatedEventId()), SPOT_PUBLISHED_NOTICE);
        Optional<Notification> notice = notifications.findById(noticeId);
        if (first && notice.isEmpty()) {
            createInAppNotification(noticeId, userId, NotificationType.POINT_EARNED, reward, link);
            return;
        }
        Optional<Notification> own = notice.filter(existing -> existing.isOwnedBy(userId));
        if (own.filter(existing -> saysReward(existing, reward)).isPresent()) {
            // Replayed after its inbox row expired: the owner's notice already says this reward.
            return;
        }
        String parkingSpotId = own
                .filter(published -> published.metadata().get("points") == null)
                .map(published -> published.metadata().get("parkingSpotId"))
                .orElse(null);
        if (parkingSpotId == null) {
            // No publication notice of this user still waiting for its reward, so this one is announced on its own.
            createInAppNotification(userId, NotificationType.POINT_EARNED, reward, link);
            return;
        }
        rewriteNotification(noticeId, userId, NotificationType.SYSTEM,
                spotPublishedVariables(parkingSpotId, reward), spotPublishedLink(parkingSpotId));
    }

    public void handlePointsDeducted(PointsDeductedEvent event) {
        if (!claimEvent(event.eventId(), "PointsDeducted")) {
            return;
        }
        createInAppNotification(event.userId(), NotificationType.WARNING,
                Map.of(
                        "messageKey", "pointsDeducted",
                        "points", Long.toString(event.points())),
                Map.of("deeplink", "/reports"));
    }

    public void handleTrustScoreUpdated(TrustScoreUpdatedEvent event) {
        if (!claimEvent(event.eventId(), "TrustScoreUpdated")) {
            return;
        }
        boolean increased = event.newScore() >= event.previousScore();
        // Good news is filed with the other score gains, so the clients neither warn nor list it under moderation.
        createInAppNotification(event.userId(), increased ? NotificationType.POINT_EARNED : NotificationType.WARNING,
                Map.of(
                        "messageKey", increased ? "trustIncreased" : "trustChanged",
                        "previousScore", Integer.toString(event.previousScore()),
                        "newScore", Integer.toString(event.newScore()),
                        "direction", increased ? "increased" : "decreased"),
                Map.of("deeplink", "/profile"));
    }

    public void handleParkingSpotRejected(ParkingSpotRejectedEvent event) {
        if (!claimEvent(event.eventId(), "ParkingSpotRejected")) {
            return;
        }
        noticeSpotRejection(event.ownerUserId(), event.parkingSpotId(), NotificationType.WARNING,
                Map.of("messageKey", "spotRejectedIllegal"),
                Map.of("deeplink", spotDeeplink(event.parkingSpotId())), false);
    }

    /**
     * A rejection by the AI gate or a moderator ended the owner's share. Not a penalty, so not a warning: the
     * owner learns that the spot was rejected and why, and the link opens the owner's spots, where the reason
     * is shown. A payload that breaks the contract is refused before the inbox claim, so it is dead-lettered.
     * When moderation's decision already told the owner, that notice is rewritten into this one.
     */
    public void handleParkingSpotRejectionApplied(ParkingSpotRejectionAppliedEvent event) {
        event.requireValid();
        if (!claimEvent(event.eventId(), ParkingSpotRejectionAppliedEvent.TYPE)) {
            return;
        }
        if (ERASED_OWNER_SENTINEL.equals(event.ownerUserId())) {
            return;
        }
        noticeSpotRejection(event.ownerUserId(), event.parkingSpotId(), NotificationType.SYSTEM,
                Map.of(
                        "messageKey", "spotRejected",
                        "source", event.source(),
                        "reasonCode", event.knownReasonCode(),
                        "parkingSpotId", event.parkingSpotId().toString()),
                Map.of("deeplink", "/my-spots"), true);
    }

    /**
     * The owner's share is published: it passed the AI gate or a moderator approved it. The owner learns that it
     * is live, and the link opens the spot. gamification-service pays the upload reward for the same event; its
     * points join this notice ({@link #handlePointsEarned}), so one publication is one notice. A key per
     * activation, claimed in the inbox with the notice, lets the first of the two events create it, and the
     * notice's id is derived from the activation as well, so the second finds it. When the reward came first,
     * its notice is rewritten in place into this one and keeps its points. The key expires with the inbox rows
     * and the notice does not, so a publication replayed after that finds its notice and leaves it as it is. A
     * payload that breaks the contract is refused before the inbox claim, so it is dead-lettered. The fence runs
     * before the key, so an erased owner leaves none.
     */
    public void handleParkingSpotActivated(ParkingSpotActivatedEvent event) {
        event.requireValid();
        if (!claimEvent(event.eventId(), ParkingSpotActivatedEvent.TYPE)) {
            return;
        }
        UUID ownerUserId = event.ownerUserId();
        if (ERASED_OWNER_SENTINEL.equals(ownerUserId) || !ownerFence.admitWrite(ownerUserId)) {
            return;
        }
        UUID noticeId = spotPublishedNoticeId(event.eventId());
        String parkingSpotId = event.parkingSpotId().toString();
        boolean first = claimEvent(spotPublishedNoticeKey(event.eventId()), SPOT_PUBLISHED_NOTICE);
        Optional<Notification> notice = notifications.findById(noticeId);
        if (first && notice.isEmpty()) {
            createInAppNotification(noticeId, ownerUserId, NotificationType.SYSTEM,
                    spotPublishedVariables(parkingSpotId, Map.of()), spotPublishedLink(parkingSpotId));
            return;
        }
        Map<String, String> earlier = notice
                .filter(existing -> existing.isOwnedBy(ownerUserId))
                .map(Notification::metadata)
                .orElse(null);
        if (earlier == null) {
            // No notice of this owner to join, so the publication is announced on its own.
            createInAppNotification(ownerUserId, NotificationType.SYSTEM,
                    spotPublishedVariables(parkingSpotId, Map.of()), spotPublishedLink(parkingSpotId));
            return;
        }
        if ("spotPublished".equals(earlier.get("messageKey"))) {
            // Replayed after its inbox rows expired: the owner already has this notice.
            return;
        }
        rewriteNotification(noticeId, ownerUserId, NotificationType.SYSTEM,
                spotPublishedVariables(parkingSpotId, earlier), spotPublishedLink(parkingSpotId));
    }

    /**
     * The owner's spot was never published because it could not be reviewed in time. Not a penalty, so not a
     * warning; the link opens the owner's spots, where it can be shared again.
     */
    public void handleParkingSpotReviewFailed(ParkingSpotReviewFailedEvent event) {
        if (!claimEvent(event.eventId(), ParkingSpotReviewFailedEvent.TYPE)) {
            return;
        }
        if (event.isLiveFailure()) {
            createInAppNotification(event.ownerUserId(), NotificationType.SYSTEM,
                    Map.of("messageKey", "spotReviewFailed"),
                    Map.of("deeplink", "/my-spots"));
        }
    }

    // --- Moderation action events (parkio.moderation.action) ---

    /**
     * A suspension ends every session of the user, so their devices stop receiving the user's pushes: the device
     * that is signed out cannot deactivate its own token. The user's devices register again at their next sign-in.
     * A token registered after the suspension (a late or replayed event, the user restored and signed in again)
     * belongs to a session the suspension did not end, and stays active.
     */
    public void handleUserSuspended(UserSuspendedEvent event) {
        if (!claimEvent(event.eventId(), "UserSuspended")) {
            return;
        }
        Instant now = clock.instant();
        for (DeviceToken token : deviceTokens.findActiveByUserId(event.userId())) {
            if (event.occurredAt() == null || !token.lastRegisteredAt().isAfter(event.occurredAt())) {
                token.deactivate(now);
                deviceTokens.save(token);
            }
        }
        createInAppNotification(event.userId(), NotificationType.WARNING,
                Map.of("messageKey", "accountSuspended"),
                Map.of("deeplink", "/reports"));
    }

    public void handleUserRestored(UserRestoredEvent event) {
        if (!claimEvent(event.eventId(), "UserRestored")) {
            return;
        }
        createInAppNotification(event.userId(), NotificationType.SYSTEM,
                Map.of("messageKey", "accountRestored"),
                Map.of("deeplink", "/profile"));
    }

    /**
     * Notifies the spot owner of a moderator rejection, only when the owner is known. parking-service announces
     * the same rejection once it is applied; the owner hears about it once ({@link #noticeSpotRejection}).
     */
    public void handleParkingSpotRejectedByModerator(ParkingSpotRejectedByModeratorEvent event) {
        if (!claimEvent(event.eventId(), "ParkingSpotRejectedByModerator")) {
            return;
        }
        noticeSpotRejection(event.ownerUserId(), event.parkingSpotId(), NotificationType.WARNING,
                Map.of("messageKey", "spotRejectedByModerator"),
                Map.of("deeplink", spotDeeplink(event.parkingSpotId())), false);
    }

    // --- Moderation case events (parkio.moderation.case) ---

    public void handleAppealResolved(AppealResolvedEvent event) {
        if (!claimEvent(event.eventId(), "AppealResolved")) {
            return;
        }
        String outcome = event.accepted() ? "accepted" : "rejected";
        createInAppNotification(event.userId(), NotificationType.SYSTEM,
                Map.of(
                        "messageKey", "appealResolved",
                        "outcome", outcome),
                Map.of("deeplink", "/reports"));
    }

    /**
     * Notifies the affected user when a USER-targeted case is resolved; otherwise a no-op.
     * A decision the user can appeal carries its {@code caseId}, so the apps can open the appeal
     * for that case. moderation-service decides that ({@code appealable}), with the rule its
     * appeal endpoint applies; a dismissal or a decision in the user's favour carries none.
     */
    public void handleModerationCaseResolved(ModerationCaseResolvedEvent event) {
        if (!claimEvent(event.eventId(), "ModerationCaseResolved")) {
            return;
        }
        if (ModerationCaseResolvedEvent.TARGET_TYPE_USER.equals(event.targetType()) && event.targetId() != null) {
            Map<String, String> metadata = event.caseId() != null && Boolean.TRUE.equals(event.appealable())
                    ? Map.of("deeplink", "/reports", "caseId", event.caseId().toString())
                    : Map.of("deeplink", "/reports");
            createInAppNotification(event.targetId(), NotificationType.SYSTEM,
                    Map.of("messageKey", "moderationCaseResolved"),
                    metadata);
        }
    }

    // --- Queries / commands ---

    @Transactional(readOnly = true)
    public List<Notification> getMyNotifications(UUID userId, int limit) {
        return notifications.findRecentByUserId(userId, limit);
    }

    /**
     * How many of the user's notifications are unread: every status but READ. It counts all of them, while
     * {@link #getMyNotifications} returns only the most recent, so the apps' badges do not stop at that limit.
     */
    @Transactional(readOnly = true)
    public long countMyUnread(UUID userId) {
        return notifications.countUnreadByUserId(userId);
    }

    /**
     * Marks every unread notification of the user read, in one statement: all of them, while
     * {@link #getMyNotifications} lists only the most recent, so "mark all read" brings the unread count to zero.
     * Returns how many it marked. Idempotent: once all are read, a second call marks none.
     */
    public int markAllMyNotificationsRead(UUID userId) {
        return notifications.markAllReadByUserId(userId, clock.instant());
    }

    /** Marks the caller's own notification read; another user's id is treated as not found. */
    public Notification markRead(UUID userId, UUID notificationId) {
        Notification notification = notifications.findById(notificationId)
                .filter(n -> n.isOwnedBy(userId))
                .orElseThrow(() -> new NotificationException(NotificationErrorCode.NOTIFICATION_NOT_FOUND));
        notification.markRead(clock.instant());
        return notifications.save(notification);
    }

    /**
     * Registers a device token, re-activating an existing (user, token) instead of duplicating.
     * The token is handed over: every other user's active row for it is deactivated in the same
     * transaction, so the account that used this device before stops receiving its pushes here.
     * The erasure fence runs first, so an erased user can neither register nor take a token over.
     */
    public DeviceToken registerDeviceToken(RegisterDeviceTokenCommand command) {
        if (!ownerFence.admitWrite(command.userId())) {
            throw new NotificationException(NotificationErrorCode.DEVICE_TOKEN_NOT_FOUND);
        }
        Instant now = clock.instant();
        tokenHandover.deactivateForOtherUsers(command.token(), command.userId(), now);
        DeviceToken registered = deviceTokens.findByUserIdAndToken(command.userId(), command.token())
                .map(existing -> {
                    existing.reactivate(now);
                    return deviceTokens.save(existing);
                })
                .orElseGet(() -> deviceTokens.save(
                        DeviceToken.register(command.userId(), command.token(), command.platform(), now)));
        // Over the limit, the tokens not registered again for longest go: most likely reinstalled or replaced devices.
        List<DeviceToken> others = deviceTokens.findActiveByUserId(command.userId()).stream()
                .filter(token -> !token.id().equals(registered.id()))
                .sorted(Comparator.comparing(DeviceToken::lastRegisteredAt))
                .toList();
        for (int i = 0; i < others.size() - (MAX_ACTIVE_DEVICE_TOKENS - 1); i++) {
            others.get(i).deactivate(now);
            deviceTokens.save(others.get(i));
        }
        return registered;
    }

    /** Deactivates the caller's own device token; another user's id is treated as not found. */
    public void deactivateDeviceToken(UUID userId, UUID tokenId) {
        DeviceToken token = deviceTokens.findById(tokenId)
                .filter(t -> t.isOwnedBy(userId))
                .orElseThrow(() -> new NotificationException(NotificationErrorCode.DEVICE_TOKEN_NOT_FOUND));
        token.deactivate(clock.instant());
        deviceTokens.save(token);
    }

    /**
     * The user's channel preferences. {@code pushEnabled} is the notifications switch as user-service
     * last reported it ({@link #handleNotificationsSwitchChanged}, #666).
     */
    @Transactional(readOnly = true)
    public NotificationPreference getMyPreferences(UUID userId) {
        return preferences.findByUserId(userId)
                .orElseGet(() -> NotificationPreference.createDefault(userId, clock.instant()));
    }

    /**
     * Updates the email/in-app channel preferences. Push on/off is the notifications switch in
     * user preferences ({@code PATCH /api/v1/users/me/preferences}), its one source (#666), so a
     * {@code pushEnabled} here is refused instead of creating a second on/off that could disagree.
     */
    public NotificationPreference updateMyPreferences(UUID userId, UpdatePreferencesCommand command) {
        if (command.pushEnabled() != null) {
            throw new NotificationException(NotificationErrorCode.PUSH_FOLLOWS_NOTIFICATIONS_SWITCH,
                    "Push notifications follow notificationsEnabled in PATCH /api/v1/users/me/preferences.");
        }
        if (!ownerFence.admitWrite(userId)) {
            throw new NotificationException(NotificationErrorCode.NOTIFICATION_NOT_FOUND);
        }
        Instant now = clock.instant();
        NotificationPreference preference = preferences.findByUserId(userId)
                .orElseGet(() -> NotificationPreference.createDefault(userId, now));
        preference.update(null, command.emailEnabled(), command.inAppEnabled(), now);
        return preferences.save(preference);
    }

    /**
     * Applies the user's notifications switch, which user-service owns and publishes, to the push
     * preference: the one value that gates push delivery (#666), both when a push is enqueued and
     * when the worker sends it. Events arrive in order per user (the topic is keyed by the authUserId),
     * and the latest {@code occurredAt} wins over a late or replayed one. The inbox makes a redelivery
     * a no-op, and an erased user's preferences are not recreated.
     */
    public void handleNotificationsSwitchChanged(NotificationsSwitchChangedEvent event) {
        if (event.eventId() == null || event.authUserId() == null || event.notificationsEnabled() == null
                || event.occurredAt() == null) {
            // Retried, then dead-lettered: a contract break must not read as "off" or "on".
            throw new IllegalArgumentException(NotificationsSwitchChangedEvent.TYPE
                    + " needs eventId, authUserId, notificationsEnabled and occurredAt");
        }
        if (!claimEvent(event.eventId(), NotificationsSwitchChangedEvent.TYPE)) {
            return;
        }
        UUID userId = event.authUserId();
        if (!ownerFence.admitWrite(userId)) {
            return;
        }
        Instant now = clock.instant();
        NotificationPreference preference = preferences.findByUserId(userId)
                .orElseGet(() -> NotificationPreference.createDefault(userId, now));
        if (preference.applyNotificationsSwitch(event.notificationsEnabled(), event.occurredAt(), now)) {
            preferences.save(preference);
        }
    }

    public Notification createSmartReturnPrompt(UUID userId) {
        return createInAppNotification(userId, NotificationType.SMART_RETURN_PROMPT,
                Map.of("messageKey", "smartReturnPrompt"),
                Map.of("action", "SMART_RETURN_TODAY", "deeplink", "/profile?section=smart-return"));
    }

    /**
     * Creates the "spots near home" notification once per expected return: a return check that user-service hands
     * out again, because its completion failed, finds it already sent. Without an expected return there is no key.
     */
    public Notification createSmartReturnParkingAvailable(UUID userId, String areaLabel, Instant expectedReturnAt) {
        if (expectedReturnAt != null && !claimEvent(UUID.nameUUIDFromBytes(
                ("SmartReturnAvailable|" + userId + "|" + expectedReturnAt).getBytes(StandardCharsets.UTF_8)),
                "SmartReturnAvailable")) {
            return null;
        }
        return createSmartReturnParkingAvailable(userId, areaLabel);
    }

    public Notification createSmartReturnParkingAvailable(UUID userId, String areaLabel) {
        return createInAppNotification(userId, NotificationType.SMART_RETURN_AVAILABLE,
                Map.of("messageKey", "smartReturnAvailable"),
                Map.of("action", "SMART_RETURN_MAP", "deeplink", "/map?smartReturn=1"));
    }

    /**
     * Creates an in-app (+ push) reminder for a stale ACTIVE parking session.
     * Deep-links to the map active-session chrome. Inbox dedupe prevents duplicates.
     */
    public void handleParkingSessionReminderRequested(ParkingSessionReminderRequestedEvent event) {
        if (!claimEvent(event.eventId(), "ParkingSessionReminderRequested")) {
            return;
        }
        String stage = event.stage() == null ? "" : event.stage();
        String messageKey = switch (stage) {
            case "SECOND" -> "parkingSessionReminder2";
            default -> "parkingSessionReminder1";
        };
        createInAppNotification(
                event.userId(),
                NotificationType.SYSTEM,
                Map.of(
                        "messageKey", messageKey,
                        "sessionId", event.sessionId() == null ? "" : event.sessionId().toString(),
                        "stage", stage),
                Map.of(
                        "action", "PARKING_SESSION_CONFIRM",
                        "deeplink", "/map?parkingSession=active"));
    }

    // --- Internals ---

    /**
     * One rejection reaches this service as up to three events: parking-service's applied rejection, moderation's
     * decision when it names the owner, and the legacy {@code ParkingSpotRejected}. A rejected spot stays rejected,
     * so a key per spot, claimed in the inbox with the notice, lets the first of them tell the owner and the others
     * add nothing. The notice has an id derived from the spot, so the applied rejection, which parking-service writes
     * only after it has applied moderation's decision, can find the notice that decision created and rewrite it in
     * place: same row, same read state, no second push. The fence runs first, so an erased owner leaves no key.
     * The key expires with the inbox rows and the notice does not, so a notice that is already there counts as
     * much as a claimed key: a rejection replayed after that finds it and does not insert it again.
     */
    private void noticeSpotRejection(UUID ownerUserId, UUID parkingSpotId, NotificationType type,
                                     Map<String, String> variables, Map<String, String> metadata,
                                     boolean supersedesEarlierNotice) {
        if (ownerUserId == null || !ownerFence.admitWrite(ownerUserId)) {
            return;
        }
        if (parkingSpotId == null) {
            createInAppNotification(ownerUserId, type, variables, metadata);
            return;
        }
        UUID noticeId = spotRejectionNoticeId(parkingSpotId);
        boolean first = claimEvent(spotRejectionNoticeKey(parkingSpotId), SPOT_REJECTION_NOTICE);
        Optional<Notification> notice = notifications.findById(noticeId);
        if (first && notice.isEmpty()) {
            createInAppNotification(noticeId, ownerUserId, type, variables, metadata);
            return;
        }
        if (!supersedesEarlierNotice) {
            return;
        }
        notice.filter(existing -> existing.isOwnedBy(ownerUserId))
                .filter(existing -> !variables.get("messageKey").equals(existing.metadata().get("messageKey")))
                .ifPresent(existing -> rewriteNotification(noticeId, ownerUserId, type, variables, metadata));
    }

    static UUID spotRejectionNoticeKey(UUID parkingSpotId) {
        return UUID.nameUUIDFromBytes((SPOT_REJECTION_NOTICE + "|" + parkingSpotId).getBytes(StandardCharsets.UTF_8));
    }

    /** The id of the owner's rejection notice for the spot, so a later event of the same rejection can find it. */
    static UUID spotRejectionNoticeId(UUID parkingSpotId) {
        return UUID.nameUUIDFromBytes(
                (SPOT_REJECTION_NOTICE + "|notification|" + parkingSpotId).getBytes(StandardCharsets.UTF_8));
    }

    static UUID spotPublishedNoticeKey(UUID activationEventId) {
        return UUID.nameUUIDFromBytes(
                (SPOT_PUBLISHED_NOTICE + "|" + activationEventId).getBytes(StandardCharsets.UTF_8));
    }

    /** The id of the owner's notice of the publication, so the other event of that publication can find it. */
    static UUID spotPublishedNoticeId(UUID activationEventId) {
        return UUID.nameUUIDFromBytes(
                (SPOT_PUBLISHED_NOTICE + "|notification|" + activationEventId).getBytes(StandardCharsets.UTF_8));
    }

    /** Whether the notice already says this reward: the same points, and the same total after them. */
    private static boolean saysReward(Notification notice, Map<String, String> reward) {
        Map<String, String> said = notice.metadata();
        return reward.get("points").equals(said.get("points"))
                && reward.get("totalPoints").equals(said.get("totalPoints"));
    }

    /** What the publication notice says: the spot, and the reward's points once they are known. */
    private static Map<String, String> spotPublishedVariables(String parkingSpotId, Map<String, String> reward) {
        Map<String, String> variables = new LinkedHashMap<>();
        variables.put("messageKey", "spotPublished");
        variables.put("parkingSpotId", parkingSpotId);
        for (String key : List.of("points", "totalPoints")) {
            if (reward.get(key) != null) {
                variables.put(key, reward.get(key));
            }
        }
        return variables;
    }

    private static Map<String, String> spotPublishedLink(String parkingSpotId) {
        return Map.of("deeplink", "/spots/" + parkingSpotId);
    }

    private Notification createInAppNotification(UUID userId, NotificationType type, Map<String, String> variables,
                                                Map<String, String> metadata) {
        return createInAppNotification(UUID.randomUUID(), userId, type, variables, metadata);
    }

    private record Rendered(NotificationTemplate.RenderedContent content, Map<String, String> metadata) {
    }

    private Notification createInAppNotification(UUID id, UUID userId, NotificationType type,
                                                Map<String, String> variables, Map<String, String> metadata) {
        if (!ownerFence.admitWrite(userId)) {
            return null;
        }
        Instant now = clock.instant();
        Rendered rendered = render(userId, type, variables, metadata);
        Notification notification = notifications.save(new Notification(id, userId, type, NotificationChannel.IN_APP,
                rendered.content().title(), rendered.content().body(), rendered.metadata(), NotificationStatus.SENT,
                now, null, null));
        outbox.append(NotificationCreatedEvent.of(notification, now));
        delivery.enqueuePushDelivery(notification);
        return notification;
    }

    /** Replaces what a notice says and keeps its row: no new notification event and no second push. */
    private void rewriteNotification(UUID id, UUID userId, NotificationType type, Map<String, String> variables,
                                     Map<String, String> metadata) {
        Rendered rendered = render(userId, type, variables, metadata);
        notifications.rewriteContent(id, userId, type, rendered.content().title(), rendered.content().body(),
                rendered.metadata());
    }

    private Rendered render(UUID userId, NotificationType type, Map<String, String> variables,
                            Map<String, String> metadata) {
        Map<String, String> vars = variables == null ? Map.of() : variables;
        String messageKey = resolveMessageKey(type, vars);
        NotificationLocale locale = userLocales.resolvePreferredLocale(userId);
        NotificationTemplate.RenderedContent content = LocalizedNotificationCatalog.render(messageKey, locale, vars);

        // Variables first; explicit metadata wins on colliding keys such as deeplink.
        // Always persist messageKey so clients can re-render without relying on stored locale.
        Map<String, String> storedMetadata = new LinkedHashMap<>();
        storedMetadata.putAll(vars);
        storedMetadata.put("messageKey", messageKey);
        storedMetadata.put("locale", locale.code());
        if (metadata != null && !metadata.isEmpty()) {
            storedMetadata.putAll(metadata);
        }
        return new Rendered(content, storedMetadata);
    }

    private static String resolveMessageKey(NotificationType type, Map<String, String> variables) {
        String fromVariables = variables.get("messageKey");
        if (fromVariables != null && !fromVariables.isBlank()) {
            return fromVariables;
        }
        String fromType = LocalizedNotificationCatalog.defaultMessageKey(type);
        return fromType != null ? fromType : "notification";
    }

    private boolean claimEvent(UUID eventId, String eventType) {
        return inbox.tryClaim(eventId, eventType, clock.instant());
    }

    private static String spotDeeplink(UUID parkingSpotId) {
        return parkingSpotId == null ? "/my-spots" : "/spots/" + parkingSpotId;
    }
}
