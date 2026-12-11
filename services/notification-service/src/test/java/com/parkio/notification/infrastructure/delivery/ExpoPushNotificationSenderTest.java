package com.parkio.notification.infrastructure.delivery;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.jsonPath;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.method;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.requestTo;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withSuccess;

import com.parkio.notification.application.port.PushMessage;
import com.parkio.notification.application.port.PushSendResult;
import com.parkio.notification.domain.DevicePlatform;
import com.parkio.notification.infrastructure.metrics.PushSenderMetrics;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import org.springframework.test.web.client.MockRestServiceServer;
import org.springframework.web.client.RestClient;

class ExpoPushNotificationSenderTest {

    private static final String SECRET_TOKEN = "ExponentPushToken[secret-device-token]";

    private SimpleMeterRegistry registry;
    private MockRestServiceServer server;
    private ExpoPushNotificationSender sender;

    @BeforeEach
    void setUp() {
        registry = new SimpleMeterRegistry();
        RestClient.Builder builder = RestClient.builder().baseUrl("https://exp.host/--/api/v2");
        server = MockRestServiceServer.bindTo(builder).build();
        sender = new ExpoPushNotificationSender(builder.build(), new PushSenderMetrics(registry), "default", "quiet");
    }

    /** Both channels come from configuration: android-channel-id for urgent pushes, android-quiet-channel-id else. */
    @Test
    void theChannelsComeFromConfiguration() {
        RestClient.Builder builder = RestClient.builder().baseUrl("https://exp.host/--/api/v2");
        MockRestServiceServer expo = MockRestServiceServer.bindTo(builder).build();
        ExpoPushNotificationSender configured = new ExpoPushNotificationSender(builder.build(),
                new PushSenderMetrics(registry), "parkio-urgent", "parkio-calm");
        expo.expect(requestTo("https://exp.host/--/api/v2/push/send"))
                .andExpect(jsonPath("$.channelId").value("parkio-urgent"))
                .andRespond(withSuccess("{\"data\":[{\"status\":\"ok\",\"id\":\"ticket-a\"}]}",
                        MediaType.APPLICATION_JSON));
        expo.expect(requestTo("https://exp.host/--/api/v2/push/send"))
                .andExpect(jsonPath("$.channelId").value("parkio-calm"))
                .andRespond(withSuccess("{\"data\":[{\"status\":\"ok\",\"id\":\"ticket-b\"}]}",
                        MediaType.APPLICATION_JSON));

        configured.send(new PushMessage(SECRET_TOKEN, DevicePlatform.ANDROID, "Title", "Body",
                Map.of("notificationType", "SMART_RETURN_AVAILABLE", "messageKey", "smartReturnAvailable")));
        configured.send(new PushMessage(SECRET_TOKEN, DevicePlatform.ANDROID, "Title", "Body",
                Map.of("notificationType", "LEVEL_UP", "messageKey", "levelUp")));

        expo.verify();
    }

    @Test
    void sendsPushWithRouteDataWithoutLoggingToken() {
        server.expect(requestTo("https://exp.host/--/api/v2/push/send"))
                .andExpect(method(HttpMethod.POST))
                .andExpect(jsonPath("$.to").value(SECRET_TOKEN))
                .andExpect(jsonPath("$.data.route").value("/(main)/map"))
                .andRespond(withSuccess(
                        "{\"data\":[{\"status\":\"ok\",\"id\":\"ticket-1\"}]}",
                        MediaType.APPLICATION_JSON));

        PushSendResult result = sender.send(new PushMessage(
                SECRET_TOKEN,
                DevicePlatform.ANDROID,
                "Title",
                "Body",
                Map.of("route", "/(main)/map")));

        server.verify();
        assertThat(result.delivered()).isTrue();
        assertThat(registry.counter("parkio.notification.push.sent.count").count()).isEqualTo(1.0);
    }

    @Test
    void invalidTokenReturnsFailureReasonForCleanup() {
        // Real Expo ticket shape: the machine-readable code lives in details.error,
        // while message is prose that embeds the device token.
        server.expect(requestTo("https://exp.host/--/api/v2/push/send"))
                .andRespond(withSuccess(
                        "{\"data\":[{\"status\":\"error\",\"message\":\"\\\"" + SECRET_TOKEN
                                + "\\\" is not a registered push notification recipient\","
                                + "\"details\":{\"error\":\"DeviceNotRegistered\"}}]}",
                        MediaType.APPLICATION_JSON));

        PushSendResult result = sender.send(new PushMessage(
                SECRET_TOKEN, DevicePlatform.IOS, "Title", "Body"));

        assertThat(result.delivered()).isFalse();
        assertThat(result.failureReason()).isEqualTo(ExpoPushNotificationSender.FAILURE_INVALID_DEVICE_TOKEN);
        assertThat(registry.counter("parkio.notification.push.invalid_token.count").count()).isEqualTo(1.0);
    }

    @Test
    void invalidTokenCodeInMessageOnlyIsStillRecognised() {
        server.expect(requestTo("https://exp.host/--/api/v2/push/send"))
                .andRespond(withSuccess(
                        "{\"data\":[{\"status\":\"error\",\"message\":\"DeviceNotRegistered\"}]}",
                        MediaType.APPLICATION_JSON));

        PushSendResult result = sender.send(new PushMessage(
                SECRET_TOKEN, DevicePlatform.IOS, "Title", "Body"));

        assertThat(result.delivered()).isFalse();
        assertThat(result.failureReason()).isEqualTo(ExpoPushNotificationSender.FAILURE_INVALID_DEVICE_TOKEN);
    }

    @Test
    void otherTicketErrorsAreProviderRejected() {
        server.expect(requestTo("https://exp.host/--/api/v2/push/send"))
                .andRespond(withSuccess(
                        "{\"data\":[{\"status\":\"error\",\"message\":\"rate limited\","
                                + "\"details\":{\"error\":\"MessageRateExceeded\"}}]}",
                        MediaType.APPLICATION_JSON));

        PushSendResult result = sender.send(new PushMessage(
                SECRET_TOKEN, DevicePlatform.ANDROID, "Title", "Body"));

        assertThat(result.delivered()).isFalse();
        assertThat(result.failureReason()).isEqualTo(ExpoPushNotificationSender.FAILURE_PROVIDER_REJECTED);
        assertThat(registry.counter("parkio.notification.push.failed.count").count()).isEqualTo(1.0);
    }

    /** NOTIF-12: the same payload is as big at every retry, so a too-big message ends at once. */
    @Test
    void aTooBigMessageFailsForGood() {
        server.expect(requestTo("https://exp.host/--/api/v2/push/send"))
                .andRespond(withSuccess(
                        "{\"data\":[{\"status\":\"error\",\"message\":\"too big\","
                                + "\"details\":{\"error\":\"MessageTooBig\"}}]}",
                        MediaType.APPLICATION_JSON));

        PushSendResult result = sender.send(new PushMessage(
                SECRET_TOKEN, DevicePlatform.ANDROID, "Title", "Body"));

        assertThat(result.delivered()).isFalse();
        assertThat(result.failureReason()).isEqualTo(ExpoPushNotificationSender.FAILURE_MESSAGE_TOO_BIG);
        assertThat(registry.counter("parkio.notification.push.failed.count").count()).isEqualTo(1.0);
    }

    /**
     * NOTIF-11: a push the user acts on now goes out at high priority (delivered while an Android phone dozes), on
     * the Android channel that rings ({@code default}), with a sound on iOS, and expires when it is no longer true
     * instead of arriving hours later.
     */
    @ParameterizedTest
    @CsvSource({
            "SMART_RETURN_AVAILABLE, smartReturnAvailable, 900",
            "SMART_RETURN_PROMPT, smartReturnPrompt, 10800",
            "SYSTEM, parkingSessionReminder1, 3600",
            "SYSTEM, parkingSessionReminder2, 3600"})
    void aPushTheUserActsOnNowIsUrgentAndShortLived(String type, String messageKey, int ttlSeconds) {
        server.expect(requestTo("https://exp.host/--/api/v2/push/send"))
                .andExpect(jsonPath("$.priority").value("high"))
                .andExpect(jsonPath("$.ttl").value(ttlSeconds))
                .andExpect(jsonPath("$.sound").value("default"))
                .andExpect(jsonPath("$.channelId").value("default"))
                .andRespond(withSuccess("{\"data\":[{\"status\":\"ok\",\"id\":\"ticket-urgent\"}]}",
                        MediaType.APPLICATION_JSON));

        PushSendResult result = sender.send(new PushMessage(SECRET_TOKEN, DevicePlatform.IOS, "Title", "Body",
                Map.of("notificationType", type, "messageKey", messageKey, "route", "/(main)/map")));

        server.verify();
        assertThat(result.delivered()).isTrue();
    }

    /**
     * D-P23: every other push never rings. It goes to the Android channel {@code quiet}, which the app creates with
     * low importance (no sound, no pop-up), at normal priority, without a sound on iOS, with the provider's lifetime.
     */
    @ParameterizedTest
    @CsvSource({
            "POINT_EARNED, pointsEarned",
            "LEVEL_UP, levelUp",
            "WARNING, moderationPenalty",
            "SYSTEM, spotClaimUndone"})
    void everyOtherPushIsQuiet(String type, String messageKey) {
        server.expect(requestTo("https://exp.host/--/api/v2/push/send"))
                .andExpect(jsonPath("$.priority").value("default"))
                .andExpect(jsonPath("$.ttl").doesNotExist())
                .andExpect(jsonPath("$.sound").doesNotExist())
                .andExpect(jsonPath("$.channelId").value("quiet"))
                .andRespond(withSuccess("{\"data\":[{\"status\":\"ok\",\"id\":\"ticket-calm\"}]}",
                        MediaType.APPLICATION_JSON));

        PushSendResult result = sender.send(new PushMessage(SECRET_TOKEN, DevicePlatform.IOS, "Title", "Body",
                Map.of("notificationType", type, "messageKey", messageKey, "route", "/(main)/impact")));

        server.verify();
        assertThat(result.delivered()).isTrue();
    }
}