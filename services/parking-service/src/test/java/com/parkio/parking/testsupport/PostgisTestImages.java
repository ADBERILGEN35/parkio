package com.parkio.parking.testsupport;

import org.testcontainers.utility.DockerImageName;

/**
 * Shared PostGIS Testcontainers image selection for parking-service ITs.
 *
 * <p>The default is the image that production is pinned to
 * ({@code docker/docker-compose.infra-release-pins.yml}, PostgreSQL 16.16 with PostGIS 3.7). Override with
 * {@code -Dparkio.postgis.image=<image>} (optionally with digest) for Mode A parity runs
 * against a newer pinned PostGIS build. Do not use floating {@code latest}.
 */
public final class PostgisTestImages {

    public static final String DEFAULT_IMAGE =
            "postgis/postgis@sha256:7c8b8ae51a120441fc62a8ff5a3109dd9d8f5f118394092b43d35615bc42bfbf";
    public static final String SYSTEM_PROPERTY = "parkio.postgis.image";

    private PostgisTestImages() {}

    public static String imageReference() {
        String override = System.getProperty(SYSTEM_PROPERTY);
        if (override == null || override.isBlank()) {
            return DEFAULT_IMAGE;
        }
        return override.trim();
    }

    public static DockerImageName dockerImageName() {
        return DockerImageName.parse(imageReference()).asCompatibleSubstituteFor("postgres");
    }
}
