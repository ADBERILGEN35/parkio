package com.parkio.media.infrastructure.client;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.media.application.port.SpotMediaUsage;
import com.parkio.media.infrastructure.web.CorrelationIdFilter;
import java.time.Duration;
import java.util.Collection;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.slf4j.MDC;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.MediaType;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;
import org.springframework.web.client.RestClientResponseException;

/**
 * Client of parking-service's {@code POST /internal/parking/media-usage}
 * ({@code {"mediaIds": [...]}} answered by {@code {"inUse": [...]}}), sent with the shared
 * {@code X-Gateway-Auth} secret like every internal call between the services.
 *
 * <p>Fail closed: only a 200 whose {@code inUse} is an array of ids that were all asked counts as an
 * answer. A timeout, a refused connection, any other status (a parking-service image that predates the
 * endpoint answers 404), an unreadable body, a missing or malformed {@code inUse}, or an id nobody asked
 * about throws {@link UsageUnknownException}, and the caller deletes nothing.
 */
@Component
public class ParkingMediaUsageClient implements SpotMediaUsage {

    private static final Logger log = LoggerFactory.getLogger(ParkingMediaUsageClient.class);

    static final String GATEWAY_AUTH_HEADER = "X-Gateway-Auth";
    static final String PATH = "/internal/parking/media-usage";

    private final RestClient restClient;
    private final ObjectMapper objectMapper;

    public ParkingMediaUsageClient(ObjectMapper objectMapper,
                                   @Value("${parkio.parking.client.base-url}") String baseUrl,
                                   @Value("${parkio.gateway.internal-secret}") String internalSecret,
                                   @Value("${parkio.parking.client.connect-timeout:2s}") Duration connectTimeout,
                                   @Value("${parkio.parking.client.read-timeout:5s}") Duration readTimeout) {
        SimpleClientHttpRequestFactory requestFactory = new SimpleClientHttpRequestFactory();
        requestFactory.setConnectTimeout(connectTimeout);
        requestFactory.setReadTimeout(readTimeout);
        this.objectMapper = objectMapper;
        this.restClient = RestClient.builder()
                .baseUrl(baseUrl)
                .requestFactory(requestFactory)
                .defaultHeader(GATEWAY_AUTH_HEADER, internalSecret)
                .build();
    }

    @Override
    public Set<UUID> inUse(Collection<UUID> mediaIds) {
        Set<UUID> asked = new LinkedHashSet<>(mediaIds);
        if (asked.isEmpty()) {
            return Set.of();
        }
        if (asked.size() > MAX_IDS_PER_QUESTION) {
            throw new IllegalArgumentException("At most " + MAX_IDS_PER_QUESTION + " ids per question");
        }
        String body;
        try {
            body = restClient.post()
                    .uri(PATH)
                    .contentType(MediaType.APPLICATION_JSON)
                    .accept(MediaType.APPLICATION_JSON)
                    .headers(headers -> {
                        String traceId = MDC.get(CorrelationIdFilter.MDC_KEY);
                        if (traceId != null && !traceId.isBlank()) {
                            headers.set(CorrelationIdFilter.HEADER, traceId);
                        }
                    })
                    .body(objectMapper.writeValueAsString(Map.of("mediaIds", List.copyOf(asked))))
                    .retrieve()
                    .body(String.class);
        } catch (RestClientResponseException ex) {
            throw unknown("status " + ex.getStatusCode().value());
        } catch (RestClientException ex) {
            throw unknown(ex.getClass().getSimpleName());
        } catch (Exception ex) {
            throw unknown(ex.getClass().getSimpleName());
        }
        return parse(body, asked);
    }

    private Set<UUID> parse(String body, Set<UUID> asked) {
        JsonNode inUse;
        try {
            inUse = body == null ? null : objectMapper.readTree(body).get("inUse");
        } catch (Exception unreadable) {
            throw unknown("unreadable answer");
        }
        if (inUse == null || !inUse.isArray()) {
            throw unknown("answer without an inUse list");
        }
        Set<UUID> used = new HashSet<>();
        for (JsonNode id : inUse) {
            UUID mediaId;
            try {
                mediaId = id.isTextual() ? UUID.fromString(id.asText()) : null;
            } catch (IllegalArgumentException notAnId) {
                mediaId = null;
            }
            if (mediaId == null || !asked.contains(mediaId)) {
                throw unknown("answer names an id that was not asked");
            }
            used.add(mediaId);
        }
        return Set.copyOf(used);
    }

    private static UsageUnknownException unknown(String reason) {
        log.warn("parking-service media-usage gave no clear answer ({}); keeping the photos", reason);
        return new UsageUnknownException("parking-service media usage unknown: " + reason);
    }
}
