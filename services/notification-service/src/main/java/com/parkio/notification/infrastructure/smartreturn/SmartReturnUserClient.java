package com.parkio.notification.infrastructure.smartreturn;

import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.util.Arrays;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.http.client.HttpClientSettings;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;

@Component
public class SmartReturnUserClient {

    private final RestClient restClient;

    @Autowired
    public SmartReturnUserClient(
            RestClient.Builder builder,
            ObjectProvider<HttpClientSettings> httpClientSettings,
            @Value("${parkio.smart-return.user-service.base-url:http://localhost:8082}") String baseUrl,
            @Value("${parkio.gateway.internal-secret}") String gatewaySecret,
            @Value("${" + SmartReturnRestClients.CONNECT_TIMEOUT_PROPERTY + ":2s}") Duration connectTimeout,
            @Value("${" + SmartReturnRestClients.READ_TIMEOUT_PROPERTY + ":10s}") Duration readTimeout) {
        this(SmartReturnRestClients.build(builder, httpClientSettings.getIfAvailable(HttpClientSettings::defaults),
                baseUrl, gatewaySecret, connectTimeout, readTimeout));
    }

    SmartReturnUserClient(RestClient restClient) {
        this.restClient = restClient;
    }

    /**
     * Claims users for the morning prompt, behind {@code after}, the last user of the claim before; {@code null} begins
     * at the front. An older user-service ignores it and begins at the front every time.
     */
    public List<PromptCandidate> claimDuePrompts(LocalDate promptDate, UUID after, int limit) {
        PromptCandidate[] body = restClient.post()
                .uri(uri -> uri.path("/internal/users/smart-return/due-prompts")
                        .queryParam("promptDate", promptDate)
                        .queryParam("limit", limit)
                        .queryParamIfPresent("after", Optional.ofNullable(after))
                        .build())
                .retrieve()
                .body(PromptCandidate[].class);
        return body == null ? List.of() : Arrays.asList(body);
    }

    public List<ReturnCheckCandidate> claimDueReturnChecks(Instant now, int limit) {
        ReturnCheckCandidate[] body = restClient.post()
                .uri(uri -> uri.path("/internal/users/smart-return/due-return-checks")
                        .queryParam("now", now)
                        .queryParam("limit", limit)
                        .build())
                .retrieve()
                .body(ReturnCheckCandidate[].class);
        return body == null ? List.of() : Arrays.asList(body);
    }

    /**
     * Completes a claimed return check. {@code claimedAt} is the candidate's claim: user-service applies the
     * completion only while that claim is still the plan's current claim (#787). A candidate from an older
     * user-service has none, and then none is sent.
     */
    public void completeReturnCheck(UUID userId, Instant claimedAt, boolean notificationSent, Instant completedAt) {
        restClient.post()
                .uri(uri -> uri.path("/internal/users/smart-return/{userId}/return-check-completed")
                        .queryParamIfPresent("claimedAt", Optional.ofNullable(claimedAt))
                        .queryParam("notificationSent", notificationSent)
                        .queryParam("completedAt", completedAt)
                        .build(userId))
                .retrieve()
                .toBodilessEntity();
    }

    public record PromptCandidate(UUID userId) {
    }

    /**
     * A claimed return check. {@code claimedAt} is the instant user-service stored for the claim, sent back
     * with the completion; it is {@code null} from an older user-service.
     */
    public record ReturnCheckCandidate(
            UUID userId,
            double homeLatitude,
            double homeLongitude,
            String homeLabel,
            int radiusMeters,
            Instant expectedReturnAt,
            boolean claimRetried,
            Instant claimedAt) {
    }
}
