package com.parkio.parking.presentation;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.http.server.RequestPath;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;
import org.springframework.web.util.pattern.PathPattern;
import org.springframework.web.util.pattern.PathPatternParser;

/**
 * Puts {@value #HEADER} on every answer of {@value #PATH} (C28 item 4): {@code true} exactly when
 * {@code GET /api/v1/parking/roadside/nearby} exists (municipal, İZELMAN and roadside publication all
 * switched on), else {@code false}. Clients ask for roadside parking only after an answer said {@code true},
 * instead of collecting a 404.
 *
 * <p>A filter, not the handler, sets it: it runs before {@code GatewayAuthFilter} and before argument binding,
 * so the gateway check's 401, a missing or mistyped coordinate (400 {@code MALFORMED_REQUEST}), a refused
 * query (400 {@code INVALID_REQUEST}) and an unexpected failure (500) carry it like a list does. Shares its
 * order with {@code ParkingSessionNoStoreFilter}; their paths do not overlap.
 */
@Component
@Order(Ordered.HIGHEST_PRECEDENCE + 1)
public class RoadsidePublishedHeaderFilter extends OncePerRequestFilter {

    public static final String HEADER = "X-Parkio-Roadside-Published";
    static final String PATH = "/api/v1/parking/facilities/nearby";
    /**
     * Matched like Spring MVC routes a request: per decoded segment, without {@code ;} parameters. A raw URI
     * comparison would let {@code near%62y} or {@code nearby;x=1} reach the list without the header.
     */
    private static final PathPattern ROUTE = PathPatternParser.defaultInstance.parse(PATH);

    private final ObjectProvider<RoadsideParkingController> roadside;
    private volatile Boolean published;

    /** The roadside endpoint exists exactly when its controller does, so the header follows its switches. */
    public RoadsidePublishedHeaderFilter(ObjectProvider<RoadsideParkingController> roadside) {
        this.roadside = roadside;
    }

    @Override
    protected boolean shouldNotFilter(HttpServletRequest request) {
        RequestPath path = RequestPath.parse(request.getRequestURI(), request.getContextPath());
        return !ROUTE.matches(path.pathWithinApplication());
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws ServletException, IOException {
        response.setHeader(HEADER, Boolean.toString(published()));
        chain.doFilter(request, response);
    }

    /** Looked up on the first request, when every controller exists; filters are built before them. */
    private boolean published() {
        Boolean value = published;
        if (value == null) {
            value = roadside.getIfAvailable() != null;
            published = value;
        }
        return value;
    }
}
