package com.parkio.notification.infrastructure.delivery;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.notification.domain.Notification;
import com.parkio.notification.domain.NotificationChannel;
import com.parkio.notification.domain.NotificationType;
import java.time.Instant;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;

class NotificationPushPayloadBuilderTest {

    @Test
    void mapsGamificationNotificationsToImpactRoute() {
        assertThat(NotificationPushPayloadBuilder.mobileRoute(NotificationType.LEVEL_UP, Map.of()))
                .isEqualTo("/(main)/impact");
    }

    @Test
    void mapsWebDeeplinkToMobileRoute() {
        assertThat(NotificationPushPayloadBuilder.mobileRoute(
                        NotificationType.SYSTEM, Map.of("deeplink", "/map?smartReturn=1")))
                .isEqualTo("/(main)/map");
    }

    @Test
    void mapsWebGamificationDeeplinkToMobileImpactRoute() {
        assertThat(NotificationPushPayloadBuilder.mobileRoute(
                        NotificationType.POINT_EARNED, Map.of("deeplink", "/gamification")))
                .isEqualTo("/(main)/impact");
    }

    @Test
    void mapsSpotDeeplinkToMobileSpotDetailRoute() {
        UUID spotId = UUID.randomUUID();

        assertThat(NotificationPushPayloadBuilder.mobileRoute(
                        NotificationType.WARNING, Map.of("deeplink", "/spots/" + spotId)))
                .isEqualTo("/(main)/spots/" + spotId);
    }

    @Test
    void mapsSmartReturnPromptDeeplinkToMobileSmartReturnScreen() {
        // NotificationApplicationService sends this web deeplink with every SMART_RETURN_PROMPT (#682).
        assertThat(NotificationPushPayloadBuilder.mobileRoute(
                        NotificationType.SMART_RETURN_PROMPT,
                        Map.of("action", "SMART_RETURN_TODAY", "deeplink", "/profile?section=smart-return")))
                .isEqualTo("/(main)/smart-return");
    }

    @Test
    void mapsOtherProfileDeeplinksToMobileProfileTab() {
        assertThat(NotificationPushPayloadBuilder.mobileRoute(
                        NotificationType.SYSTEM, Map.of("deeplink", "/profile?section=account")))
                .isEqualTo("/(main)/(tabs)/profile");
    }

    @Test
    void unknownDeeplinkFallsBackByNotificationType() {
        assertThat(NotificationPushPayloadBuilder.mobileRoute(
                        NotificationType.WARNING, Map.of("deeplink", "/unknown")))
                .isEqualTo("/(main)/reports");
    }

    @Test
    void buildIncludesNotificationTypeWebDeeplinkAndMobileRoute() {
        UUID spotId = UUID.randomUUID();
        Notification notification = Notification.create(
                UUID.randomUUID(),
                NotificationType.WARNING,
                NotificationChannel.IN_APP,
                "Heads up",
                "Your parking spot was rejected.",
                Map.of(
                        "deeplink", "/spots/" + spotId,
                        "messageKey", "spotRejectedIllegal"),
                Instant.parse("2026-06-07T12:00:00Z"));

        assertThat(NotificationPushPayloadBuilder.build(notification))
                .containsEntry("notificationType", "WARNING")
                .containsEntry("messageKey", "spotRejectedIllegal")
                .containsEntry("deeplink", "/spots/" + spotId)
                .containsEntry("route", "/(main)/spots/" + spotId);
    }

    /** #667: a tapped push opens the appeal for the case the decision names. */
    @Test
    void buildForwardsTheCaseIdOfADecisionAboutTheUser() {
        UUID caseId = UUID.randomUUID();
        Notification notification = Notification.create(
                UUID.randomUUID(),
                NotificationType.SYSTEM,
                NotificationChannel.IN_APP,
                "Update",
                "A moderation case about your account was resolved.",
                Map.of(
                        "deeplink", "/reports",
                        "messageKey", "moderationCaseResolved",
                        "caseId", caseId.toString()),
                Instant.parse("2026-06-07T12:00:00Z"));

        assertThat(NotificationPushPayloadBuilder.build(notification))
                .containsEntry("caseId", caseId.toString())
                .containsEntry("route", "/(main)/reports");
    }

    @Test
    void buildForwardsMessageKeyAndTemplateVariables() {
        Notification notification = Notification.create(
                UUID.randomUUID(),
                NotificationType.POINT_EARNED,
                NotificationChannel.IN_APP,
                "You earned points",
                "You earned 5 points. Total: 20.",
                Map.of(
                        "messageKey", "pointEarned",
                        "points", "5",
                        "totalPoints", "20",
                        "deeplink", "/gamification"),
                Instant.parse("2026-06-07T12:00:00Z"));

        assertThat(NotificationPushPayloadBuilder.build(notification))
                .containsEntry("messageKey", "pointEarned")
                .containsEntry("points", "5")
                .containsEntry("totalPoints", "20")
                .containsEntry("notificationType", "POINT_EARNED");
    }

    /** A tapped push of a published share opens that spot, and carries what the apps render the text from. */
    @Test
    void buildRoutesAPublishedShareToItsSpot() {
        UUID spotId = UUID.randomUUID();
        Notification notification = Notification.create(
                UUID.randomUUID(),
                NotificationType.SYSTEM,
                NotificationChannel.IN_APP,
                "Paylaşımınız yayında",
                "Paylaştığınız park yeri yayınlandı ve 5 puan kazandınız.",
                Map.of(
                        "messageKey", "spotPublished",
                        "parkingSpotId", spotId.toString(),
                        "points", "5",
                        "totalPoints", "45",
                        "deeplink", "/spots/" + spotId),
                Instant.parse("2026-12-10T09:15:41Z"));

        assertThat(NotificationPushPayloadBuilder.build(notification))
                .containsEntry("notificationType", "SYSTEM")
                .containsEntry("messageKey", "spotPublished")
                .containsEntry("points", "5")
                .containsEntry("deeplink", "/spots/" + spotId)
                .containsEntry("route", "/(main)/spots/" + spotId);
    }

    @Test
    void mapsParkingSessionActiveDeeplinkToMapTab() {
        assertThat(NotificationPushPayloadBuilder.mobileRoute(
                        NotificationType.SYSTEM, Map.of("deeplink", "/map?parkingSession=active")))
                .isEqualTo("/(main)/(tabs)/map");
    }
}