package com.parkio.notification.application;

import com.parkio.notification.application.port.NotificationOwnerFence;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.parkio.notification.application.command.RegisterDeviceTokenCommand;
import com.parkio.notification.application.command.UpdatePreferencesCommand;
import com.parkio.notification.application.event.ModerationCaseResolvedEvent;
import com.parkio.notification.application.event.NotificationsSwitchChangedEvent;
import com.parkio.notification.application.event.ParkingSpotActivatedEvent;
import com.parkio.notification.application.event.ParkingSpotRejectedByModeratorEvent;
import com.parkio.notification.application.event.ParkingSessionReminderRequestedEvent;
import com.parkio.notification.application.event.ParkingSpotRejectedEvent;
import com.parkio.notification.application.event.ParkingSpotRejectionAppliedEvent;
import com.parkio.notification.application.event.ParkingSpotReviewFailedEvent;
import com.parkio.notification.application.event.PointsEarnedEvent;
import com.parkio.notification.application.event.TrustScoreUpdatedEvent;
import com.parkio.notification.application.event.UserLevelChangedEvent;
import com.parkio.notification.application.event.UserRestoredEvent;
import com.parkio.notification.application.event.UserSuspendedEvent;
import com.parkio.notification.application.port.DeviceTokenHandover;
import com.parkio.notification.application.port.DeviceTokenRepository;
import com.parkio.notification.application.port.InboxEventRepository;
import com.parkio.notification.application.port.NotificationDeliveryAttemptRepository;
import com.parkio.notification.application.port.NotificationPreferenceRepository;
import com.parkio.notification.application.port.NotificationRepository;
import com.parkio.notification.application.port.OutboxEventAppender;
import com.parkio.notification.application.port.PushMessage;
import com.parkio.notification.application.port.PushSendResult;
import com.parkio.notification.application.port.UserLocalePort;
import com.parkio.notification.domain.DeliveryStatus;
import com.parkio.notification.domain.DevicePlatform;
import com.parkio.notification.domain.DeviceToken;
import com.parkio.notification.domain.Notification;
import com.parkio.notification.domain.NotificationChannel;
import com.parkio.notification.domain.NotificationDeliveryAttempt;
import com.parkio.notification.domain.NotificationLocale;
import com.parkio.notification.domain.NotificationPreference;
import com.parkio.notification.domain.NotificationStatus;
import com.parkio.notification.domain.NotificationType;
import com.parkio.notification.domain.event.NotificationCreatedEvent;
import com.parkio.notification.domain.exception.NotificationErrorCode;
import com.parkio.notification.domain.exception.NotificationException;
import com.parkio.notification.infrastructure.delivery.PushDeliveryWorker;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.transaction.support.TransactionOperations;

/**
 * Behavioural unit tests for {@link NotificationApplicationService} using in-memory
 * fake ports — no Spring, no DB. Default locale is product default ({@code tr}).
 */
class NotificationApplicationServiceTest {

    private static final Instant NOW = Instant.parse("2026-06-07T12:00:00Z");
    private static final String SHARED_DEVICE_TOKEN = "ExponentPushToken[shared-device]";

    private final Clock clock = Clock.fixed(NOW, ZoneOffset.UTC);
    private FakeNotificationRepository notifications;
    private FakeDeviceTokenRepository deviceTokens;
    private FakePreferenceRepository preferences;
    private FakeInboxRepository inbox;
    private FakeOutbox outbox;
    private FakeDeliveryAttemptRepository deliveryAttempts;
    private FakeUserLocalePort userLocales;
    private FakeOwnerFence ownerFence;
    private NotificationApplicationService service;

    @BeforeEach
    void setUp() {
        notifications = new FakeNotificationRepository();
        deviceTokens = new FakeDeviceTokenRepository();
        preferences = new FakePreferenceRepository();
        inbox = new FakeInboxRepository();
        outbox = new FakeOutbox();
        deliveryAttempts = new FakeDeliveryAttemptRepository();
        userLocales = new FakeUserLocalePort();
        ownerFence = new FakeOwnerFence();
        NotificationDeliveryService delivery =
                new NotificationDeliveryService(preferences, deviceTokens, deliveryAttempts, clock, true);
        service = new NotificationApplicationService(notifications, deviceTokens, deviceTokens, preferences,
                inbox, outbox, delivery, userLocales, ownerFence, clock);
    }

    /** user-service's event for the notifications switch (#666). */
    private void notificationsSwitch(UUID user, boolean enabled, Instant changedAt) {
        service.handleNotificationsSwitchChanged(
                new NotificationsSwitchChangedEvent(UUID.randomUUID(), user, enabled, changedAt));
    }

    /**
     * #666: the app's notifications switch stops every push, Smart Return included, and turning
     * it back on restores them. The in-app notifications are still created.
     */
    @Test
    void notificationsSwitchStopsEveryPushAndTurningItOnRestoresThem() {
        UUID user = UUID.randomUUID();
        service.registerDeviceToken(new RegisterDeviceTokenCommand(user, "token-abc", DevicePlatform.ANDROID));
        notificationsSwitch(user, false, NOW);

        service.handleUserRestored(new UserRestoredEvent(
                UUID.randomUUID(), UUID.randomUUID(), user, UUID.randomUUID(), NOW));
        service.handlePointsEarned(new PointsEarnedEvent(
                UUID.randomUUID(), user, 5, "PARKING_VERIFIED", 25, null, NOW));
        service.handleParkingSpotRejected(new ParkingSpotRejectedEvent(
                UUID.randomUUID(), UUID.randomUUID(), user, UUID.randomUUID(), "ILLEGAL_OR_RISKY", NOW));
        service.handleParkingSessionReminderRequested(new ParkingSessionReminderRequestedEvent(
                UUID.randomUUID(), UUID.randomUUID(), user, "FIRST", NOW, NOW, NOW));
        service.createSmartReturnPrompt(user);
        service.createSmartReturnParkingAvailable(user, "Ev");

        assertThat(notifications.findRecentByUserId(user, 10)).hasSize(6);
        assertThat(deliveryAttempts.byId).isEmpty();

        notificationsSwitch(user, true, NOW.plusSeconds(60));
        service.createSmartReturnPrompt(user);

        assertThat(deliveryAttempts.byId.values()).singleElement().satisfies(a -> {
            assertThat(a.status()).isEqualTo(DeliveryStatus.PENDING);
            assertThat(a.userId()).isEqualTo(user);
        });
    }

    /**
     * A suspension ends every session of the user, so no device of theirs keeps showing their pushes; the device
     * registers again when the user signs in there again.
     */
    @Test
    void aSuspensionDeactivatesTheUsersDeviceTokens() {
        UUID user = UUID.randomUUID();
        UUID other = UUID.randomUUID();
        service.registerDeviceToken(new RegisterDeviceTokenCommand(user, "token-phone", DevicePlatform.ANDROID));
        service.registerDeviceToken(new RegisterDeviceTokenCommand(user, "token-tablet", DevicePlatform.IOS));
        service.registerDeviceToken(new RegisterDeviceTokenCommand(other, "token-other", DevicePlatform.IOS));

        service.handleUserSuspended(new UserSuspendedEvent(
                UUID.randomUUID(), UUID.randomUUID(), user, UUID.randomUUID(), NOW));
        service.handlePointsEarned(new PointsEarnedEvent(
                UUID.randomUUID(), user, 5, "PARKING_VERIFIED", 25, null, NOW));

        assertThat(deviceTokens.findActiveByUserId(user)).isEmpty();
        assertThat(deviceTokens.findActiveByUserId(other)).hasSize(1);
        assertThat(deliveryAttempts.byId.values()).noneMatch(a -> a.status() == DeliveryStatus.PENDING);
    }

    /** The switch has one writer, user-service's event: this service's preference API cannot set push. */
    @Test
    void pushPreferenceFollowsTheNotificationsSwitchAndCannotBeSetHere() {
        UUID user = UUID.randomUUID();
        notificationsSwitch(user, false, NOW);

        assertThat(service.getMyPreferences(user).pushEnabled()).isFalse();
        assertThatThrownBy(() -> service.updateMyPreferences(user, new UpdatePreferencesCommand(true, null, null)))
                .isInstanceOf(NotificationException.class)
                .extracting(e -> ((NotificationException) e).errorCode())
                .isEqualTo(NotificationErrorCode.PUSH_FOLLOWS_NOTIFICATIONS_SWITCH);
        assertThat(service.getMyPreferences(user).pushEnabled()).isFalse();

        notificationsSwitch(user, true, NOW.plusSeconds(60));
        assertThat(service.getMyPreferences(user).pushEnabled()).isTrue();
    }

    /** Each user's events arrive in order, but a late or replayed one must not undo a newer choice. */
    @Test
    void aSwitchEventOlderThanTheAppliedOneIsIgnoredAndARedeliveryIsANoOp() {
        UUID user = UUID.randomUUID();
        NotificationsSwitchChangedEvent turnedOn =
                new NotificationsSwitchChangedEvent(UUID.randomUUID(), user, true, NOW.plusSeconds(60));
        service.handleNotificationsSwitchChanged(turnedOn);

        notificationsSwitch(user, false, NOW);
        assertThat(service.getMyPreferences(user).pushEnabled()).isTrue();

        notificationsSwitch(user, false, NOW.plusSeconds(120));
        service.handleNotificationsSwitchChanged(turnedOn); // redelivered: the inbox drops it
        assertThat(service.getMyPreferences(user).pushEnabled()).isFalse();
        assertThat(preferences.byUser.get(user).notificationsSwitchChangedAt()).isEqualTo(NOW.plusSeconds(120));
    }

    /** An erased user's preferences are deleted, and a late switch event does not bring them back. */
    @Test
    void aSwitchEventForAnErasedUserRecreatesNothing() {
        UUID user = UUID.randomUUID();
        ownerFence.erased.add(user);

        notificationsSwitch(user, true, NOW);

        assertThat(preferences.byUser).doesNotContainKey(user);
    }

    /** A payload without the flag is a contract break: it fails (then dead-letters) and reads as nothing. */
    @Test
    void aSwitchEventWithoutTheFlagFailsInsteadOfReadingAsOff() {
        UUID user = UUID.randomUUID();
        NotificationsSwitchChangedEvent withoutFlag =
                new NotificationsSwitchChangedEvent(UUID.randomUUID(), user, null, NOW);

        assertThatThrownBy(() -> service.handleNotificationsSwitchChanged(withoutFlag))
                .isInstanceOf(IllegalArgumentException.class);
        assertThat(preferences.byUser).doesNotContainKey(user);
        assertThat(service.getMyPreferences(user).pushEnabled()).isTrue();
    }

    /**
     * #666: a push queued before the user turned the switch off is not sent: the worker reads the
     * switch again before each send. No call to user-service is involved at any point.
     */
    @Test
    void aPushQueuedBeforeTheSwitchWentOffIsNotSent() {
        UUID user = UUID.randomUUID();
        service.registerDeviceToken(new RegisterDeviceTokenCommand(user, "token-queued", DevicePlatform.IOS));
        service.handlePointsEarned(new PointsEarnedEvent(UUID.randomUUID(), user, 5, "PARKING_VERIFIED", 25, null, NOW));
        assertThat(deliveryAttempts.byId.values()).singleElement()
                .satisfies(a -> assertThat(a.status()).isEqualTo(DeliveryStatus.PENDING));

        notificationsSwitch(user, false, NOW);
        List<PushMessage> sent = new ArrayList<>();
        PushDeliveryWorker worker = new PushDeliveryWorker(deliveryAttempts, deviceTokens, notifications, preferences,
                message -> {
                    sent.add(message);
                    return PushSendResult.sent("provider-1");
                },
                clock, new SimpleMeterRegistry(), true, 100, 5, 30_000L, Duration.ofMinutes(60),
                TransactionOperations.withoutTransaction());
        worker.processPendingBatch();

        assertThat(sent).isEmpty();
        assertThat(deliveryAttempts.byId.values()).singleElement().satisfies(a -> {
            assertThat(a.status()).isEqualTo(DeliveryStatus.SKIPPED);
            assertThat(a.failureReason()).isEqualTo("NOTIFICATIONS_SWITCH_OFF");
        });
    }

    @Test
    void registersDeviceTokenAsActive() {
        UUID user = UUID.randomUUID();

        DeviceToken token = service.registerDeviceToken(
                new RegisterDeviceTokenCommand(user, "token-abc", DevicePlatform.ANDROID));

        assertThat(token.active()).isTrue();
        assertThat(deviceTokens.byId).hasSize(1);
    }

    /** One account cannot fill the shared push queue by registering tokens without limit. */
    @Test
    void registeringBeyondTheLimitDeactivatesTheOldestTokens() {
        UUID user = UUID.randomUUID();
        for (int i = 0; i < NotificationApplicationService.MAX_ACTIVE_DEVICE_TOKENS + 2; i++) {
            registerAt(NOW.plusSeconds(i), user, "token-" + i);
        }

        assertThat(deviceTokens.findActiveByUserId(user)).extracting(DeviceToken::token)
                .hasSize(NotificationApplicationService.MAX_ACTIVE_DEVICE_TOKENS)
                .doesNotContain("token-0", "token-1")
                .contains("token-11");
    }

    /** The device the user keeps using registers again on each start, so the cap does not drop it. */
    @Test
    void theCapKeepsATokenRegisteredAgainAndDropsTheStalest() {
        UUID user = UUID.randomUUID();
        for (int i = 0; i < NotificationApplicationService.MAX_ACTIVE_DEVICE_TOKENS; i++) {
            registerAt(NOW.plusSeconds(i), user, "token-" + i);
        }
        registerAt(NOW.plusSeconds(100), user, "token-0");

        registerAt(NOW.plusSeconds(101), user, "token-new");

        assertThat(deviceTokens.findActiveByUserId(user)).extracting(DeviceToken::token)
                .hasSize(NotificationApplicationService.MAX_ACTIVE_DEVICE_TOKENS)
                .contains("token-0", "token-new")
                .doesNotContain("token-1");
    }

    /** A suspension processed late does not end a session the user started after it (restored, signed in again). */
    @Test
    void aLateSuspensionLeavesTokensRegisteredAfterIt() {
        UUID user = UUID.randomUUID();
        registerAt(NOW.minusSeconds(60), user, "token-before");
        registerAt(NOW.plusSeconds(60), user, "token-after");

        serviceAt(NOW.plusSeconds(120)).handleUserSuspended(new UserSuspendedEvent(
                UUID.randomUUID(), UUID.randomUUID(), user, UUID.randomUUID(), NOW));

        assertThat(deviceTokens.findActiveByUserId(user)).extracting(DeviceToken::token)
                .containsExactly("token-after");
    }

    private void registerAt(Instant at, UUID user, String token) {
        serviceAt(at).registerDeviceToken(new RegisterDeviceTokenCommand(user, token, DevicePlatform.ANDROID));
    }

    private NotificationApplicationService serviceAt(Instant at) {
        Clock later = Clock.fixed(at, ZoneOffset.UTC);
        return new NotificationApplicationService(notifications, deviceTokens, deviceTokens, preferences, inbox,
                outbox, new NotificationDeliveryService(preferences, deviceTokens, deliveryAttempts, later, true),
                userLocales, ownerFence, later);
    }

    @Test
    void duplicateTokenDoesNotCreateASecondRow() {
        UUID user = UUID.randomUUID();
        service.registerDeviceToken(new RegisterDeviceTokenCommand(user, "token-abc", DevicePlatform.IOS));

        service.registerDeviceToken(new RegisterDeviceTokenCommand(user, "token-abc", DevicePlatform.IOS));

        assertThat(deviceTokens.byId).hasSize(1);
    }

    @Test
    void reRegisteringADeactivatedTokenReactivatesIt() {
        UUID user = UUID.randomUUID();
        DeviceToken token = service.registerDeviceToken(
                new RegisterDeviceTokenCommand(user, "token-abc", DevicePlatform.WEB));
        service.deactivateDeviceToken(user, token.id());

        DeviceToken reactivated = service.registerDeviceToken(
                new RegisterDeviceTokenCommand(user, "token-abc", DevicePlatform.WEB));

        assertThat(reactivated.id()).isEqualTo(token.id());
        assertThat(reactivated.active()).isTrue();
        assertThat(deviceTokens.byId).hasSize(1);
    }

    @Test
    void deactivatesDeviceToken() {
        UUID user = UUID.randomUUID();
        DeviceToken token = service.registerDeviceToken(
                new RegisterDeviceTokenCommand(user, "token-abc", DevicePlatform.ANDROID));

        service.deactivateDeviceToken(user, token.id());

        assertThat(deviceTokens.byId.get(token.id()).active()).isFalse();
    }

    @Test
    void registeringATokenAnotherUserHoldsDeactivatesTheirRow() {
        UUID previousHolder = UUID.randomUUID();
        UUID newHolder = UUID.randomUUID();
        DeviceToken previous = register(previousHolder, SHARED_DEVICE_TOKEN);

        DeviceToken current = register(newHolder, SHARED_DEVICE_TOKEN);

        assertThat(deviceTokens.byId.get(previous.id()).active()).isFalse();
        assertThat(current.active()).isTrue();
        assertThat(deviceTokens.findActiveByUserId(previousHolder)).isEmpty();
        assertThat(deviceTokens.findActiveByUserId(newHolder)).extracting(DeviceToken::id)
                .containsExactly(current.id());
    }

    @Test
    void handOverLeavesOtherTokensActive() {
        UUID previousHolder = UUID.randomUUID();
        UUID bystander = UUID.randomUUID();
        DeviceToken handedOver = register(previousHolder, SHARED_DEVICE_TOKEN);
        DeviceToken previousHoldersOtherDevice = register(previousHolder, "ExponentPushToken[other-device]");
        DeviceToken bystandersDevice = register(bystander, "ExponentPushToken[bystander-device]");

        register(UUID.randomUUID(), SHARED_DEVICE_TOKEN);

        assertThat(deviceTokens.byId.get(handedOver.id()).active()).isFalse();
        assertThat(deviceTokens.byId.get(previousHoldersOtherDevice.id()).active()).isTrue();
        assertThat(deviceTokens.byId.get(bystandersDevice.id()).active()).isTrue();
    }

    @Test
    void reRegisteringOwnActiveTokenKeepsItActive() {
        UUID user = UUID.randomUUID();
        DeviceToken first = register(user, SHARED_DEVICE_TOKEN);

        DeviceToken again = register(user, SHARED_DEVICE_TOKEN);

        assertThat(again.id()).isEqualTo(first.id());
        assertThat(deviceTokens.byId.get(first.id()).active()).isTrue();
    }

    @Test
    void tokenReturnsToThePreviousHolderWhenItRegistersAgain() {
        UUID first = UUID.randomUUID();
        UUID second = UUID.randomUUID();
        DeviceToken firstRow = register(first, SHARED_DEVICE_TOKEN);
        DeviceToken secondRow = register(second, SHARED_DEVICE_TOKEN);

        DeviceToken back = register(first, SHARED_DEVICE_TOKEN);

        assertThat(back.id()).isEqualTo(firstRow.id());
        assertThat(back.active()).isTrue();
        assertThat(deviceTokens.byId.get(secondRow.id()).active()).isFalse();
    }

    @Test
    void erasedUserCannotTakeOverAToken() {
        UUID holder = UUID.randomUUID();
        UUID erased = UUID.randomUUID();
        DeviceToken held = register(holder, SHARED_DEVICE_TOKEN);
        ownerFence.erased.add(erased);

        assertThatThrownBy(() -> register(erased, SHARED_DEVICE_TOKEN))
                .isInstanceOf(NotificationException.class)
                .extracting(e -> ((NotificationException) e).errorCode())
                .isEqualTo(NotificationErrorCode.DEVICE_TOKEN_NOT_FOUND);
        assertThat(deviceTokens.byId).containsOnlyKeys(held.id());
        assertThat(deviceTokens.byId.get(held.id()).active()).isTrue();
    }

    @Test
    void deliveryWorkerSendsNoPushOfThePreviousHolderToAHandedOverToken() {
        UUID previousHolder = UUID.randomUUID();
        UUID newHolder = UUID.randomUUID();
        register(previousHolder, SHARED_DEVICE_TOKEN);
        // Queued while the previous holder still held the token.
        service.handleUserLevelChanged(new UserLevelChangedEvent(UUID.randomUUID(), previousHolder, 1, 2, 100, NOW));

        register(newHolder, SHARED_DEVICE_TOKEN);
        service.handleUserLevelChanged(new UserLevelChangedEvent(UUID.randomUUID(), previousHolder, 2, 3, 200, NOW));
        service.handleUserLevelChanged(new UserLevelChangedEvent(UUID.randomUUID(), newHolder, 1, 2, 100, NOW));
        List<PushMessage> sent = new ArrayList<>();
        PushDeliveryWorker worker = new PushDeliveryWorker(deliveryAttempts, deviceTokens, notifications, preferences,
                message -> {
                    sent.add(message);
                    return PushSendResult.sent("provider-" + sent.size());
                },
                clock, new SimpleMeterRegistry(), true, 100, 5, 30_000L, Duration.ofMinutes(60),
                TransactionOperations.withoutTransaction());

        worker.processPendingBatch();

        assertThat(sent).singleElement()
                .satisfies(message -> assertThat(message.deviceToken()).isEqualTo(SHARED_DEVICE_TOKEN));
        assertThat(deliveryAttempts.byId.values())
                .filteredOn(attempt -> attempt.status() == DeliveryStatus.SENT)
                .singleElement()
                .satisfies(attempt -> assertThat(attempt.userId()).isEqualTo(newHolder));
        assertThat(deliveryAttempts.byId.values())
                .filteredOn(attempt -> attempt.userId().equals(previousHolder))
                .singleElement()
                .satisfies(attempt -> {
                    assertThat(attempt.status()).isNotEqualTo(DeliveryStatus.SENT);
                    assertThat(attempt.failureReason()).isEqualTo("DEVICE_TOKEN_INACTIVE");
                });
    }

    @Test
    void levelChangedEventCreatesLevelUpNotificationInDefaultTurkish() {
        UUID user = UUID.randomUUID();

        service.handleUserLevelChanged(new UserLevelChangedEvent(UUID.randomUUID(), user, 1, 3, 120, NOW));

        List<Notification> userNotifications = notifications.findRecentByUserId(user, 10);
        assertThat(userNotifications).singleElement().satisfies(n -> {
            assertThat(n.type()).isEqualTo(NotificationType.LEVEL_UP);
            assertThat(n.status()).isEqualTo(NotificationStatus.SENT);
            assertThat(n.title()).isEqualTo("Seviye atladınız!");
            assertThat(n.body()).contains("3. seviyeye");
            assertThat(n.metadata()).containsEntry("level", "3")
                    .containsEntry("messageKey", "levelUp")
                    .containsEntry("locale", "tr")
                    .containsEntry("deeplink", "/gamification");
        });
        assertThat(outbox.events).singleElement().isInstanceOf(NotificationCreatedEvent.class);
    }

    @Test
    void levelChangedEventCreatesEnglishContentWhenLocaleIsEn() {
        UUID user = UUID.randomUUID();
        userLocales.locale = NotificationLocale.EN;

        service.handleUserLevelChanged(new UserLevelChangedEvent(UUID.randomUUID(), user, 1, 3, 120, NOW));

        assertThat(notifications.findRecentByUserId(user, 10)).singleElement()
                .satisfies(n -> {
                    assertThat(n.title()).isEqualTo("Level up!");
                    assertThat(n.body()).contains("level 3");
                    assertThat(n.metadata()).containsEntry("locale", "en")
                            .containsEntry("messageKey", "levelUp");
                });
    }

    @Test
    void pointsEarnedEventCreatesPointNotification() {
        UUID user = UUID.randomUUID();

        service.handlePointsEarned(new PointsEarnedEvent(UUID.randomUUID(), user, 20, "PARKING_VERIFIED",
                20, UUID.randomUUID(), NOW));

        assertThat(notifications.findRecentByUserId(user, 10)).singleElement()
                .satisfies(n -> {
                    assertThat(n.type()).isEqualTo(NotificationType.POINT_EARNED);
                    assertThat(n.body()).contains("20 puan");
                    assertThat(n.metadata()).containsEntry("messageKey", "pointEarned");
                });
    }

    @Test
    void trustScoreUpdatedEventCreatesSystemNotification() {
        UUID user = UUID.randomUUID();

        service.handleTrustScoreUpdated(new TrustScoreUpdatedEvent(
                UUID.randomUUID(), user, 100, 85, "MODERATION_PENALTY", UUID.randomUUID(), NOW));

        assertThat(notifications.findRecentByUserId(user, 10)).singleElement()
                .satisfies(n -> {
                    assertThat(n.type()).isEqualTo(NotificationType.WARNING);
                    assertThat(n.body()).contains("100");
                    assertThat(n.body()).contains("85");
                    assertThat(n.metadata()).containsEntry("messageKey", "trustChanged")
                            .containsEntry("previousScore", "100")
                            .containsEntry("newScore", "85")
                            .containsEntry("direction", "decreased")
                            .containsEntry("deeplink", "/profile");
                });
    }

    /** A higher trust score is good news: not a warning, and not under the clients' moderation filters. */
    @Test
    void trustScoreIncreaseIsNotStoredAsAWarning() {
        UUID user = UUID.randomUUID();

        service.handleTrustScoreUpdated(new TrustScoreUpdatedEvent(
                UUID.randomUUID(), user, 50, 52, "SPOT_VERIFIED", UUID.randomUUID(), NOW));

        assertThat(notifications.findRecentByUserId(user, 10)).singleElement()
                .satisfies(n -> {
                    assertThat(n.type()).isEqualTo(NotificationType.POINT_EARNED);
                    assertThat(n.title()).isEqualTo("Güven puanınız yükseldi");
                    assertThat(n.body()).isEqualTo("Güven puanınız 50 değerinden 52 değerine yükseldi.");
                    assertThat(n.metadata()).containsEntry("messageKey", "trustIncreased")
                            .containsEntry("previousScore", "50")
                            .containsEntry("newScore", "52")
                            .containsEntry("deeplink", "/profile")
                            .doesNotContainKey("points");
                });
    }

    /** A spot that could not be reviewed in time is the platform's failure: the owner is told, without a warning. */
    @Test
    void reviewFailedSpotTellsTheOwnerItWasNotPublished() {
        UUID owner = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();

        service.handleParkingSpotReviewFailed(new ParkingSpotReviewFailedEvent(
                UUID.randomUUID(), spotId, owner, "STALE_BEFORE_PUBLICATION", NOW));

        assertThat(notifications.findRecentByUserId(owner, 10)).singleElement()
                .satisfies(n -> {
                    assertThat(n.type()).isEqualTo(NotificationType.SYSTEM);
                    assertThat(n.title()).isEqualTo("Paylaşımınız incelenemedi");
                    assertThat(n.metadata()).containsEntry("messageKey", "spotReviewFailed")
                            .containsEntry("deeplink", "/my-spots");
                });
    }

    /**
     * parking-service re-emits old failures for moderation-service, and emits one for every spot an erased owner
     * left: neither is news for the owner.
     */
    @Test
    void reviewFailureReemissionsAndErasedOwnersCreateNoNotification() {
        UUID owner = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();

        service.handleParkingSpotReviewFailed(new ParkingSpotReviewFailedEvent(
                ParkingSpotReviewFailedEvent.reemissionEventId(spotId), spotId, owner,
                "MODERATION_RETRIES_EXHAUSTED", NOW));
        service.handleParkingSpotReviewFailed(new ParkingSpotReviewFailedEvent(
                UUID.randomUUID(), UUID.randomUUID(), owner, "OWNER_ERASED", NOW));

        assertThat(notifications.byId).isEmpty();
    }

    /**
     * C8: a suspension ends the owner's shares that wait for their review with this reason. The owner hears about
     * the suspension; a "could not be reviewed, share it again" notice would tell a suspended account to do
     * what it cannot.
     */
    @Test
    void aShareEndedByTheOwnersSuspensionCreatesNoNotice() {
        UUID owner = UUID.randomUUID();
        UUID eventId = UUID.randomUUID();

        service.handleParkingSpotReviewFailed(new ParkingSpotReviewFailedEvent(
                eventId, UUID.randomUUID(), owner, "OWNER_SUSPENDED", NOW));

        assertThat(notifications.byId).isEmpty();
        assertThat(outbox.events).isEmpty();
        assertThat(inbox.claimed).as("the event is claimed").contains(eventId);
    }

    @Test
    void notificationCreationEnqueuesPushAttemptWhenActiveTokenExists() {
        UUID user = UUID.randomUUID();
        service.registerDeviceToken(new RegisterDeviceTokenCommand(user, "token-abc", DevicePlatform.ANDROID));

        service.handleUserLevelChanged(new UserLevelChangedEvent(UUID.randomUUID(), user, 1, 2, 100, NOW));

        assertThat(notifications.findRecentByUserId(user, 10)).hasSize(1);
        assertThat(deliveryAttempts.byId.values()).singleElement().satisfies(a -> {
            assertThat(a.channel()).isEqualTo(NotificationChannel.PUSH);
            assertThat(a.status()).isEqualTo(DeliveryStatus.PENDING);
            assertThat(a.userId()).isEqualTo(user);
        });
    }

    /** Only a rise is a level up; a drop after a penalty or an unchanged level is consumed without a notification. */
    @org.junit.jupiter.params.ParameterizedTest(name = "{0} -> {1} announces {2}")
    @org.junit.jupiter.params.provider.CsvSource({"2, 3, true", "3, 2, false", "2, 2, false"})
    void onlyALevelIncreaseIsAnnounced(int previousLevel, int newLevel, boolean announced) {
        UUID user = UUID.randomUUID();
        UUID eventId = UUID.randomUUID();

        service.handleUserLevelChanged(new UserLevelChangedEvent(eventId, user, previousLevel, newLevel, 100, NOW));

        assertThat(notifications.findRecentByUserId(user, 10)).hasSize(announced ? 1 : 0);
        assertThat(outbox.events).hasSize(announced ? 1 : 0);
        assertThat(inbox.tryClaim(eventId, "UserLevelChanged", NOW)).as("the event is claimed either way").isFalse();
    }

    @Test
    void duplicateEventIsSkippedViaInbox() {
        UUID user = UUID.randomUUID();
        UserLevelChangedEvent event = new UserLevelChangedEvent(UUID.randomUUID(), user, 1, 2, 100, NOW);

        service.handleUserLevelChanged(event);
        service.handleUserLevelChanged(event); // redelivery

        assertThat(notifications.findRecentByUserId(user, 10)).hasSize(1);
    }

    @Test
    void moderatorRejectionWarnsOwnerWhenOwnerKnown() {
        UUID owner = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();

        service.handleParkingSpotRejectedByModerator(new ParkingSpotRejectedByModeratorEvent(
                UUID.randomUUID(), spotId, owner, UUID.randomUUID(), UUID.randomUUID(),
                "ILLEGAL_OR_RISKY", NOW));

        assertThat(notifications.findRecentByUserId(owner, 10)).singleElement()
                .satisfies(n -> {
                    assertThat(n.type()).isEqualTo(NotificationType.WARNING);
                    assertThat(n.metadata()).containsEntry("deeplink", "/spots/" + spotId)
                            .containsEntry("messageKey", "spotRejectedByModerator");
                });
    }

    /** #667: the decision about the user names its case, which is what the appeal form needs. */
    @Test
    void upheldCaseAboutTheUserCarriesTheCaseIdForAnAppeal() {
        UUID user = UUID.randomUUID();
        UUID caseId = UUID.randomUUID();

        service.handleModerationCaseResolved(new ModerationCaseResolvedEvent(
                UUID.randomUUID(), caseId, "USER", user, "DEDUCT_POINTS", UUID.randomUUID(), NOW, true));

        assertThat(notifications.findRecentByUserId(user, 10)).singleElement()
                .satisfies(n -> assertThat(n.metadata())
                        .containsEntry("messageKey", "moderationCaseResolved")
                        .containsEntry("caseId", caseId.toString())
                        .containsEntry("deeplink", "/reports"));
    }

    /**
     * A decision the user cannot appeal (a dismissal, or RESTORE_USER in their favour) names no
     * case, and neither does an event from before moderation-service sent {@code appealable}.
     */
    @Test
    void decisionTheUserCannotAppealCarriesNoCaseId() {
        UUID dismissed = UUID.randomUUID();
        UUID restored = UUID.randomUUID();
        UUID legacy = UUID.randomUUID();

        service.handleModerationCaseResolved(new ModerationCaseResolvedEvent(
                UUID.randomUUID(), UUID.randomUUID(), "USER", dismissed, "APPROVE", UUID.randomUUID(), NOW, false));
        service.handleModerationCaseResolved(new ModerationCaseResolvedEvent(
                UUID.randomUUID(), UUID.randomUUID(), "USER", restored, "RESTORE_USER", UUID.randomUUID(), NOW,
                false));
        service.handleModerationCaseResolved(new ModerationCaseResolvedEvent(
                UUID.randomUUID(), UUID.randomUUID(), "USER", legacy, "REDUCE_TRUST", UUID.randomUUID(), NOW, null));

        for (UUID user : List.of(dismissed, restored, legacy)) {
            assertThat(notifications.findRecentByUserId(user, 10)).singleElement()
                    .satisfies(n -> assertThat(n.metadata())
                            .containsEntry("messageKey", "moderationCaseResolved")
                            .doesNotContainKey("caseId"));
        }
    }

    @Test
    void moderatorRejectionWithoutOwnerCreatesNoNotification() {
        service.handleParkingSpotRejectedByModerator(new ParkingSpotRejectedByModeratorEvent(
                UUID.randomUUID(), UUID.randomUUID(), null, UUID.randomUUID(), UUID.randomUUID(),
                "ILLEGAL_OR_RISKY", NOW));

        assertThat(notifications.byId).isEmpty();
    }

    @Test
    void parkingSpotRejectedWarnsOwnerWithSpotDeeplink() {
        UUID owner = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();

        service.handleParkingSpotRejected(new ParkingSpotRejectedEvent(
                UUID.randomUUID(), spotId, owner, UUID.randomUUID(), "ILLEGAL_OR_RISKY", NOW));

        assertThat(notifications.findRecentByUserId(owner, 10)).singleElement()
                .satisfies(n -> {
                    assertThat(n.type()).isEqualTo(NotificationType.WARNING);
                    assertThat(n.metadata()).containsEntry("deeplink", "/spots/" + spotId)
                            .containsEntry("messageKey", "spotRejectedIllegal");
                });
    }

    private ParkingSpotRejectionAppliedEvent rejectionApplied(UUID spotId, UUID owner, String source,
                                                              String reasonCode) {
        return new ParkingSpotRejectionAppliedEvent(UUID.randomUUID(), spotId, owner, source, reasonCode, NOW);
    }

    private ParkingSpotRejectedByModeratorEvent moderatorRejection(UUID spotId, UUID owner) {
        return new ParkingSpotRejectedByModeratorEvent(UUID.randomUUID(), spotId, owner, UUID.randomUUID(),
                UUID.randomUUID(), "ILLEGAL_OR_RISKY", NOW);
    }

    /** The AI gate's rejection: one notice, not a warning, with the reason the owner's spots page translates. */
    @Test
    void appliedRejectionTellsTheOwnerOnceWithTheReason() {
        UUID owner = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();
        ParkingSpotRejectionAppliedEvent event = rejectionApplied(spotId, owner, "AI", "IMAGE_TOO_DARK");

        service.handleParkingSpotRejectionApplied(event);
        service.handleParkingSpotRejectionApplied(event); // redelivery

        assertThat(notifications.findRecentByUserId(owner, 10)).singleElement()
                .satisfies(n -> {
                    assertThat(n.type()).isEqualTo(NotificationType.SYSTEM);
                    assertThat(n.title()).isEqualTo("Paylaşımınız reddedildi");
                    assertThat(n.body()).contains("otomatik kontrolden geçmediği").doesNotContain("moderatör");
                    assertThat(n.metadata()).containsEntry("messageKey", "spotRejected")
                            .containsEntry("source", "AI")
                            .containsEntry("reasonCode", "IMAGE_TOO_DARK")
                            .containsEntry("parkingSpotId", spotId.toString())
                            .containsEntry("deeplink", "/my-spots");
                });
        assertThat(outbox.events).hasSize(1);
    }

    @Test
    void appliedModeratorRejectionIsWordedAsAModeratorDecision() {
        UUID owner = UUID.randomUUID();
        userLocales.locale = NotificationLocale.EN;

        service.handleParkingSpotRejectionApplied(
                rejectionApplied(UUID.randomUUID(), owner, "MODERATOR", "MANUAL_MODERATOR_REJECTION"));

        assertThat(notifications.findRecentByUserId(owner, 10)).singleElement()
                .satisfies(n -> {
                    assertThat(n.title()).isEqualTo("Your shared spot was rejected");
                    assertThat(n.body()).contains("rejected by a moderator");
                    assertThat(n.metadata()).containsEntry("source", "MODERATOR")
                            .containsEntry("reasonCode", "MANUAL_MODERATOR_REJECTION");
                });
    }

    /** The producer's code list grows; a code this service does not know yet is shown as OTHER. */
    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.NullAndEmptySource
    @org.junit.jupiter.params.provider.ValueSource(strings = {"SOME_FUTURE_CODE", "image_too_dark"})
    void unknownReasonCodeIsShownAsOther(String reasonCode) {
        UUID owner = UUID.randomUUID();

        service.handleParkingSpotRejectionApplied(rejectionApplied(UUID.randomUUID(), owner, "AI", reasonCode));

        assertThat(notifications.findRecentByUserId(owner, 10)).singleElement()
                .satisfies(n -> assertThat(n.metadata()).containsEntry("reasonCode", "OTHER"));
    }

    /** The owner was erased after parking-service wrote the event, or parking-service named its sentinel. */
    @Test
    void appliedRejectionForAnErasedOwnerCreatesNothing() {
        UUID erased = UUID.randomUUID();
        ownerFence.erased.add(erased);

        UUID erasedSpot = UUID.randomUUID();
        service.handleParkingSpotRejectionApplied(rejectionApplied(erasedSpot, erased, "AI", "OTHER"));
        service.handleParkingSpotRejectionApplied(rejectionApplied(UUID.randomUUID(),
                NotificationApplicationService.ERASED_OWNER_SENTINEL, "MODERATOR", "MANUAL_MODERATOR_REJECTION"));

        assertThat(notifications.byId).isEmpty();
        assertThat(outbox.events).isEmpty();
        assertThat(deliveryAttempts.byId).isEmpty();
        assertThat(inbox.claimed).as("no per-spot key is kept for an erased owner")
                .doesNotContain(NotificationApplicationService.spotRejectionNoticeKey(erasedSpot));
    }

    /** A contract break is refused before the inbox claim, so the record is retried and dead-lettered. */
    @Test
    void appliedRejectionWithAnUnknownSourceOrNoOwnerIsRefusedWithoutClaimingIt() {
        UUID spotId = UUID.randomUUID();
        ParkingSpotRejectionAppliedEvent unknownSource = rejectionApplied(spotId, UUID.randomUUID(), "SYSTEM", "OTHER");
        ParkingSpotRejectionAppliedEvent noOwner = rejectionApplied(spotId, null, "AI", "OTHER");

        assertThatThrownBy(() -> service.handleParkingSpotRejectionApplied(unknownSource))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> service.handleParkingSpotRejectionApplied(noOwner))
                .isInstanceOf(IllegalArgumentException.class);

        assertThat(notifications.byId).isEmpty();
        assertThat(inbox.tryClaim(unknownSource.eventId(), "probe", NOW)).isTrue();
        assertThat(inbox.tryClaim(noOwner.eventId(), "probe", NOW)).isTrue();
    }

    /**
     * A case rejection reaches this service twice, always in this order: moderation-service's decision, then
     * parking-service's applied rejection, written after parking-service applied that decision. The owner keeps
     * one notice, rewritten into the applied rejection's shape, with its read state and without a second push.
     */
    @Test
    void moderatorDecisionThenAppliedRejectionRewritesTheNoticeInPlace() {
        UUID owner = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();
        register(owner, "ExponentPushToken[rewrite]");
        service.handleParkingSpotRejectedByModerator(moderatorRejection(spotId, owner));
        Notification first = notifications.findRecentByUserId(owner, 10).get(0);
        service.markRead(owner, first.id());
        int attemptsBefore = deliveryAttempts.byId.size();
        ParkingSpotRejectionAppliedEvent applied =
                rejectionApplied(spotId, owner, "MODERATOR", "MANUAL_MODERATOR_REJECTION");

        service.handleParkingSpotRejectionApplied(applied);

        assertThat(notifications.findRecentByUserId(owner, 10)).singleElement().satisfies(n -> {
            assertThat(n.id()).isEqualTo(first.id());
            assertThat(n.type()).isEqualTo(NotificationType.SYSTEM);
            assertThat(n.title()).isEqualTo("Paylaşımınız reddedildi");
            assertThat(n.body()).contains("moderatör");
            assertThat(n.metadata()).containsEntry("messageKey", "spotRejected")
                    .containsEntry("source", "MODERATOR")
                    .containsEntry("reasonCode", "MANUAL_MODERATOR_REJECTION")
                    .containsEntry("parkingSpotId", spotId.toString())
                    .containsEntry("deeplink", "/my-spots");
            assertThat(n.status()).isEqualTo(NotificationStatus.READ);
            assertThat(n.readAt()).isEqualTo(NOW);
            assertThat(n.createdAt()).isEqualTo(first.createdAt());
        });
        assertThat(outbox.events).as("no second notification event").hasSize(1);
        assertThat(deliveryAttempts.byId).as("no second push").hasSize(attemptsBefore);

        Notification rewritten = notifications.findRecentByUserId(owner, 10).get(0);
        service.handleParkingSpotRejectionApplied(applied); // redelivery
        assertThat(notifications.findRecentByUserId(owner, 10)).singleElement().isSameAs(rewritten);
    }

    @Test
    void anErasedOwnerGetsNothingFromEitherOrder() {
        UUID erased = UUID.randomUUID();
        ownerFence.erased.add(erased);
        UUID moderatorFirst = UUID.randomUUID();
        UUID appliedFirst = UUID.randomUUID();

        service.handleParkingSpotRejectedByModerator(moderatorRejection(moderatorFirst, erased));
        service.handleParkingSpotRejectionApplied(rejectionApplied(moderatorFirst, erased, "MODERATOR", "OTHER"));
        service.handleParkingSpotRejectionApplied(rejectionApplied(appliedFirst, erased, "MODERATOR", "OTHER"));
        service.handleParkingSpotRejectedByModerator(moderatorRejection(appliedFirst, erased));

        assertThat(notifications.byId).isEmpty();
        assertThat(outbox.events).isEmpty();
    }

    @Test
    void appliedRejectionThenModeratorDecisionGivesOneNotice() {
        UUID owner = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();

        service.handleParkingSpotRejectionApplied(
                rejectionApplied(spotId, owner, "MODERATOR", "MANUAL_MODERATOR_REJECTION"));
        service.handleParkingSpotRejectedByModerator(moderatorRejection(spotId, owner));

        assertThat(notifications.findRecentByUserId(owner, 10)).singleElement()
                .satisfies(n -> assertThat(n.metadata()).containsEntry("messageKey", "spotRejected"));
    }

    @Test
    void legacyRejectionAndAppliedRejectionOfOneSpotGiveOneNoticeInEitherOrder() {
        UUID owner = UUID.randomUUID();
        UUID legacyFirst = UUID.randomUUID();
        UUID appliedFirst = UUID.randomUUID();

        service.handleParkingSpotRejected(new ParkingSpotRejectedEvent(
                UUID.randomUUID(), legacyFirst, owner, UUID.randomUUID(), "ILLEGAL_OR_RISKY", NOW));
        service.handleParkingSpotRejectionApplied(rejectionApplied(legacyFirst, owner, "MODERATOR", "LEGALITY_CONCERN"));
        service.handleParkingSpotRejectionApplied(rejectionApplied(appliedFirst, owner, "MODERATOR", "LEGALITY_CONCERN"));
        service.handleParkingSpotRejected(new ParkingSpotRejectedEvent(
                UUID.randomUUID(), appliedFirst, owner, UUID.randomUUID(), "ILLEGAL_OR_RISKY", NOW));

        assertThat(notifications.findRecentByUserId(owner, 10)).hasSize(2)
                .extracting(n -> n.metadata().get("messageKey"))
                .containsExactly("spotRejected", "spotRejected");
    }

    /** A queue decision names no owner, so the applied rejection is the owner's only notice. */
    @Test
    void moderatorDecisionWithoutOwnerLeavesTheNoticeToTheAppliedRejection() {
        UUID owner = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();

        service.handleParkingSpotRejectedByModerator(moderatorRejection(spotId, null));
        service.handleParkingSpotRejectionApplied(
                rejectionApplied(spotId, owner, "MODERATOR", "MANUAL_MODERATOR_REJECTION"));

        assertThat(notifications.findRecentByUserId(owner, 10)).singleElement()
                .satisfies(n -> assertThat(n.metadata()).containsEntry("messageKey", "spotRejected"));
    }

    /**
     * The per-spot key expires with the inbox rows and the notice does not. A rejection replayed after that (a
     * dead-letter replay, an offset reset) finds the notice by its id and leaves it as it is, instead of inserting
     * it again under the same id, which the table refuses, so the record would be dead-lettered.
     */
    @Test
    void aRejectionReplayedAfterItsInboxRowsExpiredKeepsTheOneNotice() {
        UUID owner = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();
        register(owner, "ExponentPushToken[replayed-rejection]");
        ParkingSpotRejectionAppliedEvent applied = rejectionApplied(spotId, owner, "AI", "IMAGE_TOO_DARK");
        service.handleParkingSpotRejectionApplied(applied);
        Notification notice = notifications.findRecentByUserId(owner, 10).get(0);
        service.markRead(owner, notice.id());
        inbox.claimed.clear();

        service.handleParkingSpotRejectionApplied(applied);

        assertThat(notifications.findRecentByUserId(owner, 10)).singleElement().satisfies(n -> {
            assertThat(n.id()).isEqualTo(notice.id());
            assertThat(n.status()).as("the notice is not written again").isEqualTo(NotificationStatus.READ);
            assertThat(n.metadata()).containsEntry("messageKey", "spotRejected")
                    .containsEntry("reasonCode", "IMAGE_TOO_DARK");
        });
        assertThat(outbox.events).as("no second notification event").hasSize(1);
        assertThat(deliveryAttempts.byId).as("no second push").hasSize(1);
    }

    private ParkingSpotActivatedEvent activated(UUID spotId, UUID owner) {
        return new ParkingSpotActivatedEvent(UUID.randomUUID(), spotId, owner, NOW);
    }

    /** gamification-service's reward for a share, which names the activation it was paid for. */
    private PointsEarnedEvent uploadReward(UUID owner, long points, long totalPoints, UUID activationEventId) {
        return new PointsEarnedEvent(UUID.randomUUID(), owner, points, "PARKING_UPLOAD", totalPoints,
                activationEventId, NOW);
    }

    /** NOTIF-13: a published share tells its owner that it is live, with a link to the spot. */
    @Test
    void publishedSpotTellsTheOwnerItIsLive() {
        UUID owner = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();
        ParkingSpotActivatedEvent event = activated(spotId, owner);

        service.handleParkingSpotActivated(event);
        service.handleParkingSpotActivated(event); // redelivery

        assertThat(notifications.findRecentByUserId(owner, 10)).singleElement()
                .satisfies(n -> {
                    assertThat(n.type()).isEqualTo(NotificationType.SYSTEM);
                    assertThat(n.title()).isEqualTo("Paylaşımınız yayında");
                    assertThat(n.body()).isEqualTo("Paylaştığınız park yeri yayınlandı.");
                    assertThat(n.metadata()).containsEntry("messageKey", "spotPublished")
                            .containsEntry("parkingSpotId", spotId.toString())
                            .containsEntry("deeplink", "/spots/" + spotId)
                            .doesNotContainKeys("points", "totalPoints");
                });
        assertThat(outbox.events).hasSize(1);
    }

    /**
     * The order the services produce: the publication, then the upload reward gamification-service pays for it.
     * The owner keeps one notice, which now also says what the share earned, with its read state and without a
     * second push.
     */
    @Test
    void uploadRewardJoinsThePublishedNoticeInPlace() {
        UUID owner = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();
        register(owner, "ExponentPushToken[published]");
        ParkingSpotActivatedEvent activation = activated(spotId, owner);
        service.handleParkingSpotActivated(activation);
        Notification first = notifications.findRecentByUserId(owner, 10).get(0);
        service.markRead(owner, first.id());
        int attemptsBefore = deliveryAttempts.byId.size();
        PointsEarnedEvent reward = uploadReward(owner, 5, 45, activation.eventId());

        service.handlePointsEarned(reward);

        assertThat(notifications.findRecentByUserId(owner, 10)).singleElement().satisfies(n -> {
            assertThat(n.id()).isEqualTo(first.id());
            assertThat(n.type()).isEqualTo(NotificationType.SYSTEM);
            assertThat(n.title()).isEqualTo("Paylaşımınız yayında");
            assertThat(n.body()).isEqualTo("Paylaştığınız park yeri yayınlandı ve 5 puan kazandınız.");
            assertThat(n.metadata()).containsEntry("messageKey", "spotPublished")
                    .containsEntry("parkingSpotId", spotId.toString())
                    .containsEntry("points", "5")
                    .containsEntry("totalPoints", "45")
                    .containsEntry("deeplink", "/spots/" + spotId);
            assertThat(n.status()).isEqualTo(NotificationStatus.READ);
            assertThat(n.readAt()).isEqualTo(NOW);
            assertThat(n.createdAt()).isEqualTo(first.createdAt());
        });
        assertThat(attemptsBefore).as("the publication queued one push").isEqualTo(1);
        assertThat(outbox.events).as("no second notification event").hasSize(1);
        assertThat(deliveryAttempts.byId).as("no second push").hasSize(attemptsBefore);

        Notification joined = notifications.findRecentByUserId(owner, 10).get(0);
        service.handlePointsEarned(reward); // redelivery
        service.handleParkingSpotActivated(activation); // redelivery
        assertThat(notifications.findRecentByUserId(owner, 10)).singleElement().isSameAs(joined);
    }

    /** The two events come from different topics, so the reward can be handled before its publication. */
    @Test
    void uploadRewardBeforeThePublicationStillGivesOneNotice() {
        UUID owner = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();
        register(owner, "ExponentPushToken[reward-first]");
        ParkingSpotActivatedEvent activation = activated(spotId, owner);

        service.handlePointsEarned(uploadReward(owner, 5, 5, activation.eventId()));

        Notification reward = notifications.findRecentByUserId(owner, 10).get(0);
        assertThat(reward.type()).isEqualTo(NotificationType.POINT_EARNED);
        assertThat(reward.metadata()).containsEntry("messageKey", "pointEarned")
                .containsEntry("deeplink", "/gamification");
        int attemptsBefore = deliveryAttempts.byId.size();

        service.handleParkingSpotActivated(activation);

        assertThat(notifications.findRecentByUserId(owner, 10)).singleElement().satisfies(n -> {
            assertThat(n.id()).isEqualTo(reward.id());
            assertThat(n.type()).isEqualTo(NotificationType.SYSTEM);
            assertThat(n.body()).isEqualTo("Paylaştığınız park yeri yayınlandı ve 5 puan kazandınız.");
            assertThat(n.metadata()).containsEntry("messageKey", "spotPublished")
                    .containsEntry("parkingSpotId", spotId.toString())
                    .containsEntry("points", "5")
                    .containsEntry("totalPoints", "5")
                    .containsEntry("deeplink", "/spots/" + spotId);
        });
        assertThat(outbox.events).as("no second notification event").hasSize(1);
        assertThat(deliveryAttempts.byId).as("no second push").hasSize(attemptsBefore);
    }

    @Test
    void publishedNoticeIsWordedInEnglishWithAndWithoutTheReward() {
        UUID owner = UUID.randomUUID();
        userLocales.locale = NotificationLocale.EN;
        ParkingSpotActivatedEvent activation = activated(UUID.randomUUID(), owner);

        service.handleParkingSpotActivated(activation);
        assertThat(notifications.findRecentByUserId(owner, 10)).singleElement().satisfies(n -> {
            assertThat(n.title()).isEqualTo("Your shared spot is live");
            assertThat(n.body()).isEqualTo("The parking spot you shared was published.");
        });

        service.handlePointsEarned(uploadReward(owner, 5, 120, activation.eventId()));
        assertThat(notifications.findRecentByUserId(owner, 10)).singleElement().satisfies(n ->
                assertThat(n.body()).isEqualTo("The parking spot you shared was published. Points earned: 5."));
    }

    /**
     * Only the reward for a publication joins a publication notice. Any other reward keeps a notice of its own,
     * even one that names the same activation or names no event at all.
     */
    @Test
    void otherRewardsKeepTheirOwnNotice() {
        UUID owner = UUID.randomUUID();
        ParkingSpotActivatedEvent activation = activated(UUID.randomUUID(), owner);
        service.handleParkingSpotActivated(activation);

        service.handlePointsEarned(new PointsEarnedEvent(UUID.randomUUID(), owner, 10, "PARKING_VERIFIED", 10,
                activation.eventId(), NOW));
        service.handlePointsEarned(new PointsEarnedEvent(UUID.randomUUID(), owner, 5, "PARKING_UPLOAD", 15,
                null, NOW));

        assertThat(notifications.findRecentByUserId(owner, 10)).hasSize(3)
                .extracting(n -> n.metadata().get("messageKey"))
                .containsExactlyInAnyOrder("spotPublished", "pointEarned", "pointEarned");
        assertThat(notifications.findById(NotificationApplicationService.spotPublishedNoticeId(activation.eventId())))
                .get().satisfies(n -> assertThat(n.metadata()).doesNotContainKey("points"));
    }

    /** A reward is never lost: one that finds no publication notice of its user to join is announced on its own. */
    @Test
    void anUploadRewardThatCannotJoinANoticeIsAnnouncedOnItsOwn() {
        UUID owner = UUID.randomUUID();
        UUID someoneElse = UUID.randomUUID();
        ParkingSpotActivatedEvent activation = activated(UUID.randomUUID(), owner);
        service.handleParkingSpotActivated(activation);

        service.handlePointsEarned(uploadReward(someoneElse, 5, 5, activation.eventId()));
        UUID legacyCreation = UUID.randomUUID();
        service.handlePointsEarned(uploadReward(owner, 5, 5, legacyCreation));
        service.handlePointsEarned(uploadReward(owner, 5, 10, legacyCreation));

        assertThat(notifications.findRecentByUserId(someoneElse, 10)).singleElement()
                .satisfies(n -> assertThat(n.metadata()).containsEntry("messageKey", "pointEarned"));
        assertThat(notifications.findRecentByUserId(owner, 10))
                .extracting(n -> n.metadata().get("messageKey"))
                .containsExactlyInAnyOrder("spotPublished", "pointEarned", "pointEarned");
        assertThat(notifications.findById(NotificationApplicationService.spotPublishedNoticeId(activation.eventId())))
                .get().satisfies(n -> assertThat(n.metadata()).doesNotContainKey("points"));
    }

    /** A publication notice says once what the share earned: a second reward for it keeps its own notice. */
    @Test
    void aSecondUploadRewardForTheSamePublicationKeepsItsOwnNotice() {
        UUID owner = UUID.randomUUID();
        ParkingSpotActivatedEvent activation = activated(UUID.randomUUID(), owner);
        service.handleParkingSpotActivated(activation);
        service.handlePointsEarned(uploadReward(owner, 5, 5, activation.eventId()));

        service.handlePointsEarned(uploadReward(owner, 7, 12, activation.eventId()));

        assertThat(notifications.findById(NotificationApplicationService.spotPublishedNoticeId(activation.eventId())))
                .get().satisfies(n -> assertThat(n.metadata()).containsEntry("points", "5")
                        .containsEntry("totalPoints", "5"));
        assertThat(notifications.findRecentByUserId(owner, 10))
                .extracting(n -> n.metadata().get("messageKey"))
                .containsExactlyInAnyOrder("spotPublished", "pointEarned");
    }

    /** A publication is never lost either: one that finds another user's notice under its id stands on its own. */
    @Test
    void aPublicationThatCannotJoinARewardNoticeIsAnnouncedOnItsOwn() {
        UUID owner = UUID.randomUUID();
        UUID someoneElse = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();
        ParkingSpotActivatedEvent activation = activated(spotId, owner);
        service.handlePointsEarned(uploadReward(someoneElse, 5, 5, activation.eventId()));

        service.handleParkingSpotActivated(activation);

        assertThat(notifications.findRecentByUserId(owner, 10)).singleElement().satisfies(n ->
                assertThat(n.metadata()).containsEntry("messageKey", "spotPublished")
                        .containsEntry("deeplink", "/spots/" + spotId)
                        .doesNotContainKey("points"));
        assertThat(notifications.findRecentByUserId(someoneElse, 10)).singleElement()
                .satisfies(n -> assertThat(n.metadata()).containsEntry("messageKey", "pointEarned"));
    }

    /**
     * Inbox rows are deleted after the retention period and notifications are kept. A publication replayed after
     * that (a dead-letter replay, an offset reset) meets the notice it created and leaves it as it is.
     */
    @Test
    void aPublicationReplayedAfterItsInboxRowsExpiredKeepsTheOneNotice() {
        UUID owner = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();
        register(owner, "ExponentPushToken[replayed]");
        ParkingSpotActivatedEvent activation = activated(spotId, owner);
        service.handleParkingSpotActivated(activation);
        service.handlePointsEarned(uploadReward(owner, 5, 5, activation.eventId()));
        Notification joined = notifications.findRecentByUserId(owner, 10).get(0);
        service.markRead(owner, joined.id());
        inbox.claimed.clear();

        service.handleParkingSpotActivated(activation);

        assertThat(notifications.findRecentByUserId(owner, 10)).singleElement().satisfies(n -> {
            assertThat(n.id()).isEqualTo(joined.id());
            assertThat(n.body()).isEqualTo("Paylaştığınız park yeri yayınlandı ve 5 puan kazandınız.");
            assertThat(n.metadata()).containsEntry("messageKey", "spotPublished")
                    .containsEntry("points", "5")
                    .containsEntry("deeplink", "/spots/" + spotId);
            assertThat(n.status()).isEqualTo(NotificationStatus.READ);
        });
        assertThat(outbox.events).as("no second notification event").hasSize(1);
        assertThat(deliveryAttempts.byId).as("no second push").hasSize(1);
    }

    /** The reward can come after the key expired as well; it still joins the publication notice. */
    @Test
    void anUploadRewardThatComesAfterTheKeyExpiredStillJoinsThePublishedNotice() {
        UUID owner = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();
        register(owner, "ExponentPushToken[late-reward]");
        ParkingSpotActivatedEvent activation = activated(spotId, owner);
        service.handleParkingSpotActivated(activation);
        Notification published = notifications.findRecentByUserId(owner, 10).get(0);
        inbox.claimed.clear();

        service.handlePointsEarned(uploadReward(owner, 5, 5, activation.eventId()));

        assertThat(notifications.findRecentByUserId(owner, 10)).singleElement().satisfies(n -> {
            assertThat(n.id()).isEqualTo(published.id());
            assertThat(n.type()).isEqualTo(NotificationType.SYSTEM);
            assertThat(n.metadata()).containsEntry("messageKey", "spotPublished")
                    .containsEntry("points", "5")
                    .containsEntry("deeplink", "/spots/" + spotId);
        });
        assertThat(outbox.events).as("no second notification event").hasSize(1);
        assertThat(deliveryAttempts.byId).as("no second push").hasSize(1);
    }

    /**
     * A reward replayed after its inbox rows expired finds its points in the publication notice, so the owner is
     * not told a second time what the share earned.
     */
    @Test
    void anUploadRewardReplayedAfterItsInboxRowsExpiredAddsNothing() {
        UUID owner = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();
        register(owner, "ExponentPushToken[replayed-reward]");
        ParkingSpotActivatedEvent activation = activated(spotId, owner);
        PointsEarnedEvent reward = uploadReward(owner, 5, 5, activation.eventId());
        service.handleParkingSpotActivated(activation);
        service.handlePointsEarned(reward);
        Notification joined = notifications.findRecentByUserId(owner, 10).get(0);
        service.markRead(owner, joined.id());
        inbox.claimed.clear();

        service.handlePointsEarned(reward);

        assertThat(notifications.findRecentByUserId(owner, 10)).singleElement().satisfies(n -> {
            assertThat(n.id()).isEqualTo(joined.id());
            assertThat(n.type()).isEqualTo(NotificationType.SYSTEM);
            assertThat(n.metadata()).containsEntry("messageKey", "spotPublished")
                    .containsEntry("points", "5")
                    .containsEntry("deeplink", "/spots/" + spotId);
            assertThat(n.status()).isEqualTo(NotificationStatus.READ);
        });
        assertThat(outbox.events).as("no second notification event").hasSize(1);
        assertThat(deliveryAttempts.byId).as("no second push").hasSize(1);
    }

    /** The same holds for a reward whose publication never came: its replay finds the notice it wrote. */
    @Test
    void anUploadRewardWithoutItsPublicationReplayedAfterItsInboxRowsExpiredAddsNothing() {
        UUID owner = UUID.randomUUID();
        register(owner, "ExponentPushToken[replayed-reward-alone]");
        PointsEarnedEvent reward = uploadReward(owner, 5, 5, UUID.randomUUID());
        service.handlePointsEarned(reward);
        Notification announced = notifications.findRecentByUserId(owner, 10).get(0);
        inbox.claimed.clear();

        service.handlePointsEarned(reward);

        assertThat(notifications.findRecentByUserId(owner, 10)).singleElement().satisfies(n -> {
            assertThat(n.id()).isEqualTo(announced.id());
            assertThat(n.type()).isEqualTo(NotificationType.POINT_EARNED);
            assertThat(n.metadata()).containsEntry("messageKey", "pointEarned").containsEntry("points", "5");
        });
        assertThat(outbox.events).as("no second notification event").hasSize(1);
        assertThat(deliveryAttempts.byId).as("no second push").hasSize(1);
    }

    /** The owner was erased after parking-service wrote the event, or parking-service named its sentinel. */
    @Test
    void publishedSpotOfAnErasedOwnerCreatesNothing() {
        UUID erased = UUID.randomUUID();
        ownerFence.erased.add(erased);
        ParkingSpotActivatedEvent activation = activated(UUID.randomUUID(), erased);
        ParkingSpotActivatedEvent rewardFirst = activated(UUID.randomUUID(), erased);

        service.handleParkingSpotActivated(activation);
        service.handlePointsEarned(uploadReward(erased, 5, 5, activation.eventId()));
        service.handlePointsEarned(uploadReward(erased, 5, 5, rewardFirst.eventId()));
        service.handleParkingSpotActivated(rewardFirst);
        service.handleParkingSpotActivated(activated(UUID.randomUUID(),
                NotificationApplicationService.ERASED_OWNER_SENTINEL));

        assertThat(notifications.byId).isEmpty();
        assertThat(outbox.events).isEmpty();
        assertThat(deliveryAttempts.byId).isEmpty();
        assertThat(inbox.claimed).as("no per-activation key is kept for an erased owner")
                .doesNotContain(NotificationApplicationService.spotPublishedNoticeKey(activation.eventId()),
                        NotificationApplicationService.spotPublishedNoticeKey(rewardFirst.eventId()));
    }

    /** A contract break is refused before the inbox claim, so the record is retried and dead-lettered. */
    @Test
    void publicationWithoutOwnerOrSpotIsRefusedWithoutClaimingIt() {
        ParkingSpotActivatedEvent noOwner = activated(UUID.randomUUID(), null);
        ParkingSpotActivatedEvent noSpot = activated(null, UUID.randomUUID());

        assertThatThrownBy(() -> service.handleParkingSpotActivated(noOwner))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> service.handleParkingSpotActivated(noSpot))
                .isInstanceOf(IllegalArgumentException.class);

        assertThat(notifications.byId).isEmpty();
        assertThat(inbox.tryClaim(noOwner.eventId(), "probe", NOW)).isTrue();
        assertThat(inbox.tryClaim(noSpot.eventId(), "probe", NOW)).isTrue();
    }

    @Test
    void marksOwnNotificationRead() {
        UUID user = UUID.randomUUID();
        service.handleUserLevelChanged(new UserLevelChangedEvent(UUID.randomUUID(), user, 1, 2, 100, NOW));
        Notification created = notifications.findRecentByUserId(user, 10).get(0);

        Notification read = service.markRead(user, created.id());

        assertThat(read.status()).isEqualTo(NotificationStatus.READ);
        assertThat(read.readAt()).isEqualTo(NOW);
    }

    @Test
    void cannotMarkAnotherUsersNotificationRead() {
        UUID owner = UUID.randomUUID();
        UUID otherUser = UUID.randomUUID();
        service.handleUserLevelChanged(new UserLevelChangedEvent(UUID.randomUUID(), owner, 1, 2, 100, NOW));
        Notification created = notifications.findRecentByUserId(owner, 10).get(0);

        assertThatThrownBy(() -> service.markRead(otherUser, created.id()))
                .isInstanceOf(NotificationException.class)
                .extracting(e -> ((NotificationException) e).errorCode())
                .isEqualTo(NotificationErrorCode.NOTIFICATION_NOT_FOUND);
    }

    @Test
    void preferencesDefaultThenUpdate() {
        UUID user = UUID.randomUUID();

        NotificationPreference defaults = service.getMyPreferences(user);
        assertThat(defaults.pushEnabled()).isTrue();
        assertThat(defaults.emailEnabled()).isTrue();
        assertThat(defaults.inAppEnabled()).isTrue();
        assertThat(preferences.byUser).isEmpty(); // read did not persist

        NotificationPreference updated = service.updateMyPreferences(user,
                new UpdatePreferencesCommand(null, false, null));

        assertThat(updated.emailEnabled()).isFalse();
        assertThat(updated.pushEnabled()).isTrue(); // the notifications switch, unchanged
        assertThat(updated.inAppEnabled()).isTrue(); // unchanged
        assertThat(preferences.byUser).containsKey(user);
    }

    /** A return check handed out again after a failed completion does not notify twice for the same return. */
    @Test
    void smartReturnAvailabilityIsCreatedOncePerExpectedReturn() {
        UUID user = UUID.randomUUID();
        Instant expectedReturn = NOW.plusSeconds(900);

        assertThat(service.createSmartReturnParkingAvailable(user, "Ev", expectedReturn)).isNotNull();
        assertThat(service.createSmartReturnParkingAvailable(user, "Ev", expectedReturn)).isNull();
        service.createSmartReturnParkingAvailable(user, "Ev", expectedReturn.plusSeconds(86_400));

        assertThat(notifications.findRecentByUserId(user, 10)).hasSize(2);
    }

    @Test
    void createsSmartReturnPromptNotification() {
        UUID user = UUID.randomUUID();

        service.createSmartReturnPrompt(user);

        assertThat(notifications.findRecentByUserId(user, 10)).singleElement()
                .satisfies(n -> {
                    assertThat(n.type()).isEqualTo(NotificationType.SMART_RETURN_PROMPT);
                    assertThat(n.title()).contains("araç");
                    assertThat(n.body()).contains("park kontrolü");
                    assertThat(n.metadata()).containsEntry("action", "SMART_RETURN_TODAY")
                            .containsEntry("messageKey", "smartReturnPrompt")
                            .containsEntry("deeplink", "/profile?section=smart-return");
                });
    }

    @Test
    void createsSmartReturnAvailabilityNotificationWithoutHomeAddress() {
        UUID user = UUID.randomUUID();

        service.createSmartReturnParkingAvailable(user, "Exact Home Street 1");

        assertThat(notifications.findRecentByUserId(user, 10)).singleElement()
                .satisfies(n -> {
                    assertThat(n.type()).isEqualTo(NotificationType.SMART_RETURN_AVAILABLE);
                    assertThat(n.body()).contains("Kayıtlı ev alanınızın");
                    assertThat(n.body()).doesNotContain("Exact Home Street 1");
                    assertThat(n.body()).doesNotContain("38.4237");
                    assertThat(n.metadata()).containsEntry("action", "SMART_RETURN_MAP")
                            .containsEntry("messageKey", "smartReturnAvailable")
                            .containsEntry("deeplink", "/map?smartReturn=1");
                    assertThat(n.metadata().values()).noneMatch(value -> value.contains("Exact Home Street 1"));
                });
    }

    private DeviceToken register(UUID userId, String token) {
        return service.registerDeviceToken(new RegisterDeviceTokenCommand(userId, token, DevicePlatform.ANDROID));
    }

    // --- Fakes -----------------------------------------------------------

    private static final class FakeOwnerFence implements NotificationOwnerFence {
        private final Set<UUID> erased = new HashSet<>();

        @Override
        public boolean admitWrite(UUID userId) {
            return !erased.contains(userId);
        }

        @Override
        public void holdForErasure(UUID userId) {
            // Locking is an adapter concern; the fake only models the erased set.
        }
    }

    private static final class FakeUserLocalePort implements UserLocalePort {
        NotificationLocale locale = NotificationLocale.DEFAULT;

        @Override
        public NotificationLocale resolvePreferredLocale(UUID userId) {
            return locale;
        }
    }

    private static final class FakeNotificationRepository implements NotificationRepository {
        private final Map<UUID, Notification> byId = new HashMap<>();

        @Override
        public Notification save(Notification notification) {
            byId.put(notification.id(), notification);
            return notification;
        }

        @Override
        public Optional<Notification> findById(UUID id) {
            return Optional.ofNullable(byId.get(id));
        }

        @Override
        public List<Notification> findRecentByUserId(UUID userId, int limit) {
            return byId.values().stream()
                    .filter(n -> n.userId().equals(userId))
                    .limit(limit)
                    .toList();
        }

        @Override
        public long countUnreadByUserId(UUID userId) {
            return byId.values().stream()
                    .filter(n -> n.userId().equals(userId) && n.status() != NotificationStatus.READ)
                    .count();
        }

        @Override
        public int markAllReadByUserId(UUID userId, Instant readAt) {
            List<Notification> unread = byId.values().stream()
                    .filter(n -> n.userId().equals(userId) && n.status() != NotificationStatus.READ)
                    .toList();
            unread.forEach(n -> n.markRead(readAt));
            return unread.size();
        }

        @Override
        public boolean rewriteContent(UUID id, UUID userId, NotificationType type, String title, String body,
                                      Map<String, String> metadata) {
            Notification existing = byId.get(id);
            if (existing == null || !existing.userId().equals(userId)) {
                return false;
            }
            byId.put(id, new Notification(id, userId, type, existing.channel(), title, body, metadata,
                    existing.status(), existing.createdAt(), existing.readAt(), existing.version()));
            return true;
        }
    }

    private static final class FakeDeviceTokenRepository implements DeviceTokenRepository, DeviceTokenHandover {
        private final Map<UUID, DeviceToken> byId = new HashMap<>();

        @Override
        public int deactivateForOtherUsers(String token, UUID userId, Instant now) {
            List<DeviceToken> heldByOthers = byId.values().stream()
                    .filter(t -> t.token().equals(token) && !t.userId().equals(userId) && t.active())
                    .toList();
            heldByOthers.forEach(t -> t.deactivate(now));
            return heldByOthers.size();
        }

        @Override
        public DeviceToken save(DeviceToken deviceToken) {
            byId.put(deviceToken.id(), deviceToken);
            return deviceToken;
        }

        @Override
        public Optional<DeviceToken> findById(UUID id) {
            return Optional.ofNullable(byId.get(id));
        }

        @Override
        public Optional<DeviceToken> findByUserIdAndToken(UUID userId, String token) {
            return byId.values().stream()
                    .filter(t -> t.userId().equals(userId) && t.token().equals(token))
                    .findFirst();
        }

        @Override
        public List<DeviceToken> findActiveByUserId(UUID userId) {
            return byId.values().stream()
                    .filter(t -> t.userId().equals(userId) && t.active())
                    .toList();
        }
    }

    private static final class FakeDeliveryAttemptRepository implements NotificationDeliveryAttemptRepository {
        private final Map<UUID, NotificationDeliveryAttempt> byId = new HashMap<>();

        @Override
        public NotificationDeliveryAttempt save(NotificationDeliveryAttempt attempt) {
            byId.put(attempt.id(), attempt);
            return attempt;
        }

        @Override
        public List<NotificationDeliveryAttempt> claimDue(Instant now, int limit) {
            return byId.values().stream()
                    .filter(a -> a.status() == DeliveryStatus.PENDING)
                    .filter(a -> a.nextAttemptAt() != null && !a.nextAttemptAt().isAfter(now))
                    .limit(limit)
                    .toList();
        }

        @Override
        public int expirePendingCreatedBefore(Instant cutoff, String reason, Instant now) {
            List<NotificationDeliveryAttempt> stale = byId.values().stream()
                    .filter(a -> a.status() == DeliveryStatus.PENDING && a.createdAt().isBefore(cutoff))
                    .toList();
            stale.forEach(a -> a.markSkipped(reason, now));
            return stale.size();
        }

        @Override
        public boolean existsByNotificationIdAndChannel(UUID notificationId, NotificationChannel channel) {
            return byId.values().stream()
                    .anyMatch(a -> a.notificationId().equals(notificationId) && a.channel() == channel);
        }
    }

    private static final class FakePreferenceRepository implements NotificationPreferenceRepository {
        private final Map<UUID, NotificationPreference> byUser = new HashMap<>();

        @Override
        public NotificationPreference save(NotificationPreference preference) {
            byUser.put(preference.userId(), preference);
            return preference;
        }

        @Override
        public Optional<NotificationPreference> findByUserId(UUID userId) {
            return Optional.ofNullable(byUser.get(userId));
        }
    }

    private static final class FakeInboxRepository implements InboxEventRepository {
        private final java.util.Set<UUID> claimed = java.util.concurrent.ConcurrentHashMap.newKeySet();

        @Override
        public boolean tryClaim(UUID eventId, String eventType, Instant processedAt) {
            return claimed.add(eventId);
        }
    }

    private static final class FakeOutbox implements OutboxEventAppender {
        private final List<NotificationCreatedEvent> events = new ArrayList<>();

        @Override
        public void append(NotificationCreatedEvent event) {
            events.add(event);
        }
    }
}
