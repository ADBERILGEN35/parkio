package com.parkio.notification.infrastructure.delivery;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonFormat;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.parkio.notification.application.port.PushMessage;
import com.parkio.notification.application.port.PushNotificationSender;
import com.parkio.notification.application.port.PushSendResult;
import com.parkio.notification.infrastructure.metrics.PushSenderMetrics;
import java.net.ConnectException;
import java.net.NoRouteToHostException;
import java.net.UnknownHostException;
import java.net.http.HttpConnectTimeoutException;
import java.util.List;
import java.util.Map;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.http.HttpStatusCode;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;

/**
 * Expo Push API sender for mobile device tokens ({@code ExponentPushToken[...]}).
 * Activated when {@code parkio.notification.delivery.push.provider=expo}.
 */
@Component
@ConditionalOnProperty(name = "parkio.notification.delivery.push.provider", havingValue = "expo")
public class ExpoPushNotificationSender implements PushNotificationSender {

    static final String FAILURE_INVALID_DEVICE_TOKEN = "INVALID_DEVICE_TOKEN";
    static final String FAILURE_PROVIDER_UNAVAILABLE = "PROVIDER_UNAVAILABLE";
    static final String FAILURE_PROVIDER_REJECTED = "PROVIDER_REJECTED";
    static final String FAILURE_OUTCOME_UNKNOWN = "PROVIDER_OUTCOME_UNKNOWN";
    static final String FAILURE_CONFIGURATION = "PROVIDER_CONFIGURATION_ERROR";
    static final String FAILURE_MESSAGE_TOO_BIG = "MESSAGE_TOO_BIG";

    private static final Logger log = LoggerFactory.getLogger(ExpoPushNotificationSender.class);

    private final RestClient expo;
    private final PushSenderMetrics metrics;
    private final String defaultChannelId;
    private final String quietChannelId;

    /**
     * @param defaultChannelId the Android channel of urgent pushes, which rings
     * @param quietChannelId   the Android channel of every other push, which the app creates without sound (D-P23)
     */
    public ExpoPushNotificationSender(
            RestClient expoPushRestClient,
            PushSenderMetrics metrics,
            @Value("${parkio.notification.delivery.push.expo.android-channel-id:default}") String defaultChannelId,
            @Value("${parkio.notification.delivery.push.expo.android-quiet-channel-id:quiet}") String quietChannelId) {
        this.expo = expoPushRestClient;
        this.metrics = metrics;
        this.defaultChannelId = defaultChannelId;
        this.quietChannelId = quietChannelId;
    }

    @Override
    public PushSendResult send(PushMessage message) {
        try {
            ExpoPushResponse response = expo.post()
                    .uri("/push/send")
                    .body(ExpoPushRequest.of(message, defaultChannelId, quietChannelId))
                    .retrieve()
                    .onStatus(HttpStatusCode::isError, (request, httpResponse) -> {
                        throw new ExpoPushException(httpResponse.getStatusCode().value());
                    })
                    .body(ExpoPushResponse.class);
            if (response == null || response.data() == null || response.data().size() != 1
                    || response.data().getFirst() == null) {
                return unknownOutcome();
            }
            ExpoTicket ticket = response.data().getFirst();
            if ("ok".equalsIgnoreCase(ticket.status())) {
                if (ticket.id() == null || ticket.id().isBlank()) {
                    return unknownOutcome();
                }
                metrics.sent();
                return PushSendResult.sent(ticket.id());
            }
            if (!"error".equalsIgnoreCase(ticket.status())) {
                return unknownOutcome();
            }
            if (isInvalidToken(ticket)) {
                metrics.invalidToken();
                return PushSendResult.failed(FAILURE_INVALID_DEVICE_TOKEN);
            }
            metrics.failed();
            String code = errorCode(ticket);
            if ("InvalidCredentials".equals(code) || "UNAUTHORIZED".equals(code) || "MismatchSenderId".equals(code)) {
                // Only one of these three known constants is logged, never provider prose.
                log.warn("Expo push ticket rejected: provider configuration error {}", code);
                return PushSendResult.failed(FAILURE_CONFIGURATION);
            }
            if ("MessageTooBig".equals(code)) {
                // The same payload is as big at every retry (NOTIF-12), so the worker ends the attempt at once.
                log.warn("Expo push ticket rejected: MessageTooBig");
                return PushSendResult.failed(FAILURE_MESSAGE_TOO_BIG);
            }
            // Neither provider prose nor arbitrary details.error values are safe to log.
            log.warn("Expo rejected push ticket");
            return PushSendResult.failed(FAILURE_PROVIDER_REJECTED);
        } catch (ExpoPushException ex) {
            log.warn("Expo push HTTP failure: {}", ex.status);
            if (ex.status == 401 || ex.status == 403) {
                // A credential rejection, counted like the ticket-level ones.
                metrics.failed();
                return PushSendResult.failed(FAILURE_CONFIGURATION);
            }
            metrics.providerUnavailable();
            return PushSendResult.failed(FAILURE_PROVIDER_UNAVAILABLE);
        } catch (RestClientException ex) {
            // Class names only: provider prose and exception messages are not safe to log.
            log.warn("Expo push network failure: {} ({})", ex.getClass().getSimpleName(),
                    ex.getMostSpecificCause().getClass().getSimpleName());
            if (failedToConnect(ex)) {
                // No connection, so Expo never received the request: bounded retry cannot duplicate it.
                metrics.providerUnavailable();
                return PushSendResult.failed(FAILURE_PROVIDER_UNAVAILABLE);
            }
            // A read timeout, reset or unreadable response cannot prove Expo did not enqueue it.
            return unknownOutcome();
        }
    }

    /**
     * True only when the connection to Expo was never established: refused, unresolved host,
     * no route or connect timeout (the JDK client's connect timeout includes the TLS handshake).
     * Read/request timeouts and resets stay unknown outcomes.
     */
    private static boolean failedToConnect(Throwable failure) {
        Throwable cause = failure;
        for (int depth = 0; cause != null && depth < 16; depth++, cause = cause.getCause()) {
            if (cause instanceof ConnectException
                    || cause instanceof UnknownHostException
                    || cause instanceof NoRouteToHostException
                    || cause instanceof HttpConnectTimeoutException) {
                return true;
            }
        }
        return false;
    }

    private PushSendResult unknownOutcome() {
        metrics.outcomeUnknown();
        return PushSendResult.failed(FAILURE_OUTCOME_UNKNOWN);
    }

    /**
     * The Expo Push API reports the machine-readable error code in
     * {@code details.error} (e.g. {@code DeviceNotRegistered}); {@code message} is
     * human-readable prose. The prose is still checked as a fallback for older
     * response shapes.
     */
    private static boolean isInvalidToken(ExpoTicket ticket) {
        return isInvalidTokenCode(errorCode(ticket)) || isInvalidTokenCode(ticket.message());
    }

    private static String errorCode(ExpoTicket ticket) {
        if (ticket.details() == null) {
            return null;
        }
        Object code = ticket.details().get("error");
        return code == null ? null : code.toString();
    }

    private static boolean isInvalidTokenCode(String value) {
        return "DeviceNotRegistered".equalsIgnoreCase(value);
    }

    /** Absent fields take Expo's defaults; {@link ExpoPushOptions} sets the urgent ones (NOTIF-11). */
    @JsonInclude(JsonInclude.Include.NON_NULL)
    private record ExpoPushRequest(
            String to,
            String title,
            String body,
            Map<String, String> data,
            String channelId,
            String sound,
            String priority,
            Integer ttl) {

        static ExpoPushRequest of(PushMessage message, String defaultChannelId, String quietChannelId) {
            ExpoPushOptions options = ExpoPushOptions.forData(message.data());
            return new ExpoPushRequest(
                    message.deviceToken(),
                    message.title(),
                    message.body(),
                    message.data().isEmpty() ? null : message.data(),
                    options.quiet() ? quietChannelId : defaultChannelId,
                    options.sound(),
                    options.priority(),
                    options.ttlSeconds());
        }
    }

    @JsonIgnoreProperties(ignoreUnknown = true)
    private record ExpoPushResponse(
            @JsonFormat(with = JsonFormat.Feature.ACCEPT_SINGLE_VALUE_AS_ARRAY) List<ExpoTicket> data) {
    }

    @JsonIgnoreProperties(ignoreUnknown = true)
    private record ExpoTicket(
            String status,
            String id,
            String message,
            @JsonProperty("details")
            Map<String, Object> details) {
    }

    private static final class ExpoPushException extends RuntimeException {
        private final int status;
        private ExpoPushException(int status) {
            this.status = status;
        }
    }
}
