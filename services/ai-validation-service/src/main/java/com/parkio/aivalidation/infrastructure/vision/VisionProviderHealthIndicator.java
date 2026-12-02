package com.parkio.aivalidation.infrastructure.vision;

import com.parkio.aivalidation.infrastructure.config.RealVisionProviderCondition;
import com.parkio.aivalidation.infrastructure.config.VisionProperties;
import java.util.LinkedHashMap;
import java.util.Map;
import org.springframework.boot.health.contributor.Health;
import org.springframework.boot.health.contributor.HealthIndicator;
import org.springframework.context.annotation.Conditional;
import org.springframework.stereotype.Component;

/**
 * Readiness detail for vision: provider/model configured and last successful call.
 * Checks the active provider's key presence only (no network call). Never exposes API
 * keys or image payloads.
 */
@Component("visionProvider")
@Conditional(RealVisionProviderCondition.class)
public class VisionProviderHealthIndicator implements HealthIndicator {

    private final VisionProperties properties;
    private final VisionProviderClient providerClient;
    private final VisionMetrics metrics;

    public VisionProviderHealthIndicator(VisionProperties properties,
                                         VisionProviderClient providerClient,
                                         VisionMetrics metrics) {
        this.properties = properties;
        this.providerClient = providerClient;
        this.metrics = metrics;
    }

    @Override
    public Health health() {
        String apiKey = "claude".equals(providerClient.providerId())
                ? properties.getClaude().getApiKey()
                : properties.getGemini().getApiKey();
        boolean keyPresent = apiKey != null && !apiKey.isBlank();
        Map<String, Object> details = new LinkedHashMap<>();
        details.put("providerConfigured", keyPresent);
        details.put("providerId", providerClient.providerId());
        details.put("modelConfigured", providerClient.modelId());
        details.put("lastSuccessfulProviderCallEpochSeconds", metrics.lastSuccessEpochSeconds());
        if (!keyPresent) {
            return Health.down().withDetails(details).build();
        }
        return Health.up().withDetails(details).build();
    }
}
