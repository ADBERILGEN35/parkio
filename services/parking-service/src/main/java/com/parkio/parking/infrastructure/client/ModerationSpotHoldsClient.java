package com.parkio.parking.infrastructure.client;

import com.parkio.parking.application.port.ModerationSpotHolds;
import com.parkio.parking.infrastructure.web.CorrelationIdFilter;
import java.time.Duration;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import org.slf4j.MDC;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.MediaType;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;
import org.springframework.web.client.RestClientResponseException;

/**
 * Asks moderation-service ({@code POST /internal/moderation/spot-holds}) with the shared
 * {@code X-Gateway-Auth} secret. Fail closed: an error status (an image without the endpoint answers 404), no
 * connection, a timeout, or a body that is not a list of asked spots is {@link HoldsUnknownException}, never
 * "none held".
 */
@Component
public class ModerationSpotHoldsClient implements ModerationSpotHolds {

    static final String GATEWAY_AUTH_HEADER = "X-Gateway-Auth";

    private final RestClient restClient;

    public ModerationSpotHoldsClient(RestClient.Builder restClientBuilder,
                                     @Value("${parkio.moderation.client.base-url}") String baseUrl,
                                     @Value("${parkio.gateway.internal-secret}") String internalSecret,
                                     @Value("${parkio.moderation.client.connect-timeout:2s}") Duration connectTimeout,
                                     @Value("${parkio.moderation.client.read-timeout:5s}") Duration readTimeout) {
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
    public Set<UUID> heldSpots(List<AskedSpot> spots) {
        if (spots.size() > MAX_IDS_PER_QUESTION) {
            throw new IllegalArgumentException("at most " + MAX_IDS_PER_QUESTION + " spots per question");
        }
        SpotHoldsAnswer answer;
        try {
            answer = restClient.post()
                    .uri("/internal/moderation/spot-holds")
                    .contentType(MediaType.APPLICATION_JSON)
                    .headers(headers -> {
                        String traceId = MDC.get(CorrelationIdFilter.MDC_KEY);
                        if (traceId != null && !traceId.isBlank()) {
                            headers.set(CorrelationIdFilter.HEADER, traceId);
                        }
                    })
                    .body(Map.of("spots", spots))
                    .retrieve()
                    .body(SpotHoldsAnswer.class);
        } catch (RestClientResponseException ex) {
            throw new HoldsUnknownException("moderation-service answered " + ex.getStatusCode().value());
        } catch (RestClientException ex) {
            throw new HoldsUnknownException("moderation-service not reached: " + ex.getClass().getSimpleName());
        }
        Set<UUID> asked = spots.stream().map(AskedSpot::spotId).collect(Collectors.toSet());
        if (answer == null || answer.held() == null || !asked.containsAll(answer.held())) {
            throw new HoldsUnknownException("moderation-service gave no usable answer");
        }
        return new HashSet<>(answer.held());
    }

    /** Local copy of moderation-service's internal answer: never shared across services. */
    record SpotHoldsAnswer(List<UUID> held) {
    }
}
