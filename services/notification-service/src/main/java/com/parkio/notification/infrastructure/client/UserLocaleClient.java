package com.parkio.notification.infrastructure.client;

import com.parkio.notification.application.port.UserLocalePort;
import com.parkio.notification.domain.NotificationLocale;
import java.time.Duration;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.http.client.ClientHttpRequestFactoryBuilder;
import org.springframework.boot.http.client.HttpClientSettings;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;

/**
 * Reads preferredLocale from user-service. Failures (network, 404 already mapped
 * to default upstream, unexpected errors) return the product default {@code tr}.
 *
 * <p>Both timeouts are bounded (#721). The lookup runs while a notification is created, mostly in the
 * Kafka listener's transaction, so a user-service that never answers would hold the listener and its
 * partition. A connection that does not open within the connect timeout, or an answer that does not
 * complete within the read timeout, falls back to {@code tr} like any other failure.
 */
@Component
public class UserLocaleClient implements UserLocalePort {

    /**
     * The upper bound of each timeout. The listener takes up to 100 records a poll and must poll again
     * within 300s; 100 lookups that each wait the full bound stay under that.
     */
    static final Duration MAX_TIMEOUT = Duration.ofSeconds(2);

    private static final Logger log = LoggerFactory.getLogger(UserLocaleClient.class);

    private final RestClient restClient;

    public UserLocaleClient(
            RestClient.Builder builder,
            ObjectProvider<HttpClientSettings> httpClientSettings,
            @Value("${parkio.notification.user-service.base-url:http://localhost:8082}")
                    String baseUrl,
            @Value("${parkio.gateway.internal-secret}") String gatewaySecret,
            @Value("${parkio.notification.user-service.connect-timeout:1s}") Duration connectTimeout,
            @Value("${parkio.notification.user-service.read-timeout:2s}") Duration readTimeout) {
        requireBounded("parkio.notification.user-service.connect-timeout (PARKIO_USER_LOCALE_CONNECT_TIMEOUT)",
                connectTimeout);
        requireBounded("parkio.notification.user-service.read-timeout (PARKIO_USER_LOCALE_READ_TIMEOUT)",
                readTimeout);
        HttpClientSettings settings = httpClientSettings.getIfAvailable(HttpClientSettings::defaults)
                .withTimeouts(connectTimeout, readTimeout);
        this.restClient = builder
                .requestFactory(ClientHttpRequestFactoryBuilder.jdk().build(settings))
                .baseUrl(baseUrl)
                .defaultHeader("X-Gateway-Auth", gatewaySecret)
                .build();
    }

    @Override
    public NotificationLocale resolvePreferredLocale(UUID userId) {
        try {
            PreferredLocaleResponse body = restClient.get()
                    .uri("/internal/users/{userId}/preferred-locale", userId)
                    .retrieve()
                    .body(PreferredLocaleResponse.class);
            if (body == null || body.preferredLocale() == null) {
                return NotificationLocale.DEFAULT;
            }
            return NotificationLocale.parseOrDefault(body.preferredLocale());
        } catch (RestClientException ex) {
            // A warning without the stack trace, so a slow or failing user-service shows in the logs.
            log.warn("Could not resolve preferredLocale for {}, rendering in {}: {}",
                    userId, NotificationLocale.DEFAULT.code(), ex.getClass().getSimpleName());
            return NotificationLocale.DEFAULT;
        }
    }

    private static void requireBounded(String property, Duration value) {
        if (value == null || value.isNegative() || value.isZero() || value.compareTo(MAX_TIMEOUT) > 0) {
            throw new IllegalStateException(
                    property + " must be greater than 0 and at most " + MAX_TIMEOUT + ", got " + value);
        }
    }

    record PreferredLocaleResponse(String preferredLocale) {
    }
}
