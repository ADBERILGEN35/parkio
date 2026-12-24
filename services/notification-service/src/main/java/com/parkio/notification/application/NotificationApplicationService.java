package com.parkio.notification.application;

import com.parkio.notification.application.command.RegisterDeviceTokenCommand;
import com.parkio.notification.application.command.UpdatePreferencesCommand;
import com.parkio.notification.application.event.AppealResolvedEvent;
import com.parkio.notification.application.event.ModerationCaseResolvedEvent;
import com.parkio.notification.application.event.ModerationDecisionReversedEvent;
import com.parkio.notification.application.event.NotificationsSwitchChangedEvent;
import com.parkio.notification.application.event.ParkingSpotActivatedEvent;
import com.parkio.notification.application.event.ParkingSpotClaimUndoneEvent;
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
import com.parkio.notification.application.event.UserSessionsRevokedEvent;
import com.parkio.notification.application.event.UserSuspendedEvent;
import com.parkio.notification.application.port.DeviceTokenHandover;
import com.parkio.notification.application.port.DeviceTokenRepository;
import com.parkio.notification.application.port.HeldDecisionFactRepository;
import com.parkio.notification.application.port.NotificationOwnerFence;
import com.parkio.notification.application.port.InboxEventRepository;
import com.parkio.notification.application.port.NotificationLocks;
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
import java.util.Set;
import java.util.UUID;
import java.util.stream.Stream;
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

    /** The list's size for a caller that asks for none, as installed clients do. */
    static final int DEFAULT_PAGE_SIZE = 50;

    static final int MAX_PAGE_SIZE = 100;

    /** The inbox event type of the per-spot key that lets one rejection notify its owner once. */
    static final String SPOT_REJECTION_NOTICE = "SpotRejectionNotice";

    /** The inbox event type of the per-activation key that lets one publication notify its owner once. */
    static final String SPOT_PUBLISHED_NOTICE = "SpotPublishedNotice";

    /** The inbox event type of the per-decision key that lets one decision and what it moved make one notice. */
    static final String DECISION_NOTICE = "DecisionNotice";

    /** The inbox event type of the per-change key that tells a change of the account's status once (D-B8). */
    static final String ACCOUNT_STATUS_NOTICE = "AccountStatusNotice";

    private static final String SUSPENDED = "suspended";

    private static final String RESTORED = "restored";

    /** What rendering adds to a notice's metadata besides the facts a decision's events brought. */
    private static final Set<String> RENDERED_KEYS = Set.of("messageKey", "locale", "deeplink");

    /** The id parking-service and moderation-service write in place of an erased user; nobody to tell. */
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
    private final HeldDecisionFactRepository heldFacts;
    private final NotificationLocks locks;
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
                                          HeldDecisionFactRepository heldFacts,
                                          NotificationLocks locks,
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
        this.heldFacts = heldFacts;
        this.locks = locks;
        this.clock = clock;
    }

    // --- Event handlers (called by the Kafka consumers) ---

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
                Map.of("deeplink", "/gamification"), event.occurredAt());
    }

    /**
     * Tells the user about a reward. The reward for a share belongs to that share's publication, which
     * parking-service announces as well ({@link #handleParkingSpotActivated}); the owner gets one notice for both.
     * The reward names the activation as its related event, so it finds the publication's notice and adds its
     * points to it in place: same row, same read state, no second push. A reward that overtakes its publication
     * is announced as any other reward, under the id the publication will look for. The key expires with the
     * inbox rows and the notice does not, so a notice that is already there counts as much as a claimed key, and
     * a reward replayed after that finds its points in the notice and adds nothing. Points an accepted appeal gives
     * back are no notice of their own: they join the appeal's ({@link #handleAppealResolved}, D-B8, C16).
     */
    public void handlePointsEarned(PointsEarnedEvent event) {
        if (!claimEvent(event.eventId(), "PointsEarned")) {
            return;
        }
        if (event.isRefund()) {
            if (event.relatedEventId() != null) {
                noticeDecision(event.relatedEventId(), event.userId(), DecisionNotice.APPEAL,
                        Map.of("points", Long.toString(event.points())), true, event.occurredAt());
            }
            return;
        }
        UUID userId = event.userId();
        Map<String, String> reward = Map.of(
                "messageKey", "pointEarned",
                "points", Long.toString(event.points()),
                "totalPoints", Long.toString(event.totalPoints()));
        Map<String, String> link = Map.of("deeplink", "/gamification");
        if (!event.isUploadReward()) {
            createInAppNotification(userId, NotificationType.POINT_EARNED, reward, link, event.occurredAt());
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
            createInAppNotification(noticeId, userId, NotificationType.POINT_EARNED, reward, link,
                    event.occurredAt());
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
            createInAppNotification(userId, NotificationType.POINT_EARNED, reward, link, event.occurredAt());
            return;
        }
        rewriteNotification(noticeId, userId, NotificationType.SYSTEM,
                spotPublishedVariables(parkingSpotId, reward), spotPublishedLink(parkingSpotId), event.occurredAt());
    }

    /**
     * Points taken from the user. A moderator's penalty joins the notice of the decision that caused it, which
     * gamification-service names as the related event: the spot's applied rejection, or the case's decision about
     * the account (D-B8). The reward of an undone claim, taken back, joins the spot owner's notice of the undo and
     * is told to nobody else: the claimer undid the claim. Taken back before the undo arrives, it is held until the
     * undo's notice is created (C16). Any other deduction is a notice of its own.
     */
    public void handlePointsDeducted(PointsDeductedEvent event) {
        if (!claimEvent(event.eventId(), "PointsDeducted")) {
            return;
        }
        UUID related = event.relatedEventId();
        Map<String, String> cost = Map.of("points", Long.toString(event.points()));
        if (event.isRefund()) {
            if (related != null && PointsDeductedEvent.SOURCE_PARKING_CLAIMED.equals(event.sourceType())) {
                noticeDecision(related, event.userId(), DecisionNotice.CLAIM_UNDONE, cost, false,
                        event.occurredAt());
            }
            return;
        }
        if (related != null && PointsDeductedEvent.SOURCE_PENALTY_ILLEGAL_RISK.equals(event.sourceType())) {
            noticeDecision(related, event.userId(), DecisionNotice.SPOT_REJECTION, cost, true, event.occurredAt());
            return;
        }
        if (related != null && PointsDeductedEvent.ACCOUNT_PENALTY_SOURCES.contains(event.sourceType())) {
            noticeDecision(related, event.userId(), DecisionNotice.ACCOUNT_DECISION, cost, true, event.occurredAt());
            return;
        }
        createInAppNotification(event.userId(), NotificationType.WARNING,
                Map.of(
                        "messageKey", "pointsDeducted",
                        "points", Long.toString(event.points())),
                Map.of("deeplink", "/reports"), event.occurredAt());
    }

    /**
     * A trust score change. A moderator's penalty joins the notice of its decision, as its points do
     * ({@link #handlePointsDeducted}); trust an accepted appeal gives back joins the appeal's notice; the owner's
     * trust taken back with an undone claim joins the owner's notice of the undo. Any other refund is no notice
     * (C16); any other change is a notice of its own.
     */
    public void handleTrustScoreUpdated(TrustScoreUpdatedEvent event) {
        if (!claimEvent(event.eventId(), "TrustScoreUpdated")) {
            return;
        }
        boolean increased = event.increased();
        UUID related = event.relatedEventId();
        Map<String, String> change = Map.of(
                "previousScore", Integer.toString(event.previousScore()),
                "newScore", Integer.toString(event.newScore()));
        if (event.isRefund()) {
            // The rule given back names the decision first: a claim's gain goes back with its undo, a penalty's
            // loss with its accepted appeal.
            if (related != null && TrustScoreUpdatedEvent.REASON_SPOT_CLAIMED_OWNER.equals(event.reason())) {
                noticeDecision(related, event.userId(), DecisionNotice.CLAIM_UNDONE, change, true,
                        event.occurredAt());
            } else if (related != null && increased) {
                noticeDecision(related, event.userId(), DecisionNotice.APPEAL, change, true, event.occurredAt());
            }
            return;
        }
        if (related != null && !increased
                && TrustScoreUpdatedEvent.REASON_SPOT_REJECTED_OWNER.equals(event.reason())) {
            noticeDecision(related, event.userId(), DecisionNotice.SPOT_REJECTION, change, true, event.occurredAt());
            return;
        }
        if (related != null && !increased
                && TrustScoreUpdatedEvent.REASON_MODERATION_PENALTY.equals(event.reason())) {
            noticeDecision(related, event.userId(), DecisionNotice.ACCOUNT_DECISION, change, true,
                    event.occurredAt());
            return;
        }
        // Good news is filed with the other score gains, so the clients neither warn nor list it under moderation.
        createInAppNotification(event.userId(), increased ? NotificationType.POINT_EARNED : NotificationType.WARNING,
                Map.of(
                        "messageKey", increased ? "trustIncreased" : "trustChanged",
                        "previousScore", Integer.toString(event.previousScore()),
                        "newScore", Integer.toString(event.newScore()),
                        "direction", increased ? "increased" : "decreased"),
                Map.of("deeplink", "/profile"), event.occurredAt());
    }

    public void handleParkingSpotRejected(ParkingSpotRejectedEvent event) {
        if (!claimEvent(event.eventId(), "ParkingSpotRejected")) {
            return;
        }
        noticeSpotRejection(event.ownerUserId(), event.parkingSpotId(), NotificationType.WARNING,
                Map.of("messageKey", "spotRejectedIllegal"),
                Map.of("deeplink", spotDeeplink(event.parkingSpotId())), false, event.occurredAt());
    }

    /**
     * A rejection by the AI gate or a moderator ended the owner's share: the owner learns that the spot was
     * rejected and why, and the link opens the owner's spots, where the reason is shown. It is the owner's one
     * notice of the rejection (D-B8): moderation's decision itself tells nothing
     * ({@link #handleParkingSpotRejectedByModerator}), and the points and trust a moderator's rejection of a
     * published share costs join it whichever comes first, which makes it a warning that names them. Nothing
     * charged, nothing named (C17). A rejection that reached the share after it had ended says so (C5). A notice
     * an earlier image wrote for the spot is rewritten in place instead of adding a second one. A payload that
     * breaks the contract is refused before the inbox claim, so it is dead-lettered.
     */
    public void handleParkingSpotRejectionApplied(ParkingSpotRejectionAppliedEvent event) {
        event.requireValid();
        if (!claimEvent(event.eventId(), ParkingSpotRejectionAppliedEvent.TYPE)) {
            return;
        }
        UUID ownerUserId = event.ownerUserId();
        if (ERASED_OWNER_SENTINEL.equals(ownerUserId) || !ownerFence.admitWrite(ownerUserId)) {
            return;
        }
        UUID parkingSpotId = event.parkingSpotId();
        // The per-spot key keeps the legacy ParkingSpotRejected of the same spot from adding a second notice.
        claimEvent(spotRejectionNoticeKey(parkingSpotId), SPOT_REJECTION_NOTICE);
        Map<String, String> rejection = new LinkedHashMap<>();
        rejection.put("source", event.source());
        rejection.put("reasonCode", event.knownReasonCode());
        rejection.put("parkingSpotId", parkingSpotId.toString());
        if (event.isAppliedAfterEnd()) {
            rejection.put("appliedAfterEnd", "true");
        }
        if (event.isOfPublishedSpot()) {
            rejection.put("wasPublished", "true");
        }
        UUID earlier = spotRejectionNoticeId(parkingSpotId);
        UUID noticeId = notifications.findByIdForUpdate(earlier).filter(n -> n.isOwnedBy(ownerUserId)).isPresent()
                ? earlier
                : decisionNoticeId(event.eventId());
        foldIntoNotice(noticeId, event.eventId(), ownerUserId, DecisionNotice.SPOT_REJECTION, rejection, true,
                event.occurredAt());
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
                    spotPublishedVariables(parkingSpotId, Map.of()), spotPublishedLink(parkingSpotId),
                    event.occurredAt());
            return;
        }
        Map<String, String> earlier = notice
                .filter(existing -> existing.isOwnedBy(ownerUserId))
                .map(Notification::metadata)
                .orElse(null);
        if (earlier == null) {
            // No notice of this owner to join, so the publication is announced on its own.
            createInAppNotification(ownerUserId, NotificationType.SYSTEM,
                    spotPublishedVariables(parkingSpotId, Map.of()), spotPublishedLink(parkingSpotId),
                    event.occurredAt());
            return;
        }
        if ("spotPublished".equals(earlier.get("messageKey"))) {
            // Replayed after its inbox rows expired: the owner already has this notice.
            return;
        }
        rewriteNotification(noticeId, ownerUserId, NotificationType.SYSTEM,
                spotPublishedVariables(parkingSpotId, earlier), spotPublishedLink(parkingSpotId),
                event.occurredAt());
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
                    Map.of("deeplink", "/my-spots"), event.occurredAt());
        }
    }

    // --- Moderation action events (parkio.moderation.action) ---

    /**
     * A suspension ends every session of the user, so their devices stop receiving the user's pushes: the device
     * that is signed out cannot deactivate its own token. The user's devices register again at their next sign-in.
     * A token registered after the suspension (a late or replayed event, the user restored and signed in again)
     * belongs to a session the suspension did not end, and stays active. The user is told once (D-B8): a
     * moderator's suspension by its case's decision ({@link #handleModerationCaseResolved}), the admin panel's by
     * this event, with the case moderation-service records for it when auth-service names one (C3). auth-service's
     * re-emission of an old suspension ends the sessions as well and is no news. So is any suspension the user's
     * notices about the account's status already tell ({@link #claimStatusChange}): a re-emission under an id this
     * service does not derive, or the event replayed after its inbox row expired.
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
        if (!event.announcesItself()
                || !claimStatusChange(event.userId(), SUSPENDED, event.eventId(), event.occurredAt())) {
            return;
        }
        UUID caseId = event.announcedCaseId();
        createInAppNotification(event.userId(), NotificationType.WARNING,
                Map.of("messageKey", "accountSuspended"),
                caseId == null
                        ? Map.of("deeplink", "/reports")
                        : Map.of("deeplink", "/reports", "caseId", caseId.toString()),
                event.occurredAt());
    }

    /**
     * Whether a notice that the account became {@code status} at {@code occurredAt} may be created (D-B8): the
     * account's status is told once per change of the told status. Not when the user's account-status notice next to
     * that time, before it or after it, already says it, whichever source told it: {@code UserSuspended} or
     * {@code UserRestored}, a moderator's suspension or restore decision, an accepted appeal that restored the
     * account. The time decides and not the order of arrival, because the notices stand in the list by their time: a
     * suspension handled only after the restoration that ended it is told below that restoration, and the next real
     * suspension is news again. A moderator's restore sends its decision and, since #993 (D-A5), a
     * {@code UserRestored} without a case, on different partitions, so either can come first and two threads can tell
     * the same change at once: the user's status changes wait for each other
     * ({@link NotificationLocks#lockAccountStatus}), so the second reads the first's notice and tells nothing. Each
     * change also claims an inbox key derived from the change and the notice it follows, or, with no status notice
     * before it, from its own event. The event's id there is defence in depth: nothing removes the newest status
     * notice of a user who is not erased (the retention keeps it), but if it were ever missing while the inbox still
     * held the key, one key for every first change would silence the next (review of #987). The fence runs before the
     * lock and the key, so an erased user leaves none.
     */
    private boolean claimStatusChange(UUID userId, String status, UUID sourceEventId, Instant occurredAt) {
        if (userId == null || ERASED_OWNER_SENTINEL.equals(userId) || !ownerFence.admitWrite(userId)) {
            return false;
        }
        locks.lockAccountStatus(userId);
        Instant at = noticeTime(occurredAt);
        Optional<Notification> before = notifications.findLastAccountStatusNoticeUntil(userId, at);
        Optional<Notification> after = notifications.findFirstAccountStatusNoticeAfter(userId, at);
        if (Stream.concat(before.stream(), after.stream()).anyMatch(notice -> status.equals(toldStatus(notice)))) {
            return false;
        }
        String change = ACCOUNT_STATUS_NOTICE + "|" + userId + "|" + status + "|after|"
                + before.map(notice -> notice.id().toString()).orElse("none|" + sourceEventId);
        return claimEvent(UUID.nameUUIDFromBytes(change.getBytes(StandardCharsets.UTF_8)), ACCOUNT_STATUS_NOTICE);
    }

    /** What an account-status notice says: suspended, or restored (a restore, or an appeal that restored it). */
    private static String toldStatus(Notification notice) {
        return "accountSuspended".equals(notice.metadata().get("messageKey")) ? SUSPENDED : RESTORED;
    }

    /**
     * The admin panel's restoration is told here, and since #993 (D-A5) a moderator's restore too, which sends no
     * case: whichever of it and the restore decision comes first tells the change ({@link #claimStatusChange}).
     * moderation-service's restore with a case belongs to an accepted appeal, whose notice tells it (D-B8).
     */
    public void handleUserRestored(UserRestoredEvent event) {
        if (!claimEvent(event.eventId(), "UserRestored")) {
            return;
        }
        if (!event.announcesItself()
                || !claimStatusChange(event.userId(), RESTORED, event.eventId(), event.occurredAt())) {
            return;
        }
        createInAppNotification(event.userId(), NotificationType.SYSTEM,
                Map.of("messageKey", "accountRestored"),
                Map.of("deeplink", "/profile"), event.occurredAt());
    }

    /**
     * moderation-service's rejection of a spot tells the owner nothing itself (D-B8): parking-service's applied
     * rejection follows it with the owner and the reason, and is the owner's one notice
     * ({@link #handleParkingSpotRejectionApplied}). A review-queue decision names no owner anyway.
     */
    public void handleParkingSpotRejectedByModerator(ParkingSpotRejectedByModeratorEvent event) {
        claimEvent(event.eventId(), "ParkingSpotRejectedByModerator");
    }

    /**
     * An accepted appeal reversed its decision. It joins the appeal's notice ({@link #handleAppealResolved}) and
     * says whether the decision was a suspension; whether the account was restored is moderation-service's
     * {@code AppealResolved} to say (C3 amendment "Appeal outcome"), since the {@code UserRestored} beside it tells
     * nothing itself. gamification-service names this event as the related event of what it gives back, which joins
     * the same notice.
     */
    public void handleModerationDecisionReversed(ModerationDecisionReversedEvent event) {
        if (!claimEvent(event.eventId(), ModerationDecisionReversedEvent.TYPE)) {
            return;
        }
        Map<String, String> reversal = new LinkedHashMap<>();
        reversal.put("outcome", "accepted");
        if (ModerationDecisionReversedEvent.ACTION_SUSPEND_USER.equals(event.resolutionAction())) {
            reversal.put(DecisionNotice.SUSPENSION_REVERSED, "true");
        }
        noticeDecision(event.eventId(), event.userId(), DecisionNotice.APPEAL, reversal, true, event.occurredAt());
    }

    /**
     * The claimer took back a claim of the owner's spot, so the spot is listed again (C6). The owner is told once,
     * and what the claim had earned the owner, which gamification-service takes back naming this event, joins that
     * notice whichever comes first (C16). The claimer is told nothing: the undo is the claimer's own act.
     */
    public void handleParkingSpotClaimUndone(ParkingSpotClaimUndoneEvent event) {
        if (!claimEvent(event.eventId(), ParkingSpotClaimUndoneEvent.TYPE)) {
            return;
        }
        if (event.spotId() == null) {
            return;
        }
        noticeDecision(event.eventId(), event.ownerUserId(), DecisionNotice.CLAIM_UNDONE,
                Map.of("parkingSpotId", event.spotId().toString()), true, event.occurredAt());
    }

    // --- Auth user events (parkio.auth.user) ---

    /**
     * Sessions of the user ended (C23, MAUTH-12), so the devices they ran on stop receiving the user's pushes: a
     * device whose session ended cannot deactivate its own token. With no session named, every session that existed
     * at {@code occurredAt} ended, so each active token registered until then goes, with a session or without; a
     * device that signed in again and registered after it keeps its token. With one session named, the tokens last
     * registered from it go; a token registered without a session cannot be attributed and stays until the next
     * "every session" event or its next registration. Once per event, and no notification: the user ended the
     * sessions, or is told by whoever did.
     */
    public void handleUserSessionsRevoked(UserSessionsRevokedEvent event) {
        if (!claimEvent(event.eventId(), UserSessionsRevokedEvent.TYPE) || event.userId() == null) {
            return;
        }
        Instant now = clock.instant();
        UUID endedSessionId = event.endedSessionId();
        for (DeviceToken token : deviceTokens.findActiveByUserId(event.userId())) {
            boolean ended = endedSessionId == null
                    ? event.occurredAt() == null || !token.lastRegisteredAt().isAfter(event.occurredAt())
                    : endedSessionId.equals(token.sessionId());
            if (ended) {
                token.deactivate(now);
                deviceTokens.save(token);
            }
        }
    }

    // --- Moderation case events (parkio.moderation.case) ---

    /**
     * The appellant learns the appeal's outcome. An accepted appeal reverses its decision: moderation-service's
     * {@code ModerationDecisionReversed}, whose id it derives from the appeal, and what gamification-service gives
     * back with it join this notice, whichever comes first (D-B8). Whether the account was restored is what
     * moderation-service decided ({@code accountRestored}, C3 amendment "Appeal outcome", D-A5): a restored account
     * counts for the account's status, an appeal that lifted nothing does not. From an older moderation-service
     * image, without the field, a reversed suspension says restored, as before.
     */
    public void handleAppealResolved(AppealResolvedEvent event) {
        if (!claimEvent(event.eventId(), "AppealResolved")) {
            return;
        }
        Map<String, String> outcome = new LinkedHashMap<>();
        outcome.put("outcome", event.accepted() ? "accepted" : "rejected");
        if (event.accepted()) {
            if (event.accountRestored() != null) {
                outcome.put(DecisionNotice.ACCOUNT_RESTORED, event.accountRestored().toString());
            } else {
                outcome.put(DecisionNotice.RESTORED_IF_SUSPENSION, "true");
            }
        }
        if (event.appealId() == null) {
            announce(event.userId(), DecisionNotice.APPEAL, outcome, event.occurredAt());
            return;
        }
        noticeDecision(ModerationDecisionReversedEvent.eventIdFor(event.appealId()), event.userId(),
                DecisionNotice.APPEAL, outcome, true, event.occurredAt());
    }

    /**
     * Tells the user about a decision on a case about their account (D-B8): nothing for a dismissal; a suspension
     * or a restoration as such; a penalty with the points or trust it took, which gamification-service names this
     * event for and which join this notice whichever comes first. A decision the user can appeal carries its
     * {@code caseId}, so the apps can open the appeal for that case: moderation-service decides that
     * ({@code appealable}) with the rule its appeal endpoint applies. A decision on a spot is told by
     * parking-service's events. A restore is not told when the account's status notices already say so, such as the
     * one of the {@code UserRestored} a moderator's restore sends beside it ({@link #claimStatusChange}).
     */
    public void handleModerationCaseResolved(ModerationCaseResolvedEvent event) {
        if (!claimEvent(event.eventId(), "ModerationCaseResolved")) {
            return;
        }
        if (!ModerationCaseResolvedEvent.TARGET_TYPE_USER.equals(event.targetType()) || event.targetId() == null
                || ModerationCaseResolvedEvent.ACTION_APPROVE.equals(event.action())) {
            return;
        }
        Map<String, String> decision = new LinkedHashMap<>();
        if (event.action() != null) {
            decision.put("action", event.action());
        }
        if (event.caseId() != null && Boolean.TRUE.equals(event.appealable())) {
            decision.put("caseId", event.caseId().toString());
        }
        if (ModerationCaseResolvedEvent.ACTION_RESTORE_USER.equals(event.action())
                && !claimStatusChange(event.targetId(), RESTORED, event.eventId(), event.occurredAt())) {
            return;
        }
        noticeDecision(event.eventId(), event.targetId(), DecisionNotice.ACCOUNT_DECISION, decision, true,
                event.occurredAt());
    }

    // --- Queries / commands ---

    /**
     * The user's notifications, newest first: the most recent ones, or with {@code before} the ones right after that
     * position. A {@code limit} out of range is brought into it; without one a page has {@link #DEFAULT_PAGE_SIZE}.
     */
    @Transactional(readOnly = true)
    public List<Notification> getMyNotifications(UUID userId, NotificationCursor before, Integer limit) {
        int size = limit == null ? DEFAULT_PAGE_SIZE : Math.min(Math.max(1, limit), MAX_PAGE_SIZE);
        return before == null
                ? notifications.findRecentByUserId(userId, size)
                : notifications.findByUserIdBefore(userId, before, size);
    }

    /**
     * How many of the user's notifications are unread: every status but READ. It counts all of them, while
     * {@link #getMyNotifications} returns one page, so the apps' badges do not stop at what a list has loaded.
     */
    @Transactional(readOnly = true)
    public long countMyUnread(UUID userId) {
        return notifications.countUnreadByUserId(userId);
    }

    /**
     * Marks every unread notification of the user read, in one statement: all of them, while
     * {@link #getMyNotifications} lists one page, so "mark all read" brings the unread count to zero.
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
                    existing.recordSession(command.sessionId());
                    return deviceTokens.save(existing);
                })
                .orElseGet(() -> {
                    DeviceToken created = DeviceToken.register(command.userId(), command.token(), command.platform(),
                            now);
                    created.recordSession(command.sessionId());
                    return deviceTokens.save(created);
                });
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
     * Nothing here is settable any more. Push on/off is the notifications switch in user preferences
     * ({@code PATCH /api/v1/users/me/preferences}), its one source (#666), so a {@code pushEnabled} here is refused
     * instead of creating a second on/off that could disagree. {@code emailEnabled} and {@code inAppEnabled} are
     * accepted for installed clients and change nothing (NOTIF-12, D-H6): there is no e-mail channel, and the in-app
     * list is never off.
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
                Map.of("action", "SMART_RETURN_TODAY", "deeplink", "/profile?section=smart-return"),
                clock.instant());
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
                Map.of("action", "SMART_RETURN_MAP", "deeplink", "/map?smartReturn=1"),
                clock.instant());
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
                        "deeplink", "/map?parkingSession=active"),
                event.occurredAt());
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
                                     boolean supersedesEarlierNotice, Instant occurredAt) {
        if (ownerUserId == null || !ownerFence.admitWrite(ownerUserId)) {
            return;
        }
        if (parkingSpotId == null) {
            createInAppNotification(ownerUserId, type, variables, metadata, occurredAt);
            return;
        }
        UUID noticeId = spotRejectionNoticeId(parkingSpotId);
        boolean first = claimEvent(spotRejectionNoticeKey(parkingSpotId), SPOT_REJECTION_NOTICE);
        Optional<Notification> notice = notifications.findById(noticeId);
        if (first && notice.isEmpty()) {
            createInAppNotification(noticeId, ownerUserId, type, variables, metadata, occurredAt);
            return;
        }
        if (!supersedesEarlierNotice) {
            return;
        }
        notice.filter(existing -> existing.isOwnedBy(ownerUserId))
                .filter(existing -> !variables.get("messageKey").equals(existing.metadata().get("messageKey")))
                .ifPresent(existing -> rewriteNotification(noticeId, ownerUserId, type, variables, metadata,
                        occurredAt));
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

    /**
     * One decision is one notice (D-B8). A decision reaches this service as several events: the decision and the
     * points and trust it moved, which gamification-service sends naming the decision's event as their related
     * event, on other topics and in no fixed order. The notice's id is derived from the decision, so whichever of
     * them comes first creates it and the others add what they say to it in place: same row, same read state, no
     * second push. An event that may not tell anything alone ({@code mayCreate} false) adds to a notice that is
     * there; before the notice exists, what it says is held (C16), and the event that creates the notice folds in
     * what was held for that user. Every event of the decision waits for the others' commits on a lock per decision
     * ({@link NotificationLocks#lockDecision}) before it reads the notice or the held facts, so no event's facts are
     * lost to another's, whichever of them commits first: a fact held is seen by the event that creates the notice,
     * and a notice created is seen by the event that would hold (review of #987; the key per decision claimed in the
     * inbox made only a concurrent first event wait). An event that adds nothing new, such as one replayed after its
     * inbox rows expired, leaves the notice as it is.
     * The fence runs before the key, so an erased user leaves none.
     */
    private void noticeDecision(UUID decisionId, UUID userId, DecisionNotice kind, Map<String, String> facts,
                                boolean mayCreate, Instant occurredAt) {
        if (userId == null || ERASED_OWNER_SENTINEL.equals(userId) || !ownerFence.admitWrite(userId)) {
            return;
        }
        foldIntoNotice(decisionNoticeId(decisionId), decisionId, userId, kind, facts, mayCreate, occurredAt);
    }

    private void foldIntoNotice(UUID noticeId, UUID decisionId, UUID userId, DecisionNotice kind,
                                Map<String, String> facts, boolean mayCreate, Instant occurredAt) {
        claimEvent(decisionNoticeKey(decisionId), DECISION_NOTICE);
        locks.lockDecision(decisionId);
        Optional<Notification> notice = notifications.findByIdForUpdate(noticeId);
        if (notice.isEmpty()) {
            if (mayCreate) {
                Map<String, String> known = new LinkedHashMap<>(heldFacts.release(decisionId, userId));
                known.putAll(facts);
                DecisionNotice.Content content = kind.compose(known);
                createInAppNotification(noticeId, userId, content.type(), content.variables(), content.metadata(),
                        occurredAt);
            } else {
                // Not told alone, and no notice to join yet: held until an event of the decision creates it. Who may
                // be told is known only then (the owner's and the claimer's points taken back look alike).
                heldFacts.hold(decisionId, userId, facts, clock.instant());
            }
            return;
        }
        if (!notice.get().isOwnedBy(userId)) {
            // Another user's notice of the decision, such as the owner's of a claim whose claimer's reward was taken
            // back: what this user may be told is told on its own.
            if (mayCreate) {
                announce(userId, kind, facts, occurredAt);
            }
            return;
        }
        Map<String, String> said = notice.get().metadata();
        if (facts.entrySet().stream().allMatch(fact -> fact.getValue().equals(said.get(fact.getKey())))) {
            return;
        }
        Map<String, String> known = new LinkedHashMap<>(said);
        known.keySet().removeAll(RENDERED_KEYS);
        known.putAll(facts);
        DecisionNotice.Content content = kind.compose(known);
        rewriteNotification(noticeId, userId, content.type(), content.variables(), content.metadata(), occurredAt);
    }

    /** A notice of a decision that has no notice to join. */
    private void announce(UUID userId, DecisionNotice kind, Map<String, String> facts, Instant occurredAt) {
        DecisionNotice.Content content = kind.compose(facts);
        createInAppNotification(userId, content.type(), content.variables(), content.metadata(), occurredAt);
    }

    static UUID decisionNoticeKey(UUID decisionId) {
        return UUID.nameUUIDFromBytes((DECISION_NOTICE + "|" + decisionId).getBytes(StandardCharsets.UTF_8));
    }

    /** The id of the notice of the decision, so each event of that decision can find it. */
    static UUID decisionNoticeId(UUID decisionId) {
        return UUID.nameUUIDFromBytes(
                (DECISION_NOTICE + "|notification|" + decisionId).getBytes(StandardCharsets.UTF_8));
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

    /**
     * The time a notice carries: its event's, so a notice handled late stands where it belongs in the list, says how
     * old it is, and is not pushed once it is older than the push limit ({@link NotificationDeliveryService}). An
     * event without a time (auth-service sends the epoch for one it does not know), or from a producer whose clock
     * is ahead, is told as of now.
     */
    private Instant noticeTime(Instant occurredAt) {
        Instant now = clock.instant();
        boolean unknown = occurredAt == null || !occurredAt.isAfter(Instant.EPOCH);
        return unknown || occurredAt.isAfter(now) ? now : occurredAt;
    }

    private Notification createInAppNotification(UUID userId, NotificationType type, Map<String, String> variables,
                                                Map<String, String> metadata, Instant occurredAt) {
        return createInAppNotification(UUID.randomUUID(), userId, type, variables, metadata, occurredAt);
    }

    private record Rendered(NotificationTemplate.RenderedContent content, Map<String, String> metadata) {
    }

    private Notification createInAppNotification(UUID id, UUID userId, NotificationType type,
                                                Map<String, String> variables, Map<String, String> metadata,
                                                Instant occurredAt) {
        // The sentinel stands for erased users (D-P7): moderation-service names it where an appeal's or a case's
        // user was erased, and nobody is behind it.
        if (ERASED_OWNER_SENTINEL.equals(userId) || !ownerFence.admitWrite(userId)) {
            return null;
        }
        Rendered rendered = render(userId, type, variables, metadata);
        Notification notification = notifications.save(new Notification(id, userId, type, NotificationChannel.IN_APP,
                rendered.content().title(), rendered.content().body(), rendered.metadata(), NotificationStatus.SENT,
                noticeTime(occurredAt), null, null));
        // Its own event says when the notice was written: analytics-service counts the notices of a day by it.
        outbox.append(NotificationCreatedEvent.of(notification, clock.instant()));
        delivery.enqueuePushDelivery(notification);
        return notification;
    }

    /**
     * Replaces what a notice says and keeps its row: no new notification event and no second push. The notice of
     * several events has the time of the earliest, whichever of them is handled first.
     */
    private void rewriteNotification(UUID id, UUID userId, NotificationType type, Map<String, String> variables,
                                     Map<String, String> metadata, Instant occurredAt) {
        Rendered rendered = render(userId, type, variables, metadata);
        notifications.rewriteContent(id, userId, type, rendered.content().title(), rendered.content().body(),
                rendered.metadata(), noticeTime(occurredAt));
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
