package com.parkio.gateway.infrastructure.config;

import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.Map;
import org.springframework.beans.factory.config.BeanPostProcessor;
import org.springframework.boot.convert.DurationStyle;
import org.springframework.cloud.gateway.config.GatewayProperties;
import org.springframework.cloud.gateway.route.RouteDefinition;
import org.springframework.cloud.gateway.support.RouteMetadataUtils;
import org.springframework.stereotype.Component;

/**
 * Lets a route state its response timeout the way the global one is stated ({@code 30s}).
 *
 * <p>The routing filter reads a route's {@code response-timeout} metadata as a number of
 * milliseconds only; for any other value it uses the global timeout without a word. Here the
 * value is read as a duration as soon as the routes are bound and stored in milliseconds. A
 * value that is not a duration, or not above zero, stops the start. A bare number stays a
 * number of milliseconds.
 *
 * <p>A blank value (an environment variable that is set but empty, which a placeholder default
 * does not cover) takes the route's {@code response-timeout-default} instead.
 */
@Component
public class RouteResponseTimeoutMetadata implements BeanPostProcessor {

    static final String RESPONSE_TIMEOUT_DEFAULT_ATTR = RouteMetadataUtils.RESPONSE_TIMEOUT_ATTR + "-default";

    @Override
    public Object postProcessAfterInitialization(Object bean, String beanName) {
        if (bean instanceof GatewayProperties gateway) {
            gateway.getRoutes().forEach(RouteResponseTimeoutMetadata::toMilliseconds);
        }
        return bean;
    }

    private static void toMilliseconds(RouteDefinition route) {
        Object configured = route.getMetadata().get(RouteMetadataUtils.RESPONSE_TIMEOUT_ATTR);
        if (configured == null) {
            return;
        }
        if (configured.toString().isBlank() && route.getMetadata().get(RESPONSE_TIMEOUT_DEFAULT_ATTR) != null) {
            configured = route.getMetadata().get(RESPONSE_TIMEOUT_DEFAULT_ATTR);
        }
        Duration timeout;
        try {
            timeout = DurationStyle.detectAndParse(configured.toString().trim());
        } catch (IllegalArgumentException ex) {
            throw new IllegalStateException(
                    "Route " + route.getId() + ": response-timeout '" + configured + "' is not a duration", ex);
        }
        // The routing filter reads a negative value as "no timeout at all" for the route.
        if (!timeout.isPositive()) {
            throw new IllegalStateException(
                    "Route " + route.getId() + ": response-timeout '" + configured + "' must be above zero");
        }
        Map<String, Object> metadata = new LinkedHashMap<>(route.getMetadata());
        metadata.put(RouteMetadataUtils.RESPONSE_TIMEOUT_ATTR, timeout.toMillis());
        metadata.remove(RESPONSE_TIMEOUT_DEFAULT_ATTR);
        route.setMetadata(metadata);
    }
}
