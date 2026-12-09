package com.parkio.moderation.infrastructure.client;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.moderation.application.port.SpotSubmitterCheck;
import com.parkio.moderation.domain.exception.ModerationErrorCode;
import com.parkio.moderation.domain.exception.ModerationException;
import com.parkio.moderation.infrastructure.web.CorrelationIdFilter;
import java.time.Duration;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.slf4j.MDC;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;
import org.springframework.web.client.RestClientResponseException;

/**
 * Synchronous client for parking-service's internal submitter check
 * ({@code GET /internal/parking/spots/{spotId}/submitter-check}, #808), which says whether the
 * user in {@code X-User-Id} submitted the spot. Sends the shared {@code X-Gateway-Auth} secret and
 * the bound {@code X-Correlation-Id}.
 *
 * <p>Fail closed: only a {@code 404 SPOT_NOT_FOUND} means "parking-service does not know the spot"
 * (answered as {@link Answer#UNKNOWN_SPOT}). Any other failure, including a 404 without that code (such
 * as a parking-service image that predates the endpoint) or an answer without the field, throws
 * {@code PARKING_UNAVAILABLE} (503), so no decision that needs the check is recorded without it.
 */
@Component
public class ParkingSpotSubmitterClient implements SpotSubmitterCheck {

    private static final Logger log = LoggerFactory.getLogger(ParkingSpotSubmitterClient.class);

    static final String GATEWAY_AUTH_HEADER = "X-Gateway-Auth";
    static final String USER_ID_HEADER = "X-User-Id";
    static final String SPOT_NOT_FOUND = "SPOT_NOT_FOUND";

    private static final ObjectMapper ERROR_READER = new ObjectMapper();

    private final RestClient restClient;

    public ParkingSpotSubmitterClient(RestClient.Builder restClientBuilder,
                                      @Value("${parkio.parking.client.base-url}") String baseUrl,
                                      @Value("${parkio.gateway.internal-secret}") String internalSecret,
                                      @Value("${parkio.parking.client.connect-timeout:2s}") Duration connectTimeout,
                                      @Value("${parkio.parking.client.read-timeout:3s}") Duration readTimeout) {
        SimpleClientHttpRequestFactory requestFactory = new SimpleClientHttpRequestFactory();
        requestFactory.setConnectTimeout(connectTimeout);
        requestFactory.setReadTimeout(readTimeout);
        this.restClient = restClientBuilder
                .baseUrl(baseUrl)
                .requestFactory(requestFactory)
                .defaultHeader(GATEWAY_AUTH_HEADER, internalSecret)
                .build();
    }

    @Override
    public Answer check(UUID spotId, UUID userId) {
        SubmitterCheckResponse response;
        try {
            response = restClient.get()
                    .uri("/internal/parking/spots/{spotId}/submitter-check", spotId)
                    .headers(headers -> {
                        headers.set(USER_ID_HEADER, userId.toString());
                        String traceId = MDC.get(CorrelationIdFilter.MDC_KEY);
                        if (traceId != null && !traceId.isBlank()) {
                            headers.set(CorrelationIdFilter.HEADER, traceId);
                        }
                    })
                    .retrieve()
                    .body(SubmitterCheckResponse.class);
        } catch (RestClientResponseException ex) {
            if (ex.getStatusCode().value() == HttpStatus.NOT_FOUND.value()
                    && SPOT_NOT_FOUND.equals(errorCode(ex))) {
                // parking-service does not know the spot (never created, or erased since).
                return Answer.UNKNOWN_SPOT;
            }
            log.warn("parking-service submitter check failed with status {}", ex.getStatusCode().value());
            throw unavailable();
        } catch (RestClientException ex) {
            log.warn("parking-service submitter check failed: {}", ex.getClass().getSimpleName());
            throw unavailable();
        }
        if (response == null || response.submittedByUser() == null) {
            log.warn("parking-service submitter check answered without submittedByUser");
            throw unavailable();
        }
        return response.submittedByUser() ? Answer.SUBMITTED : Answer.NOT_SUBMITTED;
    }

    private static String errorCode(RestClientResponseException ex) {
        try {
            JsonNode body = ERROR_READER.readTree(ex.getResponseBodyAsString());
            return body == null ? null : body.path("code").asText(null);
        } catch (Exception unreadable) {
            return null;
        }
    }

    private static ModerationException unavailable() {
        return new ModerationException(ModerationErrorCode.PARKING_UNAVAILABLE,
                "Could not check who submitted the spot. Please try again.");
    }

    /** Local copy of parking-service's internal answer: never shared across services. */
    record SubmitterCheckResponse(UUID spotId, Boolean submittedByUser) {
    }
}
