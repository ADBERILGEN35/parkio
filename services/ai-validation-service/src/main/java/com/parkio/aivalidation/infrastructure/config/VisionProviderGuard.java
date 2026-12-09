package com.parkio.aivalidation.infrastructure.config;

import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import java.util.List;
import java.util.Locale;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.context.annotation.Configuration;

/**
 * Makes the active vision provider explicit. An unknown {@code parkio.ai.vision.provider}
 * (a typo such as {@code claud}) stops startup instead of silently running the placeholder
 * classifier, which sends every photo to manual review. The placeholder itself stays
 * allowed, as before, but logs a warning and, like every provider, is reported by the
 * gauge {@code parkio.ai.vision.provider.info{provider=...}} = 1, so a host running it can be
 * seen and alerted on.
 */
@Configuration(proxyBeanMethods = false)
public class VisionProviderGuard {

    static final String HEURISTIC = "heuristic";
    static final List<String> KNOWN_PROVIDERS = List.of(HEURISTIC, "gemini", "claude");
    static final String PROVIDER_INFO_GAUGE = "parkio.ai.vision.provider.info";

    private static final Logger log = LoggerFactory.getLogger(VisionProviderGuard.class);

    public VisionProviderGuard(VisionProperties properties, ObjectProvider<MeterRegistry> meterRegistry) {
        String provider = activeProvider(properties.getProvider());
        if (HEURISTIC.equals(provider)) {
            log.warn("AI vision provider is '{}' (unset or explicit): photos are not analysed and every "
                    + "spot waits for manual review. Set parkio.ai.vision.provider (PARKIO_AI_VISION_PROVIDER) "
                    + "to gemini or claude to enable the vision check.", HEURISTIC);
        }
        meterRegistry.ifAvailable(registry -> Gauge.builder(PROVIDER_INFO_GAUGE, () -> 1)
                .description("Active AI vision provider (always 1; the provider tag names it)")
                .tag("provider", provider)
                .register(registry));
    }

    /** The configured provider in lower case; unset means the placeholder. */
    static String activeProvider(String configured) {
        if (configured == null || configured.isBlank()) {
            return HEURISTIC;
        }
        // No trimming: the provider condition that wires the vision beans compares the raw value,
        // so " claude" would pass here yet run the placeholder.
        String provider = configured.toLowerCase(Locale.ROOT);
        if (!KNOWN_PROVIDERS.contains(provider)) {
            throw new IllegalStateException("parkio.ai.vision.provider='" + configured
                    + "' is not a known provider (check for spaces); use one of: "
                    + String.join(", ", KNOWN_PROVIDERS));
        }
        return provider;
    }
}
