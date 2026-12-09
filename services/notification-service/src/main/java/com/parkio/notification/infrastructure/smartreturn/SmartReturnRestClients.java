package com.parkio.notification.infrastructure.smartreturn;

import java.time.Duration;
import org.springframework.boot.http.client.ClientHttpRequestFactoryBuilder;
import org.springframework.boot.http.client.HttpClientSettings;
import org.springframework.web.client.RestClient;

/**
 * The transport of the Smart Return calls to user-service and parking-service. Both timeouts are bounded: a peer that
 * accepts the connection and never answers would otherwise hold the Smart Return job, and the claims it took, until
 * the process restarts.
 */
final class SmartReturnRestClients {

    static final String CONNECT_TIMEOUT_PROPERTY = "parkio.smart-return.http.connect-timeout";
    static final String READ_TIMEOUT_PROPERTY = "parkio.smart-return.http.read-timeout";
    static final Duration MAX_CONNECT_TIMEOUT = Duration.ofSeconds(10);
    /** Below the 300 s claim lease user-service gives a return check, so a slow call cannot outlive its claim. */
    static final Duration MAX_READ_TIMEOUT = Duration.ofSeconds(30);

    private SmartReturnRestClients() {
    }

    static RestClient build(RestClient.Builder builder, HttpClientSettings settings, String baseUrl,
            String gatewaySecret, Duration connectTimeout, Duration readTimeout) {
        requireBounded(CONNECT_TIMEOUT_PROPERTY + " (PARKIO_SMART_RETURN_HTTP_CONNECT_TIMEOUT)",
                connectTimeout, MAX_CONNECT_TIMEOUT);
        requireBounded(READ_TIMEOUT_PROPERTY + " (PARKIO_SMART_RETURN_HTTP_READ_TIMEOUT)",
                readTimeout, MAX_READ_TIMEOUT);
        return builder
                .requestFactory(ClientHttpRequestFactoryBuilder.jdk()
                        .build(settings.withTimeouts(connectTimeout, readTimeout)))
                .baseUrl(baseUrl)
                .defaultHeader("X-Gateway-Auth", gatewaySecret)
                .build();
    }

    private static void requireBounded(String property, Duration value, Duration max) {
        if (value == null || value.isNegative() || value.isZero() || value.compareTo(max) > 0) {
            throw new IllegalStateException(property + " must be greater than 0 and at most " + max + ", got " + value);
        }
    }
}
