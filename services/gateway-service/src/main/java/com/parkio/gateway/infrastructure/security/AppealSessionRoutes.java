package com.parkio.gateway.infrastructure.security;

import java.util.List;
import org.springframework.http.HttpMethod;
import org.springframework.http.server.PathContainer;
import org.springframework.web.util.pattern.PathPattern;
import org.springframework.web.util.pattern.PathPatternParser;

/**
 * The only routes an appeal session may reach: the suspended account's own decisions and the
 * appeal form. Every other route answers {@code 403} for such a token, staff routes included,
 * whatever roles the account holds.
 */
public final class AppealSessionRoutes {

    private record Route(HttpMethod method, PathPattern pattern) {
    }

    private static final PathPatternParser PARSER = PathPatternParser.defaultInstance;
    private static final List<Route> ROUTES = List.of(
            new Route(HttpMethod.GET, PARSER.parse("/api/v1/moderation/cases/me")),
            new Route(HttpMethod.POST, PARSER.parse("/api/v1/moderation/appeals")));

    private AppealSessionRoutes() {
    }

    public static boolean allows(HttpMethod method, PathContainer path) {
        return ROUTES.stream().anyMatch(route -> route.method().equals(method) && route.pattern().matches(path));
    }
}
