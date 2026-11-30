package com.parkio.gateway.infrastructure.config;

import com.parkio.gateway.infrastructure.web.CorrelationIdWebFilter;
import com.parkio.gateway.shared.GatewayHeaders;
import java.util.List;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.annotation.Order;
import org.springframework.web.cors.CorsConfiguration;
import org.springframework.web.cors.reactive.CorsWebFilter;
import org.springframework.web.cors.reactive.UrlBasedCorsConfigurationSource;

/**
 * Reactive CORS for the edge, driven entirely by {@link CorsProperties}. Applied to
 * all paths; with no configured origins it denies cross-origin browser requests.
 */
@Configuration
public class CorsConfig {

    /**
     * Right after the correlation id and before every filter that answers a request itself,
     * such as {@code WaitlistAdminSecurityWebFilter} ({@code HIGHEST_PRECEDENCE + 5}). Without an
     * order the filter ran last, so a cross-origin 401 or 403 from those filters had no CORS
     * headers: the browser hid it as a network error, and the client never refreshed (#687).
     */
    public static final int ORDER = CorrelationIdWebFilter.ORDER + 1;

    @Bean
    @Order(ORDER)
    public CorsWebFilter corsWebFilter(CorsProperties properties) {
        CorsConfiguration config = new CorsConfiguration();
        if (properties.isAllowCredentials() && properties.getAllowedOrigins().contains("*")) {
            throw new IllegalStateException("CORS credentials cannot be enabled with wildcard origins");
        }
        config.setAllowedOrigins(properties.getAllowedOrigins());
        config.setAllowedMethods(properties.getAllowedMethods());
        config.setAllowedHeaders(properties.getAllowedHeaders());
        config.setAllowCredentials(properties.isAllowCredentials());
        // A cross-origin admin client must be able to read the export's truncation report.
        config.setExposedHeaders(List.of(GatewayHeaders.EXPORT_ROW_LIMIT, GatewayHeaders.EXPORT_MATCHING_ROWS,
                GatewayHeaders.EXPORT_TRUNCATED));
        config.setMaxAge(properties.getMaxAge());

        UrlBasedCorsConfigurationSource source = new UrlBasedCorsConfigurationSource();
        source.registerCorsConfiguration("/**", config);
        return new CorsWebFilter(source);
    }
}
