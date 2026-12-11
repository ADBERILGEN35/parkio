package com.parkio.gateway.infrastructure.config;

import com.parkio.gateway.infrastructure.web.CorrelationIdWebFilter;
import com.parkio.gateway.shared.GatewayHeaders;
import java.util.List;
import java.util.Set;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.annotation.Order;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.server.reactive.ServerHttpRequest;
import org.springframework.web.cors.CorsConfiguration;
import org.springframework.web.cors.reactive.CorsWebFilter;
import org.springframework.web.server.ServerWebExchange;

/**
 * Reactive CORS for the edge, driven entirely by {@link CorsProperties}. Applied to
 * all paths; with no configured origins it denies cross-origin browser requests.
 *
 * <p>Allowed origins are the apps: every path, with credentials when enabled. A public origin
 * (the marketing site) may only post the waitlist form, without credentials: an origin that
 * could read credentialed responses could also use the refresh cookie of whoever is signed in.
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

    /** What the marketing site's form calls. The admin endpoints under the same prefix are not part of it. */
    private static final Set<String> PUBLIC_FORM_PATHS =
            Set.of("/api/v1/waitlist", "/api/v1/waitlist/confirm", "/api/v1/waitlist/withdraw");

    @Bean
    @Order(ORDER)
    public CorsWebFilter corsWebFilter(CorsProperties properties) {
        if (properties.isAllowCredentials() && properties.getAllowedOrigins().contains("*")) {
            throw new IllegalStateException("CORS credentials cannot be enabled with wildcard origins");
        }
        if (properties.getPublicOrigins().contains("*")) {
            // It would turn every origin, the apps included, into a public one.
            throw new IllegalStateException("CORS public origins cannot be a wildcard");
        }
        CorsConfiguration publicForm = new CorsConfiguration();
        publicForm.setAllowedOrigins(properties.getPublicOrigins());
        publicForm.setAllowedMethods(List.of(HttpMethod.POST.name()));
        publicForm.setAllowedHeaders(properties.getAllowedHeaders());
        publicForm.setMaxAge(properties.getMaxAge());

        CorsConfiguration app = new CorsConfiguration();
        // An origin named as public gets the public grant only, also while it is still listed as allowed.
        app.setAllowedOrigins(properties.getAllowedOrigins().stream()
                .filter(origin -> publicForm.checkOrigin(origin) == null)
                .toList());
        app.setAllowedMethods(properties.getAllowedMethods());
        app.setAllowedHeaders(properties.getAllowedHeaders());
        app.setAllowCredentials(properties.isAllowCredentials());
        // A cross-origin admin client must be able to read the export's truncation report, every
        // client the wait a 503 or 429 asks for, and the correlation id the gateway minted (the web
        // app does not send its own); a browser hides other response headers.
        app.setExposedHeaders(List.of(GatewayHeaders.EXPORT_ROW_LIMIT, GatewayHeaders.EXPORT_MATCHING_ROWS,
                GatewayHeaders.EXPORT_TRUNCATED, HttpHeaders.RETRY_AFTER, GatewayHeaders.CORRELATION_ID,
                GatewayHeaders.ROADSIDE_PUBLISHED));
        app.setMaxAge(properties.getMaxAge());

        return new CorsWebFilter(exchange -> isPublicForm(exchange, publicForm) ? publicForm : app);
    }

    private static boolean isPublicForm(ServerWebExchange exchange, CorsConfiguration publicForm) {
        ServerHttpRequest request = exchange.getRequest();
        return publicForm.checkOrigin(request.getHeaders().getOrigin()) != null
                && PUBLIC_FORM_PATHS.contains(request.getPath().pathWithinApplication().value());
    }
}
