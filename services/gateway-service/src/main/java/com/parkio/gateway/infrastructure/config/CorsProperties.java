package com.parkio.gateway.infrastructure.config;

import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * Binds {@code parkio.gateway.cors.*}. Origins are environment-specific and empty
 * by default — no cross-origin browser access is permitted unless explicitly
 * configured (safe default, ai-context/07).
 */
@ConfigurationProperties(prefix = "parkio.gateway.cors")
public class CorsProperties {

    private List<String> allowedOrigins = new ArrayList<>();
    /**
     * Origins that only post the public waitlist form (the marketing site): no credentials and
     * no other path. An origin listed here is treated this way even if it is also an allowed origin.
     */
    private List<String> publicOrigins = new ArrayList<>();
    private List<String> allowedMethods = List.of("GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS");
    private List<String> allowedHeaders = List.of("*");
    private boolean allowCredentials = false;
    private Duration maxAge = Duration.ofHours(1);

    public List<String> getAllowedOrigins() {
        return allowedOrigins;
    }

    public void setAllowedOrigins(List<String> allowedOrigins) {
        this.allowedOrigins = allowedOrigins;
    }

    public List<String> getPublicOrigins() {
        return publicOrigins;
    }

    public void setPublicOrigins(List<String> publicOrigins) {
        this.publicOrigins = publicOrigins;
    }

    public List<String> getAllowedMethods() {
        return allowedMethods;
    }

    public void setAllowedMethods(List<String> allowedMethods) {
        this.allowedMethods = allowedMethods;
    }

    public List<String> getAllowedHeaders() {
        return allowedHeaders;
    }

    public void setAllowedHeaders(List<String> allowedHeaders) {
        this.allowedHeaders = allowedHeaders;
    }

    public boolean isAllowCredentials() {
        return allowCredentials;
    }

    public void setAllowCredentials(boolean allowCredentials) {
        this.allowCredentials = allowCredentials;
    }

    public Duration getMaxAge() {
        return maxAge;
    }

    public void setMaxAge(Duration maxAge) {
        this.maxAge = maxAge;
    }
}
