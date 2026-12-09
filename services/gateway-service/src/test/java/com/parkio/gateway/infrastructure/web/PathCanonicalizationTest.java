package com.parkio.gateway.infrastructure.web;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

class PathCanonicalizationTest {

    @ParameterizedTest
    @ValueSource(strings = {
            "/api/v1/analytics/users/../overview",
            "/api/v1/parking/../../../internal/admin",
            "/api/v1/parking/%2e%2e/%2e%2e/internal",
            "/api/v1/parking/%252e%252e/secret",
            "/api/v1/parking/foo//bar",
            "/api/v1/parking/foo\\bar",
            "/api/v1/parking/..%2f..%2fetc/passwd",
            // The exact-path rule for the review queue does not match these, its route does.
            "/api/v1/parking/./review-queue",
            "/api/v1/parking/%2e/review-queue",
            "/api/v1/parking/review-queue/.",
            // Path parameters: a server that drops them first reads "/./", "/../" and "//" here.
            "/api/v1/parking/.;x/review-queue",
            "/api/v1/analytics/users/..;/overview",
            "/api/v1/parking/;x/review-queue",
            "/api/v1/parking/%2e%3bx/review-queue",
            "/api/v1/analytics/users/..%3b/overview",
            "/api/v1/parking/.%253bx/review-queue",
            "/api/v1/parking/review-queue;x=1"
    })
    void rejectsUnsafePaths(String path) {
        assertThat(PathCanonicalization.isUnsafeRawPath(path)).isTrue();
    }

    @ParameterizedTest
    @ValueSource(strings = {
            "/api/v1/parking/spots/nearby",
            "/api/v1/auth/login",
            "/api/v1/users/me",
            "/api/v1/analytics/users/overview",
            "/api/v1/media/upload",
            "/api/v1/auth/.well-known/jwks.json"
    })
    void allowsNormalPaths(String path) {
        assertThat(PathCanonicalization.isUnsafeRawPath(path)).isFalse();
    }
}