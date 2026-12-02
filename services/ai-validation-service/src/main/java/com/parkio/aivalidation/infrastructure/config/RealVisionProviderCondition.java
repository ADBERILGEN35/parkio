package com.parkio.aivalidation.infrastructure.config;

import org.springframework.boot.autoconfigure.condition.AnyNestedCondition;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;

/**
 * Matches when {@code parkio.ai.vision.provider} selects a real vision provider
 * ({@code gemini} or {@code claude}). The default {@code heuristic} does not match.
 */
public class RealVisionProviderCondition extends AnyNestedCondition {

    public RealVisionProviderCondition() {
        super(ConfigurationPhase.PARSE_CONFIGURATION);
    }

    @ConditionalOnProperty(name = "parkio.ai.vision.provider", havingValue = "gemini")
    static class Gemini {
    }

    @ConditionalOnProperty(name = "parkio.ai.vision.provider", havingValue = "claude")
    static class Claude {
    }
}
