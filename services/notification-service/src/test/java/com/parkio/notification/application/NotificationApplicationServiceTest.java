package com.parkio.notification.application;

import com.parkio.notification.application.port.NotificationOwnerFence;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.parkio.notification.application.command.RegisterDeviceTokenCommand;
import com.parkio.notification.application.command.UpdatePreferencesCommand;
import com.parkio.notification.application.event.AppealResolvedEvent;
import com.parkio.notification.application.event.ModerationCaseResolvedEvent;
import com.parkio.notification.application.event.ModerationDecisionReversedEvent;
import com.parkio.notification.application.event.NotificationsSwitchChangedEvent;
import com.parkio.notification.application.event.ParkingSpotActivatedEvent;
import com.parkio.notification.application.event.ParkingSpotClaimUndoneEvent;
import com.parkio.notification.application.event.ParkingSpotRejectedByModeratorEvent;
import com.parkio.notification.application.event.ParkingSessionReminderRequestedEvent;
import com.parkio.notification.application.event.ParkingSpotRejectedEvent;
import com.parkio.notification.application.event.ParkingSpotRejectionAppliedEvent;
import com.parkio.notification.application.event.ParkingSpotReviewFailedEvent;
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
import com.parkio.notification.application.port.InboxEventRepository;
import com.parkio.notification.application.port.NotificationLocks;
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
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Stream;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;
import org.junit.jupiter.params.provider.NullSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.transaction.support.TransactionOperations;

/**
 * Behavioural unit tests for {@link NotificationApplicationService} using in-memory
 * fake ports — no Spring, no DB. Default locale is product default ({@code tr}).
 */
class NotificationApplicationServiceTest {

    private static final Instant NOW = Instant.parse("2026-06-07T12:00:00Z");
    private static final Duration MAX_AGE = Duration.ofMinutes(60);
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
    private FakeHeldDecisionFacts heldFacts;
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
        heldFacts = new FakeHeldDecisionFacts();
        NotificationDeliveryService delivery =
                new NotificationDeliveryService(preferences, deviceTokens, deliveryAttempts, clock, true, MAX_AGE);
        service = new NotificationApplicationService(notifications, deviceTokens, deviceTokens, preferences,
                inbox, outbox, delivery, userLocales, ownerFence, heldFacts, new FakeNotificationLocks(), clock);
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
                UUID.randomUUID(), UserSuspendedEvent.NO_CASE, user, UUID.randomUUID(), NOW, null));
        service.handlePointsEarned(new PointsEarnedEvent(
                UUID.randomUUID(), user, 5, "PARKING_VERIFIED", 25, null, NOW, null));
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
                UUID.randomUUID(), UUID.randomUUID(), user, UUID.randomUUID(), NOW, null));
        service.handlePointsEarned(new PointsEarnedEvent(
                UUID.randomUUID(), user, 5, "PARKING_VERIFIED", 25, null, NOW, null));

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
        service.handlePointsEarned(new PointsEarnedEvent(UUID.randomUUID(), user, 5, "PARKING_VERIFIED", 25, null, NOW, null));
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
                Duration.ofMinutes(5), TransactionOperations.withoutTransaction());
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
                UUID.randomUUID(), UUID.randomUUID(), user, UUID.randomUUID(), NOW, null));

        assertThat(deviceTokens.findActiveByUserId(user)).extracting(DeviceToken::token)
                .containsExactly("token-after");
    }

    private void registerAt(Instant at, UUID user, String token) {
        serviceAt(at).registerDeviceToken(new RegisterDeviceTokenCommand(user, token, DevicePlatform.ANDROID));
    }

    private NotificationApplicationService serviceAt(Instant at) {
        Clock later = Clock.fixed(at, ZoneOffset.UTC);
        return new NotificationApplicationService(notifications, deviceTokens, deviceTokens, preferences, inbox,
                outbox,
                new NotificationDeliveryService(preferences, deviceTokens, deliveryAttempts, later, true, MAX_AGE),
                userLocales, ownerFence, heldFacts, new FakeNotificationLocks(), later);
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
                Duration.ofMinutes(5), TransactionOperations.withoutTransaction());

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
                20, UUID.randomUUID(), NOW, null));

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
                UUID.randomUUID(), user, 100, 85, "MODERATION_PENALTY", UUID.randomUUID(), NOW, null));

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
                UUID.randomUUID(), user, 50, 52, "SPOT_VERIFIED", UUID.randomUUID(), NOW, null));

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

    /**
     * D-B8: moderation's decision on a spot is announced once, by parking-service's applied rejection, which
     * carries the reason and comes whether or not moderation named the owner.
     */
    @Test
    void aModeratorsSpotRejectionIsAnnouncedByItsAppliedRejectionOnly() {
        UUID owner = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();
        ParkingSpotRejectedByModeratorEvent decision = moderatorRejection(spotId, owner);

        service.handleParkingSpotRejectedByModerator(decision);

        assertThat(notifications.byId).isEmpty();
        assertThat(inbox.claimed).contains(decision.eventId());

        service.handleParkingSpotRejectionApplied(
                rejectionApplied(spotId, owner, "MODERATOR", "MANUAL_MODERATOR_REJECTION"));

        assertThat(notifications.findRecentByUserId(owner, 10)).singleElement()
                .satisfies(n -> {
                    assertThat(n.type()).isEqualTo(NotificationType.SYSTEM);
                    assertThat(n.metadata()).containsEntry("messageKey", "spotRejected")
                            .containsEntry("deeplink", "/my-spots");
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
     * A decision the user cannot appeal (RESTORE_USER in their favour) names no case, and neither does an event
     * from before moderation-service sent {@code appealable}. A dismissal tells the user nothing (D-B8).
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

        assertThat(notifications.findRecentByUserId(dismissed, 10)).isEmpty();
        assertThat(notifications.findRecentByUserId(restored, 10)).singleElement()
                .satisfies(n -> assertThat(n.metadata())
                        .containsEntry("messageKey", "accountRestored")
                        .doesNotContainKey("caseId"));
        assertThat(notifications.findRecentByUserId(legacy, 10)).singleElement()
                .satisfies(n -> assertThat(n.metadata())
                        .containsEntry("messageKey", "moderationCaseResolved")
                        .doesNotContainKey("caseId"));
    }

    /**
     * moderation-service names the erasure sentinel where an appeal's or a case's user was erased (D-P7): nobody is
     * behind it, so no notice is created, stored or pushed for it.
     */
    @Test
    void moderationEventsNamingTheErasureSentinelCreateNoNotice() {
        UUID sentinel = NotificationApplicationService.ERASED_OWNER_SENTINEL;

        service.handleAppealResolved(new AppealResolvedEvent(
                UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(), sentinel, true, NOW, true));
        // Without an appeal id (an event from before moderation-service named it) the outcome is told on its own.
        service.handleAppealResolved(new AppealResolvedEvent(
                UUID.randomUUID(), null, UUID.randomUUID(), sentinel, false, NOW, null));
        service.handleModerationCaseResolved(new ModerationCaseResolvedEvent(UUID.randomUUID(), UUID.randomUUID(),
                "USER", sentinel, "DEDUCT_POINTS", UUID.randomUUID(), NOW, true));

        assertThat(notifications.byId).isEmpty();
        assertThat(outbox.events).isEmpty();
        assertThat(deliveryAttempts.byId).isEmpty();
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
        return new ParkingSpotRejectionAppliedEvent(UUID.randomUUID(), spotId, owner, source, reasonCode, NOW,
                null, null);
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
     * The image before D-B8 told the owner about moderation's decision itself, under the per-spot id. An applied
     * rejection that arrives after the upgrade rewrites that notice in place into its own shape, with its read
     * state and without a second push, instead of adding a second notice.
     */
    @Test
    void aNoticeAnEarlierImageWroteForTheModeratorsDecisionIsRewrittenInPlace() {
        UUID owner = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();
        register(owner, "ExponentPushToken[rewrite]");
        Notification first = notifications.save(new Notification(
                NotificationApplicationService.spotRejectionNoticeId(spotId), owner, NotificationType.WARNING,
                NotificationChannel.IN_APP, "Uyarı", "Park yeriniz bir moderatör tarafından reddedildi.",
                Map.of("messageKey", "spotRejectedByModerator", "locale", "tr", "deeplink", "/spots/" + spotId),
                NotificationStatus.SENT, NOW, null, null));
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
        assertThat(outbox.events).as("no second notification event").isEmpty();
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
                activationEventId, NOW, null);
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
                activation.eventId(), NOW, null));
        service.handlePointsEarned(new PointsEarnedEvent(UUID.randomUUID(), owner, 5, "PARKING_UPLOAD", 15,
                null, NOW, null));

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
                new UpdatePreferencesCommand(null, false, false));

        // D-H6 (NOTIF-12): there is no e-mail channel and the in-app list is never off, so neither is settable.
        assertThat(updated.emailEnabled()).isEqualTo(defaults.emailEnabled());
        assertThat(updated.pushEnabled()).isTrue(); // the notifications switch, unchanged
        assertThat(updated.inAppEnabled()).isTrue();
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
                    assertThat(n.body()).contains("dönüş saatinizi seçin");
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

    /**
     * D-B8 (NOTIF-10): one decision is one notice. The points and trust it costs or gives back join that notice in
     * whichever order their events arrive; a refund is never a notice of its own; a level change stays one.
     */
    @Nested
    class OneNoticePerDecision {

        /** A moderator's restore as moderation-service sends it since #993 (D-A5): no case. */
        private UserRestoredEvent moderatorsRestore(UUID user) {
            return new UserRestoredEvent(UUID.randomUUID(), UserSuspendedEvent.NO_CASE, user, UUID.randomUUID(),
                    NOW.plusSeconds(60), null);
        }

        private ModerationCaseResolvedEvent caseDecision(UUID user, String action, Boolean appealable) {
            return caseDecision(user, action, appealable, NOW);
        }

        private ModerationCaseResolvedEvent caseDecision(UUID user, String action, Boolean appealable, Instant at) {
            return new ModerationCaseResolvedEvent(UUID.randomUUID(), UUID.randomUUID(), "USER", user, action,
                    UUID.randomUUID(), at, appealable);
        }

        private ParkingSpotRejectionAppliedEvent byModerator(UUID spotId, UUID owner) {
            return rejectionApplied(spotId, owner, "MODERATOR", "MANUAL_MODERATOR_REJECTION");
        }

        private PointsDeductedEvent deducted(UUID user, long points, String sourceType, UUID relatedEventId,
                                             Boolean refund) {
            return new PointsDeductedEvent(UUID.randomUUID(), user, points, sourceType, 100, relatedEventId, NOW,
                    refund);
        }

        private PointsEarnedEvent givenBack(UUID user, long points, String sourceType, UUID relatedEventId) {
            return new PointsEarnedEvent(UUID.randomUUID(), user, points, sourceType, 100, relatedEventId, NOW,
                    true);
        }

        private TrustScoreUpdatedEvent trust(UUID user, int from, int to, String reason, UUID relatedEventId,
                                             Boolean refund) {
            return new TrustScoreUpdatedEvent(UUID.randomUUID(), user, from, to, reason, relatedEventId, NOW,
                    refund);
        }

        private ModerationDecisionReversedEvent reversal(UUID appealId, UUID caseId, UUID user, String targetType,
                                                         String action) {
            return new ModerationDecisionReversedEvent(ModerationDecisionReversedEvent.eventIdFor(appealId),
                    appealId, caseId, user, targetType, "USER".equals(targetType) ? user : UUID.randomUUID(),
                    action, NOW);
        }

        /** As an older moderation-service image sends it: without {@code accountRestored}. */
        private AppealResolvedEvent appeal(UUID appealId, UUID caseId, UUID user, boolean accepted) {
            return appeal(appealId, caseId, user, accepted, null);
        }

        private AppealResolvedEvent appeal(UUID appealId, UUID caseId, UUID user, boolean accepted,
                                           Boolean accountRestored) {
            return new AppealResolvedEvent(UUID.randomUUID(), appealId, caseId, user, accepted, NOW,
                    accountRestored);
        }

        private ParkingSpotClaimUndoneEvent claimUndone(UUID spotId, UUID owner, UUID claimer) {
            return new ParkingSpotClaimUndoneEvent(UUID.randomUUID(), spotId, owner, claimer,
                    NOW.minusSeconds(120), NOW);
        }

        private Notification onlyNoticeOf(UUID user) {
            List<Notification> notices = notifications.findRecentByUserId(user, 10);
            assertThat(notices).hasSize(1);
            return notices.get(0);
        }

        @Test
        void aDismissedReportAndAnApprovedSpotReviewTellNobodyAnything() {
            UUID reported = UUID.randomUUID();
            ModerationCaseResolvedEvent dismissed = caseDecision(reported, "APPROVE", false);

            service.handleModerationCaseResolved(dismissed);
            service.handleModerationCaseResolved(new ModerationCaseResolvedEvent(UUID.randomUUID(),
                    UUID.randomUUID(), "PARKING_SPOT", UUID.randomUUID(), "APPROVE", UUID.randomUUID(), NOW, false));

            assertThat(notifications.byId).isEmpty();
            assertThat(inbox.claimed).contains(dismissed.eventId());
        }

        /** A moderator's rejection and its penalty points and trust: one warning, whichever event comes first. */
        @Test
        void aSpotRejectionAndItsPenaltyGiveOneNoticeInEitherOrder() {
            UUID rejectedFirst = UUID.randomUUID();
            UUID penaltyFirst = UUID.randomUUID();
            register(rejectedFirst, "ExponentPushToken[rejected-first]");
            register(penaltyFirst, "ExponentPushToken[penalty-first]");
            ParkingSpotRejectionAppliedEvent a = byModerator(UUID.randomUUID(), rejectedFirst);
            ParkingSpotRejectionAppliedEvent b = byModerator(UUID.randomUUID(), penaltyFirst);

            service.handleParkingSpotRejectionApplied(a);
            service.handlePointsDeducted(deducted(rejectedFirst, 10, "PENALTY_ILLEGAL_RISK", a.eventId(), null));
            service.handleTrustScoreUpdated(trust(rejectedFirst, 80, 70, "TRUST_SPOT_REJECTED_OWNER", a.eventId(),
                    false));
            service.handleTrustScoreUpdated(trust(penaltyFirst, 80, 70, "TRUST_SPOT_REJECTED_OWNER", b.eventId(),
                    null));
            service.handlePointsDeducted(deducted(penaltyFirst, 10, "PENALTY_ILLEGAL_RISK", b.eventId(), false));
            service.handleParkingSpotRejectionApplied(b);

            for (ParkingSpotRejectionAppliedEvent rejection : List.of(a, b)) {
                assertThat(onlyNoticeOf(rejection.ownerUserId())).satisfies(n -> {
                    assertThat(n.type()).isEqualTo(NotificationType.WARNING);
                    assertThat(n.title()).isEqualTo("Paylaşımınız reddedildi");
                    assertThat(n.body()).contains("moderatör", "10 puan", "80", "70");
                    assertThat(n.metadata()).containsEntry("messageKey", "spotRejectedPenalty")
                            .containsEntry("points", "10")
                            .containsEntry("previousScore", "80")
                            .containsEntry("newScore", "70")
                            .containsEntry("source", "MODERATOR")
                            .containsEntry("reasonCode", "MANUAL_MODERATOR_REJECTION")
                            .containsEntry("parkingSpotId", rejection.parkingSpotId().toString())
                            .containsEntry("deeplink", "/my-spots");
                });
            }
            assertThat(outbox.events).as("one notification event per owner").hasSize(2);
            assertThat(deliveryAttempts.byId).as("one push per owner").hasSize(2);
        }

        /** The decision's key expires with the inbox rows and its notice does not: a replay adds nothing. */
        @Test
        void aDecisionReplayedAfterItsInboxRowsExpiredLeavesItsNoticeAsItIs() {
            UUID owner = UUID.randomUUID();
            register(owner, "ExponentPushToken[replayed-decision]");
            ParkingSpotRejectionAppliedEvent rejection = byModerator(UUID.randomUUID(), owner);
            PointsDeductedEvent points = deducted(owner, 10, "PENALTY_ILLEGAL_RISK", rejection.eventId(), null);
            TrustScoreUpdatedEvent trust = trust(owner, 80, 70, "TRUST_SPOT_REJECTED_OWNER", rejection.eventId(),
                    null);
            service.handleParkingSpotRejectionApplied(rejection);
            service.handlePointsDeducted(points);
            service.handleTrustScoreUpdated(trust);
            Notification notice = onlyNoticeOf(owner);
            service.markRead(owner, notice.id());
            Notification read = onlyNoticeOf(owner);
            inbox.claimed.clear();

            service.handleTrustScoreUpdated(trust);
            service.handleParkingSpotRejectionApplied(rejection);
            service.handlePointsDeducted(points);

            assertThat(onlyNoticeOf(owner)).isSameAs(read);
            assertThat(read.status()).isEqualTo(NotificationStatus.READ);
            assertThat(outbox.events).hasSize(1);
            assertThat(deliveryAttempts.byId).hasSize(1);
        }

        /** C5: a moderator's rejection that reached the share after it had ended says so. */
        @Test
        void aRejectionThatReachedTheShareAfterItEndedSaysSo() {
            UUID owner = UUID.randomUUID();
            UUID spotId = UUID.randomUUID();

            service.handleParkingSpotRejectionApplied(new ParkingSpotRejectionAppliedEvent(UUID.randomUUID(),
                    spotId, owner, "MODERATOR", "MANUAL_MODERATOR_REJECTION", NOW, true, true));

            assertThat(onlyNoticeOf(owner)).satisfies(n -> {
                assertThat(n.type()).isEqualTo(NotificationType.SYSTEM);
                assertThat(n.body()).contains("sona erdikten sonra").doesNotContain("puan");
                assertThat(n.metadata()).containsEntry("messageKey", "spotRejected")
                        .containsEntry("appliedAfterEnd", "true");
            });
        }

        /** C17: a share rejected before it was published costs nothing, so its notice names no penalty. */
        @Test
        void aRejectionThatChargedNothingNamesNoPenalty() {
            UUID owner = UUID.randomUUID();
            userLocales.locale = NotificationLocale.EN;

            service.handleParkingSpotRejectionApplied(new ParkingSpotRejectionAppliedEvent(UUID.randomUUID(),
                    UUID.randomUUID(), owner, "MODERATOR", "LEGALITY_CONCERN", NOW, false, false));

            assertThat(onlyNoticeOf(owner)).satisfies(n -> {
                assertThat(n.type()).isEqualTo(NotificationType.SYSTEM);
                assertThat(n.body()).isEqualTo(
                        "The parking spot you shared was rejected by a moderator. You can see why in My spots.");
                assertThat(n.metadata()).containsEntry("messageKey", "spotRejected")
                        .doesNotContainKeys("points", "newScore", "appliedAfterEnd", "wasPublished");
            });
        }

        /**
         * PG-11: a moderator took down a spot that was live. The notice says where the reason and the appeal are, and
         * tells the apps by a key of its own, because the refusal of a share still in review cannot be appealed.
         */
        @Test
        void theRemovalOfAPublishedSpotNamesTheAppeal() {
            UUID removed = UUID.randomUUID();
            UUID unknown = UUID.randomUUID();
            userLocales.locale = NotificationLocale.EN;

            service.handleParkingSpotRejectionApplied(new ParkingSpotRejectionAppliedEvent(UUID.randomUUID(),
                    UUID.randomUUID(), removed, "MODERATOR", "MANUAL_MODERATOR_REJECTION", NOW, false, true));
            // As an older parking-service sends it, without the two fields.
            service.handleParkingSpotRejectionApplied(new ParkingSpotRejectionAppliedEvent(UUID.randomUUID(),
                    UUID.randomUUID(), unknown, "MODERATOR", "MANUAL_MODERATOR_REJECTION", NOW, null, null));

            assertThat(onlyNoticeOf(removed)).satisfies(n -> {
                assertThat(n.body()).isEqualTo("The parking spot you shared was rejected by a moderator."
                        + " You can see the reason in My reports and appeal the decision there.");
                assertThat(n.metadata()).containsEntry("messageKey", "spotRejected")
                        .containsEntry("wasPublished", "true");
            });
            assertThat(onlyNoticeOf(unknown)).satisfies(n -> {
                assertThat(n.body()).endsWith(" You can see why in My spots.");
                assertThat(n.metadata()).doesNotContainKey("wasPublished");
            });
        }

        /** A penalty on the account joins the case's decision, which keeps the case for the appeal. */
        @Test
        void aPenaltyOnTheAccountJoinsItsDecisionInEitherOrder() {
            UUID decisionFirst = UUID.randomUUID();
            UUID penaltyFirst = UUID.randomUUID();
            ModerationCaseResolvedEvent deduct = caseDecision(decisionFirst, "DEDUCT_POINTS", true);
            ModerationCaseResolvedEvent reduce = caseDecision(penaltyFirst, "REDUCE_TRUST", true);

            service.handleModerationCaseResolved(deduct);
            service.handlePointsDeducted(deducted(decisionFirst, 25, "PENALTY_SPAM", deduct.eventId(), null));
            service.handleTrustScoreUpdated(trust(penaltyFirst, 60, 45, "TRUST_MODERATION_PENALTY",
                    reduce.eventId(), null));
            service.handleModerationCaseResolved(reduce);

            assertThat(onlyNoticeOf(decisionFirst)).satisfies(n -> {
                assertThat(n.type()).isEqualTo(NotificationType.WARNING);
                assertThat(n.body()).contains("25 puan");
                assertThat(n.metadata()).containsEntry("messageKey", "moderationPenalty")
                        .containsEntry("points", "25")
                        .containsEntry("caseId", deduct.caseId().toString())
                        .containsEntry("deeplink", "/reports");
            });
            assertThat(onlyNoticeOf(penaltyFirst)).satisfies(n -> {
                assertThat(n.type()).isEqualTo(NotificationType.WARNING);
                assertThat(n.body()).contains("60", "45");
                assertThat(n.metadata()).containsEntry("messageKey", "moderationPenalty")
                        .containsEntry("previousScore", "60")
                        .containsEntry("newScore", "45")
                        .containsEntry("caseId", reduce.caseId().toString());
            });
            assertThat(outbox.events).hasSize(2);
        }

        /**
         * A moderator's suspension is one warning that names its case for the appeal; the suspension event itself
         * still ends the user's sessions on their devices.
         */
        @Test
        void aModeratorsSuspensionIsOneNoticeThatNamesItsCase() {
            UUID decisionFirst = UUID.randomUUID();
            UUID suspensionFirst = UUID.randomUUID();
            register(decisionFirst, "ExponentPushToken[suspended]");
            ModerationCaseResolvedEvent a = caseDecision(decisionFirst, "SUSPEND_USER", true);
            ModerationCaseResolvedEvent b = caseDecision(suspensionFirst, "SUSPEND_USER", true);

            service.handleModerationCaseResolved(a);
            service.handleUserSuspended(new UserSuspendedEvent(UUID.randomUUID(), a.caseId(), decisionFirst,
                    UUID.randomUUID(), NOW, null));
            service.handleUserSuspended(new UserSuspendedEvent(UUID.randomUUID(), b.caseId(), suspensionFirst,
                    UUID.randomUUID(), NOW, null));
            service.handleModerationCaseResolved(b);

            for (ModerationCaseResolvedEvent decision : List.of(a, b)) {
                assertThat(onlyNoticeOf(decision.targetId())).satisfies(n -> {
                    assertThat(n.type()).isEqualTo(NotificationType.WARNING);
                    assertThat(n.body()).isEqualTo("Kararı Raporlarım sayfasında görebilirsiniz.");
                    assertThat(n.metadata()).containsEntry("messageKey", "accountSuspended")
                            .containsEntry("caseId", decision.caseId().toString())
                            .containsEntry("deeplink", "/reports");
                });
            }
            assertThat(deviceTokens.findActiveByUserId(decisionFirst)).isEmpty();
        }

        @Test
        void aModeratorsRestorationIsOneNotice() {
            UUID user = UUID.randomUUID();
            ModerationCaseResolvedEvent restore = caseDecision(user, "RESTORE_USER", false);

            service.handleUserRestored(new UserRestoredEvent(UUID.randomUUID(), restore.caseId(), user,
                    UUID.randomUUID(), NOW, null));
            service.handleModerationCaseResolved(restore);

            assertThat(onlyNoticeOf(user)).satisfies(n -> {
                assertThat(n.type()).isEqualTo(NotificationType.SYSTEM);
                assertThat(n.metadata()).containsEntry("messageKey", "accountRestored")
                        .containsEntry("deeplink", "/profile")
                        .doesNotContainKey("caseId");
            });
        }

        /**
         * The admin panel's suspension and restoration have no decision event behind them, so they are still told:
         * with the case moderation-service records for the suspension (C3), or without one from an older image. Only
         * a suspension with its case has a decision the user can look up.
         */
        @Test
        void theAdminPanelsSuspensionAndRestorationAreStillTold() {
            UUID olderImage = UUID.randomUUID();
            UUID withCase = UUID.randomUUID();
            UUID adminCase = UUID.randomUUID();

            service.handleUserSuspended(new UserSuspendedEvent(UUID.randomUUID(), UserSuspendedEvent.NO_CASE,
                    olderImage, UUID.randomUUID(), NOW, null));
            service.handleUserRestored(new UserRestoredEvent(UUID.randomUUID(), UserSuspendedEvent.NO_CASE,
                    olderImage, UUID.randomUUID(), NOW.plusSeconds(60), null));
            service.handleUserSuspended(new UserSuspendedEvent(UUID.randomUUID(), adminCase, withCase,
                    UUID.randomUUID(), NOW, "ADMIN_PANEL"));

            assertThat(notifications.findRecentByUserId(olderImage, 10))
                    .extracting(n -> n.metadata().get("messageKey"))
                    .containsExactlyInAnyOrder("accountSuspended", "accountRestored");
            assertThat(notifications.findRecentByUserId(olderImage, 10))
                    .allSatisfy(n -> assertThat(n.metadata()).doesNotContainKey("caseId"));
            assertThat(notifications.findRecentByUserId(olderImage, 10)).extracting(Notification::body)
                    .containsExactlyInAnyOrder("Hesabınız moderasyon tarafından askıya alındı.",
                            "Hesabınız yeniden etkinleştirildi.");
            assertThat(onlyNoticeOf(withCase)).satisfies(n -> {
                assertThat(n.body()).isEqualTo("Kararı Raporlarım sayfasında görebilirsiniz.");
                assertThat(n.metadata()).containsEntry("messageKey", "accountSuspended")
                        .containsEntry("caseId", adminCase.toString());
            });
        }

        /** auth-service's one-off re-emission of an old suspension ends sessions as before and is no news. */
        @Test
        void aReemittedSuspensionEndsTheSessionsButIsNoNews() {
            UUID user = UUID.randomUUID();
            Instant suspendedAt = NOW.minusSeconds(3600);
            registerAt(suspendedAt.minusSeconds(60), user, "ExponentPushToken[before-suspension]");

            service.handleUserSuspended(new UserSuspendedEvent(UserSuspendedEvent.reemissionEventId(user,
                    suspendedAt), UserSuspendedEvent.NO_CASE, user, UserSuspendedEvent.NO_CASE, suspendedAt, null));

            assertThat(notifications.findRecentByUserId(user, 10)).isEmpty();
            assertThat(deviceTokens.findActiveByUserId(user)).isEmpty();
        }

        /**
         * Review of #988 (D-B8): a suspension the user was already told of is no news when it comes again, while no
         * restoration was told since: auth-service's re-emission, a re-emission under an id this service does not
         * derive (no moderator, the suspension time unknown), or the event replayed after its inbox row expired. A
         * new suspension after a restoration is told again.
         */
        @Test
        void aSuspensionAlreadyToldIsNotToldAgainUntilARestoration() {
            UUID user = UUID.randomUUID();
            UserSuspendedEvent suspended = new UserSuspendedEvent(UUID.randomUUID(), UUID.randomUUID(), user,
                    UUID.randomUUID(), NOW, "ADMIN_PANEL");

            service.handleUserSuspended(suspended);
            service.handleUserSuspended(new UserSuspendedEvent(UserSuspendedEvent.reemissionEventId(user, NOW),
                    UserSuspendedEvent.NO_CASE, user, null, NOW, null));
            service.handleUserSuspended(new UserSuspendedEvent(UUID.randomUUID(), UserSuspendedEvent.NO_CASE, user,
                    null, Instant.EPOCH, null));
            inbox.claimed.clear(); // the inbox rows expired (30 days), and the event comes back
            service.handleUserSuspended(suspended);

            assertThat(onlyNoticeOf(user).metadata()).containsEntry("messageKey", "accountSuspended")
                    .containsEntry("caseId", suspended.caseId().toString());

            serviceAt(NOW.plusSeconds(60)).handleUserRestored(new UserRestoredEvent(UUID.randomUUID(),
                    UserSuspendedEvent.NO_CASE, user, UUID.randomUUID(), NOW.plusSeconds(60), null));
            serviceAt(NOW.plusSeconds(120)).handleUserSuspended(new UserSuspendedEvent(UUID.randomUUID(),
                    UUID.randomUUID(), user, UUID.randomUUID(), NOW.plusSeconds(120), "ADMIN_PANEL"));

            assertThat(notifications.findRecentByUserId(user, 10)).extracting(n -> n.metadata().get("messageKey"))
                    .containsExactlyInAnyOrder("accountSuspended", "accountRestored", "accountSuspended");
        }

        /**
         * D-B8 after #993 (D-A5): a moderator's restore sends {@code UserRestored} without a case beside its
         * decision. The account's status is told once per change, whichever of the two comes first.
         */
        @Test
        void aModeratorsRestoreWithoutACaseIsOneNoticeInEitherOrder() {
            UUID decisionFirst = UUID.randomUUID();
            UUID restoredFirst = UUID.randomUUID();
            service.handleModerationCaseResolved(caseDecision(decisionFirst, "SUSPEND_USER", true));
            service.handleModerationCaseResolved(caseDecision(restoredFirst, "SUSPEND_USER", true));

            serviceAt(NOW.plusSeconds(60)).handleModerationCaseResolved(
                    caseDecision(decisionFirst, "RESTORE_USER", false, NOW.plusSeconds(60)));
            serviceAt(NOW.plusSeconds(61)).handleUserRestored(moderatorsRestore(decisionFirst));
            serviceAt(NOW.plusSeconds(60)).handleUserRestored(moderatorsRestore(restoredFirst));
            serviceAt(NOW.plusSeconds(61)).handleModerationCaseResolved(
                    caseDecision(restoredFirst, "RESTORE_USER", false, NOW.plusSeconds(60)));

            assertThat(notifications.findRecentByUserId(decisionFirst, 10)).as("the decision first")
                    .extracting(n -> n.metadata().get("messageKey"))
                    .containsExactlyInAnyOrder("accountSuspended", "accountRestored");
            assertThat(notifications.findRecentByUserId(restoredFirst, 10)).as("UserRestored first")
                    .extracting(n -> n.metadata().get("messageKey"))
                    .containsExactlyInAnyOrder("accountSuspended", "accountRestored");
        }

        /** The admin panel's restore is one notice, also when it comes again after its inbox row expired. */
        @Test
        void anAdminPanelsRestoreIsOneNotice() {
            UUID user = UUID.randomUUID();
            UserRestoredEvent restore = new UserRestoredEvent(UUID.randomUUID(), UserSuspendedEvent.NO_CASE, user,
                    UUID.randomUUID(), NOW.plusSeconds(60), "ADMIN_PANEL");
            service.handleUserSuspended(new UserSuspendedEvent(UUID.randomUUID(), UUID.randomUUID(), user,
                    UUID.randomUUID(), NOW, "ADMIN_PANEL"));

            serviceAt(NOW.plusSeconds(60)).handleUserRestored(restore);
            inbox.claimed.clear(); // the inbox rows expired (30 days), and the event comes back
            serviceAt(NOW.plusSeconds(90)).handleUserRestored(restore);

            assertThat(notifications.findRecentByUserId(user, 10)).extracting(n -> n.metadata().get("messageKey"))
                    .containsExactlyInAnyOrder("accountSuspended", "accountRestored");
        }

        /** Every change of the account's status is told once, whichever source tells it. */
        @Test
        void suspendRestoreSuspendRestoreTellsEachChange() {
            UUID user = UUID.randomUUID();

            service.handleUserSuspended(new UserSuspendedEvent(UUID.randomUUID(), UUID.randomUUID(), user,
                    UUID.randomUUID(), NOW, "ADMIN_PANEL"));
            serviceAt(NOW.plusSeconds(60)).handleModerationCaseResolved(
                    caseDecision(user, "RESTORE_USER", false, NOW.plusSeconds(60)));
            serviceAt(NOW.plusSeconds(61)).handleUserRestored(moderatorsRestore(user));
            ModerationCaseResolvedEvent suspension =
                    caseDecision(user, "SUSPEND_USER", true, NOW.plusSeconds(120));
            serviceAt(NOW.plusSeconds(120)).handleUserSuspended(new UserSuspendedEvent(UUID.randomUUID(),
                    suspension.caseId(), user, UUID.randomUUID(), NOW.plusSeconds(120), null));
            serviceAt(NOW.plusSeconds(121)).handleModerationCaseResolved(suspension);
            serviceAt(NOW.plusSeconds(180)).handleUserRestored(new UserRestoredEvent(UUID.randomUUID(),
                    UserSuspendedEvent.NO_CASE, user, UUID.randomUUID(), NOW.plusSeconds(180), "ADMIN_PANEL"));

            assertThat(notifications.findRecentByUserId(user, 10)).extracting(n -> n.metadata().get("messageKey"))
                    .containsExactlyInAnyOrder("accountSuspended", "accountRestored", "accountSuspended",
                            "accountRestored");
        }

        /** A moderator's suspension, told by its case's decision, is not told again by a suspension sent later. */
        @Test
        void aModeratorsSuspensionToldByItsDecisionIsNotToldAgain() {
            UUID user = UUID.randomUUID();
            ModerationCaseResolvedEvent suspension = caseDecision(user, "SUSPEND_USER", true);

            service.handleModerationCaseResolved(suspension);
            service.handleUserSuspended(new UserSuspendedEvent(UUID.randomUUID(), UserSuspendedEvent.NO_CASE, user,
                    null, Instant.EPOCH, null));

            assertThat(onlyNoticeOf(user).metadata()).containsEntry("messageKey", "accountSuspended")
                    .containsEntry("caseId", suspension.caseId().toString());
        }

        /** An accepted appeal says what it gave back, in one notice, whichever of its events comes first. */
        @Test
        void anAcceptedAppealIsOneNoticeThatSaysWhatWasGivenBack() {
            UUID points = UUID.randomUUID();
            UUID suspended = UUID.randomUUID();
            UUID spotOwner = UUID.randomUUID();
            UUID appealA = UUID.randomUUID();
            UUID caseA = UUID.randomUUID();
            UUID appealB = UUID.randomUUID();
            UUID caseB = UUID.randomUUID();
            UUID appealC = UUID.randomUUID();
            UUID caseC = UUID.randomUUID();

            service.handleAppealResolved(appeal(appealA, caseA, points, true));
            service.handleModerationDecisionReversed(reversal(appealA, caseA, points, "USER", "DEDUCT_POINTS"));
            service.handlePointsEarned(givenBack(points, 25, "PENALTY_SPAM",
                    ModerationDecisionReversedEvent.eventIdFor(appealA)));

            service.handleModerationDecisionReversed(reversal(appealB, caseB, suspended, "USER", "SUSPEND_USER"));
            service.handleUserRestored(new UserRestoredEvent(UUID.randomUUID(), caseB, suspended,
                    UUID.randomUUID(), NOW, null));
            service.handleAppealResolved(appeal(appealB, caseB, suspended, true));

            UUID reversalC = ModerationDecisionReversedEvent.eventIdFor(appealC);
            service.handleTrustScoreUpdated(trust(spotOwner, 70, 80, "TRUST_SPOT_REJECTED_OWNER", reversalC, true));
            service.handlePointsEarned(givenBack(spotOwner, 10, "PENALTY_ILLEGAL_RISK", reversalC));
            service.handleAppealResolved(appeal(appealC, caseC, spotOwner, true));
            service.handleModerationDecisionReversed(reversal(appealC, caseC, spotOwner, "PARKING_SPOT", "REJECT"));

            assertThat(onlyNoticeOf(points)).satisfies(n -> {
                assertThat(n.type()).isEqualTo(NotificationType.SYSTEM);
                assertThat(n.body()).contains("kabul edildi", "25 puan");
                assertThat(n.metadata()).containsEntry("messageKey", "appealAccepted")
                        .containsEntry("points", "25")
                        .containsEntry("deeplink", "/reports");
            });
            assertThat(onlyNoticeOf(suspended)).satisfies(n -> {
                assertThat(n.body()).contains("kabul edildi", "Hesabınız yeniden etkinleştirildi");
                assertThat(n.metadata()).containsEntry("messageKey", "appealAccepted")
                        .containsEntry("accountRestored", "true");
            });
            assertThat(onlyNoticeOf(spotOwner)).satisfies(n -> {
                assertThat(n.body()).contains("10 puan", "70", "80");
                assertThat(n.metadata()).containsEntry("messageKey", "appealAccepted")
                        .containsEntry("points", "10")
                        .containsEntry("previousScore", "70")
                        .containsEntry("newScore", "80");
            });
            assertThat(outbox.events).hasSize(3);
        }

        @Test
        void aRejectedAppealIsToldAsBefore() {
            UUID user = UUID.randomUUID();

            service.handleAppealResolved(appeal(UUID.randomUUID(), UUID.randomUUID(), user, false));

            assertThat(onlyNoticeOf(user)).satisfies(n -> {
                assertThat(n.body()).isEqualTo("İtirazınız reddedildi.");
                assertThat(n.metadata()).containsEntry("messageKey", "appealResolved")
                        .containsEntry("outcome", "rejected");
            });
        }

        /**
         * C3 amendment ("Appeal outcome"): moderation-service's {@code accountRestored} decides. {@code true} tells
         * the account restored, also without the reversal (reversal switched off), and that notice counts for the
         * account's status: a later restore is not told again.
         */
        @Test
        void anAppealThatRestoredTheAccountSaysSoAndALaterRestoreIsNotToldAgain() {
            UUID user = UUID.randomUUID();
            ModerationCaseResolvedEvent suspension = caseDecision(user, "SUSPEND_USER", true);
            service.handleModerationCaseResolved(suspension);

            serviceAt(NOW.plusSeconds(60)).handleAppealResolved(
                    appeal(UUID.randomUUID(), suspension.caseId(), user, true, true));
            serviceAt(NOW.plusSeconds(120)).handleModerationCaseResolved(caseDecision(user, "RESTORE_USER", false));
            serviceAt(NOW.plusSeconds(121)).handleUserRestored(moderatorsRestore(user));

            assertThat(notifications.findRecentByUserId(user, 10)).extracting(n -> n.metadata().get("messageKey"))
                    .containsExactlyInAnyOrder("accountSuspended", "appealAccepted");
            assertThat(noticeOf(user, "appealAccepted")).satisfies(n -> {
                assertThat(n.body()).isEqualTo("İtirazınız kabul edildi. Hesabınız yeniden etkinleştirildi.");
                assertThat(n.metadata()).containsEntry("accountRestored", "true");
            });
        }

        /**
         * {@code false}: the appeal reversed an older suspension while a newer one stands (D-A5). Whichever of its
         * events comes first, the notice says the decision was reversed and a later suspension stays in force. It
         * is no account-status notice, so the moderator's later restore of the newer suspension is told.
         */
        @Test
        void anAppealThatLiftedNothingSaysSoAndALaterRestoreIsTold() {
            UUID reversalFirst = UUID.randomUUID();
            UUID appealFirst = UUID.randomUUID();
            for (UUID user : List.of(reversalFirst, appealFirst)) {
                UUID appealId = UUID.randomUUID();
                ModerationCaseResolvedEvent older = caseDecision(user, "SUSPEND_USER", true);
                service.handleModerationCaseResolved(older);
                serviceAt(NOW.plusSeconds(10)).handleModerationCaseResolved(caseDecision(user, "SUSPEND_USER", true));
                NotificationApplicationService atAppeal = serviceAt(NOW.plusSeconds(60));
                AppealResolvedEvent liftedNothing = appeal(appealId, older.caseId(), user, true, false);
                ModerationDecisionReversedEvent reversed = reversal(appealId, older.caseId(), user, "USER",
                        "SUSPEND_USER");
                if (user.equals(reversalFirst)) {
                    atAppeal.handleModerationDecisionReversed(reversed);
                    atAppeal.handleAppealResolved(liftedNothing);
                } else {
                    atAppeal.handleAppealResolved(liftedNothing);
                    atAppeal.handleModerationDecisionReversed(reversed);
                }
                serviceAt(NOW.plusSeconds(120)).handleModerationCaseResolved(
                        caseDecision(user, "RESTORE_USER", false));
                serviceAt(NOW.plusSeconds(121)).handleUserRestored(moderatorsRestore(user));
            }

            for (UUID user : List.of(reversalFirst, appealFirst)) {
                assertThat(notifications.findRecentByUserId(user, 10)).as("user %s", user)
                        .extracting(n -> n.metadata().get("messageKey"))
                        .containsExactlyInAnyOrder("accountSuspended", "accountSuspended",
                                "appealAcceptedNotRestored", "accountRestored");
                assertThat(noticeOf(user, "appealAcceptedNotRestored")).satisfies(n -> {
                    assertThat(n.body()).isEqualTo("İtirazınız kabul edildi ve askıya alma kararı geri alındı."
                            + " Hesabınız daha sonra verilmiş başka bir kararla askıya alındıysa, o karar"
                            + " geçerliliğini koruyor.");
                    assertThat(n.metadata()).doesNotContainEntry("accountRestored", "true");
                });
            }
        }

        /** An older moderation-service image sends no {@code accountRestored}: a reversed suspension says restored. */
        @Test
        void withoutTheFieldAReversedSuspensionStillSaysRestored() {
            UUID reversalFirst = UUID.randomUUID();
            UUID appealFirst = UUID.randomUUID();
            for (UUID user : List.of(reversalFirst, appealFirst)) {
                UUID appealId = UUID.randomUUID();
                UUID caseId = UUID.randomUUID();
                if (user.equals(reversalFirst)) {
                    service.handleModerationDecisionReversed(reversal(appealId, caseId, user, "USER", "SUSPEND_USER"));
                    service.handleAppealResolved(appeal(appealId, caseId, user, true));
                } else {
                    service.handleAppealResolved(appeal(appealId, caseId, user, true));
                    service.handleModerationDecisionReversed(reversal(appealId, caseId, user, "USER", "SUSPEND_USER"));
                }
            }

            for (UUID user : List.of(reversalFirst, appealFirst)) {
                assertThat(onlyNoticeOf(user)).as("user %s", user).satisfies(n -> {
                    assertThat(n.body()).isEqualTo("İtirazınız kabul edildi. Hesabınız yeniden etkinleştirildi.");
                    assertThat(n.metadata()).containsEntry("messageKey", "appealAccepted")
                            .containsEntry("accountRestored", "true");
                });
            }
        }

        private Notification noticeOf(UUID user, String messageKey) {
            return notifications.findRecentByUserId(user, 10).stream()
                    .filter(n -> messageKey.equals(n.metadata().get("messageKey")))
                    .reduce((a, b) -> {
                        throw new AssertionError("two " + messageKey + " notices for " + user);
                    })
                    .orElseThrow(() -> new AssertionError("no " + messageKey + " notice for " + user));
        }

        /** A level change the refund causes stays its own notice (coordinator rule); the refund joins the appeal. */
        @Test
        void aLevelChangeStaysANoticeOfItsOwn() {
            UUID user = UUID.randomUUID();
            UUID appealId = UUID.randomUUID();

            service.handleAppealResolved(appeal(appealId, UUID.randomUUID(), user, true));
            service.handlePointsEarned(givenBack(user, 40, "PENALTY_FAKE",
                    ModerationDecisionReversedEvent.eventIdFor(appealId)));
            service.handleUserLevelChanged(new UserLevelChangedEvent(UUID.randomUUID(), user, 1, 2, 140, NOW));

            assertThat(notifications.findRecentByUserId(user, 10)).extracting(n -> n.metadata().get("messageKey"))
                    .containsExactlyInAnyOrder("appealAccepted", "levelUp");
        }

        @Test
        void aRefundIsNeverANoticeOfItsOwn() {
            UUID user = UUID.randomUUID();

            service.handlePointsEarned(givenBack(user, 5, "PENALTY_SPAM", null));
            service.handlePointsDeducted(deducted(user, 5, "PARKING_CLAIMED", UUID.randomUUID(), true));
            service.handleTrustScoreUpdated(trust(user, 60, 59, "TRUST_SPOT_VERIFIED_OWNER", UUID.randomUUID(),
                    true));

            assertThat(notifications.findRecentByUserId(user, 10)).isEmpty();
        }

        /** C6/C16: the owner hears once that the spot is open again and what the undo took back; the claimer not. */
        @Test
        void anUndoneClaimTellsTheOwnerOnceAndTheClaimerNothing() {
            UUID owner = UUID.randomUUID();
            UUID claimer = UUID.randomUUID();
            UUID spotId = UUID.randomUUID();
            register(owner, "ExponentPushToken[claim-owner]");
            register(claimer, "ExponentPushToken[claimer]");
            ParkingSpotClaimUndoneEvent undone = claimUndone(spotId, owner, claimer);

            service.handleParkingSpotClaimUndone(undone);
            service.handlePointsDeducted(deducted(claimer, 5, "PARKING_CLAIMED", undone.eventId(), true));
            service.handlePointsDeducted(deducted(owner, 10, "PARKING_CLAIMED", undone.eventId(), true));
            service.handleTrustScoreUpdated(trust(owner, 61, 60, "TRUST_SPOT_CLAIMED_OWNER", undone.eventId(),
                    true));
            service.handleParkingSpotClaimUndone(undone); // redelivery

            assertThat(notifications.findRecentByUserId(claimer, 10)).isEmpty();
            assertThat(onlyNoticeOf(owner)).satisfies(n -> {
                assertThat(n.type()).isEqualTo(NotificationType.SYSTEM);
                assertThat(n.title()).isEqualTo("Park yeriniz yeniden listelendi");
                assertThat(n.body()).contains("10 puan", "61", "60");
                assertThat(n.metadata()).containsEntry("messageKey", "spotClaimUndone")
                        .containsEntry("parkingSpotId", spotId.toString())
                        .containsEntry("points", "10")
                        .containsEntry("newScore", "60")
                        .containsEntry("deeplink", "/spots/" + spotId);
            });
            assertThat(outbox.events).hasSize(1);
            assertThat(deliveryAttempts.byId.values()).singleElement()
                    .satisfies(attempt -> assertThat(attempt.userId()).isEqualTo(owner));
        }

        /**
         * C16 (review of #987): the owner's points taken back before the undo arrives are held, and the undo's
         * notice names them, as it does when the undo comes first. Either order gives the same one notice.
         */
        @Test
        void theUndosNoticeNamesThePointsTakenBackInEitherOrder() {
            UUID spotId = UUID.randomUUID();

            Notification pointsFirst = undoNotice(spotId, true);
            Notification undoFirst = undoNotice(spotId, false);

            for (Notification notice : List.of(pointsFirst, undoFirst)) {
                assertThat(notice.title()).isEqualTo("Park yeriniz yeniden listelendi");
                assertThat(notice.body()).contains("10 puan");
                assertThat(notice.metadata()).containsEntry("messageKey", "spotClaimUndone")
                        .containsEntry("parkingSpotId", spotId.toString())
                        .containsEntry("points", "10");
            }
            assertThat(pointsFirst.body()).isEqualTo(undoFirst.body());
            assertThat(pointsFirst.metadata()).isEqualTo(undoFirst.metadata());
            assertThat(outbox.events).as("one notice per undo").hasSize(2);
            assertThat(heldFacts.held).as("nothing held once the notices exist").isEmpty();
        }

        /**
         * Whichever event of the undo creates the owner's notice folds in what was held: here the trust taken back
         * comes before the undo too. The claimer's points, held as well, are told to nobody and go with them.
         */
        @Test
        void everythingTakenBackBeforeTheUndoJoinsTheOwnersOneNoticeAndTheClaimerHearsNothing() {
            UUID owner = UUID.randomUUID();
            UUID claimer = UUID.randomUUID();
            UUID spotId = UUID.randomUUID();
            register(owner, "ExponentPushToken[claim-owner-late]");
            register(claimer, "ExponentPushToken[claimer-late]");
            ParkingSpotClaimUndoneEvent undone = claimUndone(spotId, owner, claimer);

            service.handlePointsDeducted(deducted(claimer, 5, "PARKING_CLAIMED", undone.eventId(), true));
            service.handlePointsDeducted(deducted(owner, 10, "PARKING_CLAIMED", undone.eventId(), true));
            service.handleTrustScoreUpdated(trust(owner, 61, 60, "TRUST_SPOT_CLAIMED_OWNER", undone.eventId(),
                    true));
            service.handleParkingSpotClaimUndone(undone);
            service.handleParkingSpotClaimUndone(undone); // redelivery

            assertThat(notifications.findRecentByUserId(claimer, 10)).isEmpty();
            assertThat(onlyNoticeOf(owner)).satisfies(n -> {
                assertThat(n.body()).contains("10 puan", "61", "60");
                assertThat(n.metadata()).containsEntry("messageKey", "spotClaimUndone")
                        .containsEntry("parkingSpotId", spotId.toString())
                        .containsEntry("points", "10")
                        .containsEntry("newScore", "60")
                        .containsEntry("deeplink", "/spots/" + spotId);
            });
            assertThat(outbox.events).hasSize(1);
            assertThat(deliveryAttempts.byId.values()).singleElement()
                    .satisfies(attempt -> assertThat(attempt.userId()).isEqualTo(owner));
            assertThat(heldFacts.held).isEmpty();
        }

        /** Points taken back whose undo never comes tell nobody; they stay held until the retention removes them. */
        @Test
        void pointsTakenBackWithoutAnUndoAreHeldAndToldToNobody() {
            UUID owner = UUID.randomUUID();
            UUID decision = UUID.randomUUID();

            service.handlePointsDeducted(deducted(owner, 10, "PARKING_CLAIMED", decision, true));

            assertThat(notifications.byId).isEmpty();
            assertThat(outbox.events).isEmpty();
            assertThat(heldFacts.held).singleElement().satisfies(held -> {
                assertThat(held.decisionId()).isEqualTo(decision);
                assertThat(held.userId()).isEqualTo(owner);
                assertThat(held.facts()).containsExactly(Map.entry("points", "10"));
            });
        }

        /** The owner's notice of an undo, with the owner's points taken back before or after the undo arrived. */
        private Notification undoNotice(UUID spotId, boolean pointsFirst) {
            UUID owner = UUID.randomUUID();
            UUID claimer = UUID.randomUUID();
            ParkingSpotClaimUndoneEvent undone = claimUndone(spotId, owner, claimer);
            PointsDeductedEvent points = deducted(owner, 10, "PARKING_CLAIMED", undone.eventId(), true);
            if (pointsFirst) {
                service.handlePointsDeducted(points);
                service.handleParkingSpotClaimUndone(undone);
            } else {
                service.handleParkingSpotClaimUndone(undone);
                service.handlePointsDeducted(points);
            }
            return onlyNoticeOf(owner);
        }

        @Test
        void theOwnersTrustTakenBackBeforeTheUndoJoinsTheSameNotice() {
            UUID owner = UUID.randomUUID();
            UUID spotId = UUID.randomUUID();
            ParkingSpotClaimUndoneEvent undone = claimUndone(spotId, owner, UUID.randomUUID());

            service.handleTrustScoreUpdated(trust(owner, 61, 60, "TRUST_SPOT_CLAIMED_OWNER", undone.eventId(),
                    true));
            service.handleParkingSpotClaimUndone(undone);

            assertThat(onlyNoticeOf(owner).metadata()).containsEntry("messageKey", "spotClaimUndone")
                    .containsEntry("parkingSpotId", spotId.toString())
                    .containsEntry("newScore", "60")
                    .containsEntry("deeplink", "/spots/" + spotId);
        }

        /** The rule a refund gives back names the decision it belongs to, whichever way the score moved. */
        @Test
        void aClaimsTrustGivenBackIsNeverReadAsAnAppeal() {
            UUID owner = UUID.randomUUID();
            UUID spotId = UUID.randomUUID();
            ParkingSpotClaimUndoneEvent undone = claimUndone(spotId, owner, UUID.randomUUID());
            service.handleParkingSpotClaimUndone(undone);

            service.handleTrustScoreUpdated(trust(owner, 60, 60, "TRUST_SPOT_CLAIMED_OWNER", undone.eventId(),
                    true));

            assertThat(onlyNoticeOf(owner).metadata()).containsEntry("messageKey", "spotClaimUndone")
                    .doesNotContainKey("outcome");
        }

        @Test
        void anUndoneClaimOfAnErasedOwnerTellsNobody() {
            UUID erased = UUID.randomUUID();
            ownerFence.erased.add(erased);

            service.handleParkingSpotClaimUndone(claimUndone(UUID.randomUUID(), erased, UUID.randomUUID()));
            service.handleParkingSpotClaimUndone(claimUndone(UUID.randomUUID(),
                    NotificationApplicationService.ERASED_OWNER_SENTINEL, UUID.randomUUID()));

            assertThat(notifications.byId).isEmpty();
            assertThat(outbox.events).isEmpty();
        }
    }

    /** C23 (MAUTH-12): an ended session stops the pushes of the device it ran on, and tells nobody anything. */
    @Nested
    class EndedSessionsStopPushes {

        private DeviceToken registerIn(Instant at, UUID user, String token, UUID session) {
            return serviceAt(at).registerDeviceToken(
                    new RegisterDeviceTokenCommand(user, token, DevicePlatform.ANDROID, session));
        }

        private UserSessionsRevokedEvent revoked(UUID user, UUID endedSession, Instant at) {
            return new UserSessionsRevokedEvent(UUID.randomUUID(), user,
                    endedSession == null ? "SIGN_OUT_EVERYWHERE" : "ADMIN_ENDED_ONE", endedSession, at);
        }

        private List<String> activeTokens(UUID user) {
            return deviceTokens.findActiveByUserId(user).stream().map(DeviceToken::token).sorted().toList();
        }

        @Test
        void aRegistrationKeepsItsSessionAndARepeatedOneWithAnotherSessionReplacesIt() {
            UUID user = UUID.randomUUID();
            UUID first = UUID.randomUUID();
            UUID second = UUID.randomUUID();

            assertThat(registerIn(NOW, user, "ExponentPushToken[phone]", first).sessionId()).isEqualTo(first);
            assertThat(registerIn(NOW.plusSeconds(60), user, "ExponentPushToken[phone]", second).sessionId())
                    .isEqualTo(second);
            assertThat(registerIn(NOW.plusSeconds(120), user, "ExponentPushToken[phone]", null).sessionId())
                    .as("a registration without a session keeps the one stored").isEqualTo(second);
            assertThat(deviceTokens.findByUserIdAndToken(user, "ExponentPushToken[phone]")).get()
                    .extracting(DeviceToken::sessionId).isEqualTo(second);
        }

        /** Every session at that moment ended: each token registered until then stops, with a session or without. */
        @Test
        void endingEverySessionStopsTheTokensRegisteredUntilThen() {
            UUID user = UUID.randomUUID();
            UUID other = UUID.randomUUID();
            registerIn(NOW.minusSeconds(120), user, "ExponentPushToken[with-session]", UUID.randomUUID());
            registerIn(NOW.minusSeconds(60), user, "ExponentPushToken[without-session]", null);
            registerIn(NOW.plusSeconds(60), user, "ExponentPushToken[signed-in-again]", UUID.randomUUID());
            registerIn(NOW.minusSeconds(60), other, "ExponentPushToken[someone-else]", null);

            serviceAt(NOW.plusSeconds(120)).handleUserSessionsRevoked(revoked(user, null, NOW));

            assertThat(activeTokens(user)).containsExactly("ExponentPushToken[signed-in-again]");
            assertThat(activeTokens(other)).containsExactly("ExponentPushToken[someone-else]");
            assertThat(notifications.byId).isEmpty();
            assertThat(outbox.events).isEmpty();
        }

        /** One session ended: only the tokens registered from it stop; a token without a session cannot be told. */
        @Test
        void endingOneSessionStopsOnlyItsTokens() {
            UUID user = UUID.randomUUID();
            UUID ended = UUID.randomUUID();
            registerIn(NOW.minusSeconds(60), user, "ExponentPushToken[ended]", ended);
            registerIn(NOW.minusSeconds(60), user, "ExponentPushToken[other-session]", UUID.randomUUID());
            registerIn(NOW.minusSeconds(60), user, "ExponentPushToken[no-session]", null);

            service.handleUserSessionsRevoked(revoked(user, ended, NOW));

            assertThat(activeTokens(user))
                    .containsExactly("ExponentPushToken[no-session]", "ExponentPushToken[other-session]");
            assertThat(notifications.byId).isEmpty();
        }

        /** Once per event: a redelivery does not stop a token registered again after the event was applied. */
        @Test
        void aRevocationIsAppliedOncePerEvent() {
            UUID user = UUID.randomUUID();
            UUID ended = UUID.randomUUID();
            registerIn(NOW.minusSeconds(60), user, "ExponentPushToken[phone]", ended);
            UserSessionsRevokedEvent event = revoked(user, ended, NOW);
            service.handleUserSessionsRevoked(event);
            assertThat(activeTokens(user)).isEmpty();
            registerIn(NOW.plusSeconds(60), user, "ExponentPushToken[phone]", ended);

            serviceAt(NOW.plusSeconds(120)).handleUserSessionsRevoked(event);

            assertThat(activeTokens(user)).containsExactly("ExponentPushToken[phone]");
        }
    }

    /**
     * notification-service was away for hours, or an operator redrives its dead letters: what the events tell is no
     * news any more. Each notice says when it happened, so the list shows it at its place, and nobody is pushed.
     */
    @Nested
    class EventsHandledLate {

        static Stream<Arguments> announcements() {
            return Stream.of(
                    told("a level", (s, user, at) -> s.handleUserLevelChanged(
                            new UserLevelChangedEvent(UUID.randomUUID(), user, 1, 2, 100, at))),
                    told("points", (s, user, at) -> s.handlePointsEarned(
                            earned(user, "PARKING_VERIFIED", null, at, null))),
                    told("an upload reward without its publication", (s, user, at) -> s.handlePointsEarned(
                            earned(user, "PARKING_UPLOAD", UUID.randomUUID(), at, null))),
                    told("an upload reward that names no publication", (s, user, at) -> s.handlePointsEarned(
                            earned(user, "PARKING_UPLOAD", null, at, null))),
                    told("an upload reward whose publication told another user", (s, user, at) -> {
                        ParkingSpotActivatedEvent publication = new ParkingSpotActivatedEvent(UUID.randomUUID(),
                                UUID.randomUUID(), UUID.randomUUID(), at);
                        s.handleParkingSpotActivated(publication);
                        s.handlePointsEarned(earned(user, "PARKING_UPLOAD", publication.eventId(), at, null));
                    }),
                    told("a publication whose reward told another user", (s, user, at) -> {
                        UUID publication = UUID.randomUUID();
                        s.handlePointsEarned(earned(UUID.randomUUID(), "PARKING_UPLOAD", publication, at, null));
                        s.handleParkingSpotActivated(
                                new ParkingSpotActivatedEvent(publication, UUID.randomUUID(), user, at));
                    }),
                    told("points an appeal gives back", (s, user, at) -> s.handlePointsEarned(
                            earned(user, "PENALTY_SPAM", UUID.randomUUID(), at, true))),
                    told("points deducted", (s, user, at) -> s.handlePointsDeducted(
                            deducted(user, "ADMIN_ADJUSTMENT", null, at))),
                    told("points a rejected spot costs", (s, user, at) -> s.handlePointsDeducted(
                            deducted(user, "PENALTY_ILLEGAL_RISK", UUID.randomUUID(), at))),
                    told("points a decision on the account costs", (s, user, at) -> s.handlePointsDeducted(
                            deducted(user, "PENALTY_SPAM", UUID.randomUUID(), at))),
                    told("trust gained", (s, user, at) -> s.handleTrustScoreUpdated(
                            trust(user, 50, 52, "SPOT_VERIFIED", at, null))),
                    told("trust lost", (s, user, at) -> s.handleTrustScoreUpdated(
                            trust(user, 52, 50, "SPOT_FILLED", at, null))),
                    told("trust a rejected spot costs", (s, user, at) -> s.handleTrustScoreUpdated(
                            trust(user, 80, 70, "TRUST_SPOT_REJECTED_OWNER", at, null))),
                    told("trust a decision on the account costs", (s, user, at) -> s.handleTrustScoreUpdated(
                            trust(user, 80, 70, "TRUST_MODERATION_PENALTY", at, null))),
                    told("trust an appeal gives back", (s, user, at) -> s.handleTrustScoreUpdated(
                            trust(user, 70, 80, "TRUST_MODERATION_PENALTY", at, true))),
                    told("trust of an undone claim", (s, user, at) -> s.handleTrustScoreUpdated(
                            trust(user, 52, 50, "TRUST_SPOT_CLAIMED_OWNER", at, true))),
                    told("a rejection in the legacy event", (s, user, at) -> s.handleParkingSpotRejected(
                            new ParkingSpotRejectedEvent(UUID.randomUUID(), UUID.randomUUID(), user,
                                    UUID.randomUUID(), "ILLEGAL_OR_RISKY", at))),
                    told("an automatic rejection", (s, user, at) -> s.handleParkingSpotRejectionApplied(
                            new ParkingSpotRejectionAppliedEvent(UUID.randomUUID(), UUID.randomUUID(), user, "AI",
                                    "IMAGE_TOO_DARK", at, null, null))),
                    told("a moderator's rejection", (s, user, at) -> s.handleParkingSpotRejectionApplied(
                            new ParkingSpotRejectionAppliedEvent(UUID.randomUUID(), UUID.randomUUID(), user,
                                    "MODERATOR", "LEGALITY_CONCERN", at, null, true))),
                    told("a publication", (s, user, at) -> s.handleParkingSpotActivated(
                            new ParkingSpotActivatedEvent(UUID.randomUUID(), UUID.randomUUID(), user, at))),
                    told("a failed review", (s, user, at) -> s.handleParkingSpotReviewFailed(
                            new ParkingSpotReviewFailedEvent(UUID.randomUUID(), UUID.randomUUID(), user,
                                    "STALE_BEFORE_PUBLICATION", at))),
                    told("an undone claim", (s, user, at) -> s.handleParkingSpotClaimUndone(
                            new ParkingSpotClaimUndoneEvent(UUID.randomUUID(), UUID.randomUUID(), user,
                                    UUID.randomUUID(), at.minusSeconds(120), at))),
                    told("a parking session reminder", (s, user, at) -> s.handleParkingSessionReminderRequested(
                            new ParkingSessionReminderRequestedEvent(UUID.randomUUID(), UUID.randomUUID(), user,
                                    "FIRST", at.minusSeconds(86_400), null, at))),
                    told("the admin panel's suspension", (s, user, at) -> s.handleUserSuspended(suspended(user, at))),
                    told("a restoration", (s, user, at) -> s.handleUserRestored(restored(user, at))),
                    told("a moderator's suspension", (s, user, at) -> s.handleModerationCaseResolved(
                            decision(user, "SUSPEND_USER", at))),
                    told("a moderator's restoration", (s, user, at) -> s.handleModerationCaseResolved(
                            decision(user, "RESTORE_USER", at))),
                    told("a decision on the account", (s, user, at) -> s.handleModerationCaseResolved(
                            decision(user, "DEDUCT_POINTS", at))),
                    told("a reversed decision", (s, user, at) -> s.handleModerationDecisionReversed(
                            new ModerationDecisionReversedEvent(UUID.randomUUID(), UUID.randomUUID(),
                                    UUID.randomUUID(), user, "USER", user, "SUSPEND_USER", at))),
                    told("an appeal's outcome", (s, user, at) -> s.handleAppealResolved(
                            new AppealResolvedEvent(UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(), user,
                                    false, at, false))),
                    told("an outcome that names no appeal", (s, user, at) -> s.handleAppealResolved(
                            new AppealResolvedEvent(UUID.randomUUID(), null, UUID.randomUUID(), user, false, at,
                                    null))));
        }

        @ParameterizedTest(name = "{0}")
        @MethodSource("announcements")
        void aLateEventIsListedAtItsTimeAndNotPushed(String what, Announcement announcement) {
            UUID user = UUID.randomUUID();
            register(user, "ExponentPushToken[late-event]");
            Instant twoHoursAgo = NOW.minus(Duration.ofHours(2));

            announcement.handle(service, user, twoHoursAgo);

            assertThat(notifications.findRecentByUserId(user, 10)).singleElement().satisfies(n -> {
                assertThat(n.createdAt()).as("when it happened").isEqualTo(twoHoursAgo);
                assertThat(n.status()).as("still unread").isEqualTo(NotificationStatus.SENT);
            });
            assertThat(deliveryAttempts.byId).as("no push").isEmpty();
        }

        @ParameterizedTest(name = "{0}")
        @MethodSource("announcements")
        void anEventInsideTheLimitIsPushed(String what, Announcement announcement) {
            UUID user = UUID.randomUUID();
            register(user, "ExponentPushToken[current-event]");
            Instant atTheLimit = NOW.minus(MAX_AGE);

            announcement.handle(service, user, atTheLimit);

            assertThat(notifications.findRecentByUserId(user, 10)).singleElement()
                    .satisfies(n -> assertThat(n.createdAt()).isEqualTo(atTheLimit));
            assertThat(deliveryAttempts.byId.values()).singleElement()
                    .satisfies(a -> assertThat(a.status()).isEqualTo(DeliveryStatus.PENDING));
        }

        /** A producer that sends no time, or whose clock is ahead: the notice is of now, never of tomorrow. */
        @ParameterizedTest(name = "{0}")
        @MethodSource("announcements")
        void anEventFromTheFutureIsToldAsOfNow(String what, Announcement announcement) {
            UUID user = UUID.randomUUID();
            register(user, "ExponentPushToken[future-event]");

            announcement.handle(service, user, NOW.plus(Duration.ofHours(3)));

            assertThat(notifications.findRecentByUserId(user, 10)).singleElement()
                    .satisfies(n -> assertThat(n.createdAt()).isEqualTo(NOW));
        }

        /** No time, or the epoch, which auth-service sends for a time it does not know. */
        @ParameterizedTest
        @NullSource
        @ValueSource(strings = "1970-01-01T00:00:00Z")
        void anEventWithoutATimeIsToldAsOfNowAndPushed(Instant unknown) {
            UUID user = UUID.randomUUID();
            register(user, "ExponentPushToken[no-time]");

            service.handleParkingSpotActivated(
                    new ParkingSpotActivatedEvent(UUID.randomUUID(), UUID.randomUUID(), user, unknown));

            assertThat(notifications.findRecentByUserId(user, 10)).singleElement()
                    .satisfies(n -> assertThat(n.createdAt()).isEqualTo(NOW));
            assertThat(deliveryAttempts.byId).hasSize(1);
        }

        /** analytics counts the notices created per day by this event: that is still the day it was created. */
        @Test
        void theNoticesOwnEventKeepsTheTimeItWasCreated() {
            service.handleParkingSpotActivated(new ParkingSpotActivatedEvent(UUID.randomUUID(), UUID.randomUUID(),
                    UUID.randomUUID(), NOW.minus(Duration.ofDays(1))));

            assertThat(outbox.events).singleElement()
                    .satisfies(event -> assertThat(event.occurredAt()).isEqualTo(NOW));
        }

        /**
         * gamification-service was away as well, so the reward is new and its publication hours old. Whichever of
         * them is handled first, the one notice says when the spot was published, and no late "it is live" goes out.
         */
        @Test
        void aNewRewardAndItsOldPublicationAreListedAtThePublicationAndNotPushedInEitherOrder() {
            Instant published = NOW.minus(Duration.ofHours(5));
            UUID publicationFirst = UUID.randomUUID();
            UUID rewardFirst = UUID.randomUUID();
            register(publicationFirst, "ExponentPushToken[publication-first]");
            register(rewardFirst, "ExponentPushToken[reward-first]");
            ParkingSpotActivatedEvent a =
                    new ParkingSpotActivatedEvent(UUID.randomUUID(), UUID.randomUUID(), publicationFirst, published);
            ParkingSpotActivatedEvent b =
                    new ParkingSpotActivatedEvent(UUID.randomUUID(), UUID.randomUUID(), rewardFirst, published);

            service.handleParkingSpotActivated(a);
            service.handlePointsEarned(uploadReward(publicationFirst, 5, 5, a.eventId()));
            service.handlePointsEarned(uploadReward(rewardFirst, 5, 5, b.eventId()));
            service.handleParkingSpotActivated(b);

            for (UUID owner : List.of(publicationFirst, rewardFirst)) {
                assertThat(notifications.findRecentByUserId(owner, 10)).as("owner %s", owner).singleElement()
                        .satisfies(n -> {
                            assertThat(n.metadata()).containsEntry("messageKey", "spotPublished")
                                    .containsEntry("points", "5");
                            assertThat(n.createdAt()).isEqualTo(published);
                        });
            }
            assertThat(pushed()).isEmpty();
        }

        /** The same for a decision whose penalty was taken hours later. */
        @Test
        void aNewPenaltyAndItsOldDecisionAreListedAtTheDecisionAndNotPushedInEitherOrder() {
            Instant decided = NOW.minus(Duration.ofHours(5));
            UUID decisionFirst = UUID.randomUUID();
            UUID penaltyFirst = UUID.randomUUID();
            register(decisionFirst, "ExponentPushToken[decision-first]");
            register(penaltyFirst, "ExponentPushToken[penalty-first]");
            ModerationCaseResolvedEvent a = decision(decisionFirst, "DEDUCT_POINTS", decided);
            ModerationCaseResolvedEvent b = decision(penaltyFirst, "DEDUCT_POINTS", decided);

            service.handleModerationCaseResolved(a);
            service.handlePointsDeducted(deducted(decisionFirst, "PENALTY_SPAM", a.eventId(), NOW));
            service.handlePointsDeducted(deducted(penaltyFirst, "PENALTY_SPAM", b.eventId(), NOW));
            service.handleModerationCaseResolved(b);

            for (UUID user : List.of(decisionFirst, penaltyFirst)) {
                assertThat(notifications.findRecentByUserId(user, 10)).as("user %s", user).singleElement()
                        .satisfies(n -> {
                            assertThat(n.metadata()).containsEntry("messageKey", "moderationPenalty")
                                    .containsEntry("points", "10");
                            assertThat(n.createdAt()).isEqualTo(decided);
                        });
            }
            assertThat(pushed()).isEmpty();
        }

        static Stream<Arguments> eventsOfOneNotice() {
            UUID id = UUID.randomUUID();
            return Stream.of(
                    joined("a publication, its reward", (s, user, first, second) -> {
                        s.handleParkingSpotActivated(new ParkingSpotActivatedEvent(id, UUID.randomUUID(), user, first));
                        s.handlePointsEarned(earned(user, "PARKING_UPLOAD", id, second, null));
                    }),
                    joined("a reward, its publication", (s, user, first, second) -> {
                        s.handlePointsEarned(earned(user, "PARKING_UPLOAD", id, first, null));
                        s.handleParkingSpotActivated(new ParkingSpotActivatedEvent(id, UUID.randomUUID(), user, second));
                    }),
                    joined("a rejected spot, its cost", (s, user, first, second) -> {
                        s.handleParkingSpotRejectionApplied(new ParkingSpotRejectionAppliedEvent(id, UUID.randomUUID(),
                                user, "MODERATOR", "LEGALITY_CONCERN", first, null, true));
                        s.handlePointsDeducted(deducted(user, "PENALTY_ILLEGAL_RISK", id, second));
                    }),
                    joined("the cost of a rejected spot, the rejection", (s, user, first, second) -> {
                        s.handlePointsDeducted(deducted(user, "PENALTY_ILLEGAL_RISK", id, first));
                        s.handleParkingSpotRejectionApplied(new ParkingSpotRejectionAppliedEvent(id, UUID.randomUUID(),
                                user, "MODERATOR", "LEGALITY_CONCERN", second, null, true));
                    }),
                    joined("an undone claim, the points taken back", (s, user, first, second) -> {
                        s.handleParkingSpotClaimUndone(new ParkingSpotClaimUndoneEvent(id, UUID.randomUUID(), user,
                                UUID.randomUUID(), first.minusSeconds(120), first));
                        s.handlePointsDeducted(new PointsDeductedEvent(UUID.randomUUID(), user, 10, "PARKING_CLAIMED",
                                100, id, second, true));
                    }));
        }

        /** The clocks of two producers differ, or one of them stood still: the earlier time counts in either order. */
        @ParameterizedTest(name = "{0}")
        @MethodSource("eventsOfOneNotice")
        void aNoticeOfTwoEventsHasTheEarlierTimeAlsoWhenThatComesSecond(String what, EventsOfOneNotice events) {
            UUID user = UUID.randomUUID();
            Instant earlier = NOW.minus(Duration.ofMinutes(7));

            events.handle(service, user, NOW.minus(Duration.ofMinutes(5)), earlier);

            assertThat(notifications.findRecentByUserId(user, 10)).singleElement()
                    .satisfies(n -> assertThat(n.createdAt()).isEqualTo(earlier));
        }

        /**
         * A suspension that comes after the restoration that ended it is told at its own time, below that
         * restoration, so the list still ends with what the account is; the next suspension is news again.
         */
        @Test
        void aSuspensionHandledAfterItsRestorationIsToldBelowItAndTheNextOneIsStillTold() {
            UUID user = UUID.randomUUID();

            service.handleUserRestored(restored(user, NOW.minus(Duration.ofHours(1))));
            service.handleUserSuspended(suspended(user, NOW.minus(Duration.ofHours(3))));
            assertThat(accountStatusNewestFirst(user)).containsExactly("accountRestored", "accountSuspended");

            service.handleUserSuspended(suspended(user, NOW.minus(Duration.ofMinutes(5))));
            assertThat(accountStatusNewestFirst(user))
                    .containsExactly("accountSuspended", "accountRestored", "accountSuspended");
        }

        /** The same for a restoration that comes after the next suspension, which its case's decision tells. */
        @Test
        void aRestorationHandledAfterTheNextSuspensionIsToldBelowItAndTheNextOneIsStillTold() {
            UUID user = UUID.randomUUID();

            service.handleUserSuspended(suspended(user, NOW.minus(Duration.ofHours(4))));
            service.handleModerationCaseResolved(decision(user, "SUSPEND_USER", NOW.minus(Duration.ofHours(2))));
            service.handleUserRestored(restored(user, NOW.minus(Duration.ofHours(3))));
            assertThat(accountStatusNewestFirst(user))
                    .containsExactly("accountSuspended", "accountRestored", "accountSuspended");

            service.handleUserRestored(restored(user, NOW.minus(Duration.ofMinutes(5))));
            assertThat(accountStatusNewestFirst(user))
                    .containsExactly("accountRestored", "accountSuspended", "accountRestored", "accountSuspended");
        }

        /** Both events of a moderator's restore, one of them handled only after the next suspension: told once. */
        @Test
        void theDecisionBehindAToldRestorationAddsNothingAlsoAfterTheNextSuspension() {
            UUID user = UUID.randomUUID();
            Instant restoredAt = NOW.minus(Duration.ofHours(2));
            service.handleUserSuspended(suspended(user, NOW.minus(Duration.ofHours(3))));
            service.handleUserRestored(restored(user, restoredAt));
            service.handleUserSuspended(suspended(user, NOW.minus(Duration.ofHours(1))));

            service.handleModerationCaseResolved(decision(user, "RESTORE_USER", restoredAt));

            assertThat(accountStatusNewestFirst(user))
                    .containsExactly("accountSuspended", "accountRestored", "accountSuspended");
        }

        /**
         * The image before gave a notice the time at which it handled the event. Another event of the same change, like
         * the one a moderator's restore sends beside its decision, then finds that notice after its own time.
         */
        @Test
        void aStatusTheImageBeforeToldSecondsLaterIsNotToldAgain() {
            UUID user = UUID.randomUUID();
            Instant decided = NOW.minus(Duration.ofMinutes(10));
            service.handleUserSuspended(suspended(user, decided.minus(Duration.ofHours(3))));
            notifications.save(new Notification(UUID.randomUUID(), user, NotificationType.SYSTEM,
                    NotificationChannel.IN_APP, "Hesabınız yeniden aktif", "Hesabınız yeniden aktif edildi.",
                    Map.of("messageKey", "accountRestored"), NotificationStatus.SENT, decided.plusSeconds(2), null,
                    null));

            service.handleUserRestored(restored(user, decided));

            assertThat(accountStatusNewestFirst(user)).containsExactly("accountRestored", "accountSuspended");
        }

        private List<String> accountStatusNewestFirst(UUID user) {
            return notifications.byId.values().stream()
                    .filter(n -> n.isOwnedBy(user))
                    .sorted(Comparator.comparing(Notification::createdAt).reversed())
                    .map(n -> n.metadata().get("messageKey"))
                    .toList();
        }

        private List<PushMessage> pushed() {
            List<PushMessage> sent = new ArrayList<>();
            new PushDeliveryWorker(deliveryAttempts, deviceTokens, notifications, preferences,
                    message -> {
                        sent.add(message);
                        return PushSendResult.sent("provider-" + sent.size());
                    },
                    clock, new SimpleMeterRegistry(), true, 100, 5, 30_000L, MAX_AGE,
                    Duration.ofMinutes(5), TransactionOperations.withoutTransaction()).processPendingBatch();
            return sent;
        }

        interface Announcement {
            void handle(NotificationApplicationService service, UUID user, Instant occurredAt);
        }

        private static Arguments told(String what, Announcement announcement) {
            return Arguments.of(what, announcement);
        }

        interface EventsOfOneNotice {
            void handle(NotificationApplicationService service, UUID user, Instant first, Instant second);
        }

        private static Arguments joined(String what, EventsOfOneNotice events) {
            return Arguments.of(what, events);
        }

        private static PointsEarnedEvent earned(UUID user, String sourceType, UUID related, Instant at,
                                                Boolean refund) {
            return new PointsEarnedEvent(UUID.randomUUID(), user, 10, sourceType, 100, related, at, refund);
        }

        private static PointsDeductedEvent deducted(UUID user, String sourceType, UUID related, Instant at) {
            return new PointsDeductedEvent(UUID.randomUUID(), user, 10, sourceType, 100, related, at, null);
        }

        private static TrustScoreUpdatedEvent trust(UUID user, int from, int to, String reason, Instant at,
                                                    Boolean refund) {
            return new TrustScoreUpdatedEvent(UUID.randomUUID(), user, from, to, reason, UUID.randomUUID(), at,
                    refund);
        }

        private static ModerationCaseResolvedEvent decision(UUID user, String action, Instant at) {
            return new ModerationCaseResolvedEvent(UUID.randomUUID(), UUID.randomUUID(), "USER", user, action,
                    UUID.randomUUID(), at, true);
        }

        private static UserSuspendedEvent suspended(UUID user, Instant at) {
            return new UserSuspendedEvent(UUID.randomUUID(), UUID.randomUUID(), user, UUID.randomUUID(), at,
                    UserSuspendedEvent.ORIGIN_ADMIN_PANEL);
        }

        private static UserRestoredEvent restored(UUID user, Instant at) {
            return new UserRestoredEvent(UUID.randomUUID(), UserSuspendedEvent.NO_CASE, user, UUID.randomUUID(), at,
                    null);
        }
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
        /** In insertion order, so the newest of two notices created at the same time is the one created last. */
        private final Map<UUID, Notification> byId = new java.util.LinkedHashMap<>();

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
        public Optional<Notification> findByIdForUpdate(UUID id) {
            return findById(id);
        }

        @Override
        public List<Notification> findRecentByUserId(UUID userId, int limit) {
            return byId.values().stream()
                    .filter(n -> n.userId().equals(userId))
                    .limit(limit)
                    .toList();
        }

        /** Paging is the database's order and its comparison of ids: {@code NotificationPagingHttpTest} covers it. */
        @Override
        public List<Notification> findByUserIdBefore(UUID userId, NotificationCursor before, int limit) {
            throw new UnsupportedOperationException();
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
                                      Map<String, String> metadata, Instant happenedAt) {
            Notification existing = byId.get(id);
            if (existing == null || !existing.userId().equals(userId)) {
                return false;
            }
            Instant createdAt = happenedAt.isBefore(existing.createdAt()) ? happenedAt : existing.createdAt();
            byId.put(id, new Notification(id, userId, type, existing.channel(), title, body, metadata,
                    existing.status(), createdAt, existing.readAt(), existing.version()));
            return true;
        }

        @Override
        public Optional<Notification> findLastAccountStatusNoticeUntil(UUID userId, Instant at) {
            Notification last = null;
            for (Notification notice : accountStatusNotices(userId)) {
                if (!notice.createdAt().isAfter(at)
                        && (last == null || !notice.createdAt().isBefore(last.createdAt()))) {
                    last = notice;
                }
            }
            return Optional.ofNullable(last);
        }

        @Override
        public Optional<Notification> findFirstAccountStatusNoticeAfter(UUID userId, Instant at) {
            return accountStatusNotices(userId).stream()
                    .filter(notice -> notice.createdAt().isAfter(at))
                    .min(Comparator.comparing(Notification::createdAt));
        }

        private List<Notification> accountStatusNotices(UUID userId) {
            return byId.values().stream()
                    .filter(notice -> notice.userId().equals(userId))
                    .filter(notice -> "accountSuspended".equals(notice.metadata().get("messageKey"))
                            || "accountRestored".equals(notice.metadata().get("messageKey"))
                            || "true".equals(notice.metadata().get("accountRestored")))
                    .toList();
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

    /** One thread here: nobody to wait for. The PostgreSQL ITs show the waits. */
    private static final class FakeNotificationLocks implements NotificationLocks {
        @Override
        public void lockDecision(UUID decisionId) {
        }

        @Override
        public void lockAccountStatus(UUID userId) {
        }
    }

    private static final class FakeHeldDecisionFacts implements HeldDecisionFactRepository {
        private final List<Held> held = new ArrayList<>();

        @Override
        public void hold(UUID decisionId, UUID userId, Map<String, String> facts, Instant heldAt) {
            held.add(new Held(decisionId, userId, Map.copyOf(facts)));
        }

        @Override
        public Map<String, String> release(UUID decisionId, UUID userId) {
            Map<String, String> facts = new java.util.LinkedHashMap<>();
            held.stream()
                    .filter(fact -> fact.decisionId().equals(decisionId) && fact.userId().equals(userId))
                    .forEach(fact -> facts.putAll(fact.facts()));
            held.removeIf(fact -> fact.decisionId().equals(decisionId));
            return facts;
        }

        private record Held(UUID decisionId, UUID userId, Map<String, String> facts) {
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
