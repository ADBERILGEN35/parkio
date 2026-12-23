plugins {
    id("parkio.spring-service")
}

description = "Parking spots, availability and reservations"

dependencyManagement {
    imports {
        // Spring Cloud's BOM manages Resilience4j 2.2.x transitives. Keep the
        // Spring Boot 3 integration and its Spring 6/fallback modules on one line.
        mavenBom("io.github.resilience4j:resilience4j-bom:${libs.versions.resilience4j.get()}")
    }
}

dependencies {
    implementation(libs.spring.boot.starter.webmvc)
    implementation(libs.springdoc.openapi.starter.webmvc.ui)
    implementation(libs.spring.boot.starter.actuator)
    implementation(libs.spring.boot.jackson2)
    implementation(libs.spring.boot.starter.restclient)
    // Prometheus metrics export: /actuator/prometheus (scraped by docker/prometheus).
    runtimeOnly(libs.micrometer.registry.prometheus)
    // Distributed tracing: export OTLP spans to Tempo (Micrometer Observation -> OpenTelemetry).
    implementation(libs.micrometer.tracing.bridge.otel)
    implementation(libs.spring.boot.micrometer.tracing.opentelemetry)
    implementation(libs.spring.boot.opentelemetry)
    runtimeOnly(libs.opentelemetry.exporter.otlp)
    implementation(libs.spring.boot.starter.validation)
    implementation(libs.spring.boot.starter.data.jpa)

    // Redis: best-effort cache for forward-geocoding lookups (positive 24h / negative 5m).
    // The same Redis the gateway uses; parking-service is already wired to it in compose.
    implementation(libs.spring.boot.starter.data.redis)
    // Resilience for the outbound Nominatim geocoding call: circuit breaker, bulkhead and an
    // outbound rate limiter (respects the provider usage policy). AOP backs the annotations.
    implementation(libs.spring.boot.starter.aspectj)
    implementation(libs.resilience4j.spring.boot4)

    implementation(libs.spring.boot.starter.flyway)
    implementation(libs.flyway.database.postgresql)
    implementation(libs.commons.csv)
    // DATA-WP-19: PreparedGeometry.covers for district assignment (replaces defective even-odd PIP).
    implementation(libs.jts.core)

    // Asynchronous event transport (Kafka). Topic provisioning + config now;
    // outbox relay and consumers are added later.
    implementation(libs.spring.boot.starter.kafka)

    runtimeOnly(libs.postgresql)

    testImplementation(libs.spring.boot.starter.test)
    testImplementation(testFixtures(project(":platform:parkio-platform")))
    testImplementation(libs.spring.boot.starter.webmvc.test)
    // Kafka integration tests (Testcontainers) — only run via the `integrationTest` task.
    testImplementation(libs.testcontainers.kafka)
    testImplementation(libs.testcontainers.junit)
    testImplementation(libs.testcontainers.postgresql)
    testRuntimeOnly(libs.h2)
    testRuntimeOnly(libs.junit.platform.launcher)
}

// #681: OpenApiDocumentExportTest writes the OpenAPI document this service serves. Backend CI
// compares it with frontend/contracts/sprint-2.3/parking-openapi-manifest.json. As a declared
// output, the build cache stores and restores it with the test results.
tasks.named<Test>("test") {
    outputs.file(layout.buildDirectory.file("openapi/parking-service.json"))
        .withPropertyName("openApiDocument")
}

// PP-01B-SPIKE-02 Mode A: forward optional PostGIS image override into the test JVM.
// Usage: ./gradlew :services:parking-service:integrationTest -Dparkio.postgis.image=<pinned-image>
tasks.named<Test>("integrationTest") {
    val image = providers.systemProperty("parkio.postgis.image")
        .orElse(providers.gradleProperty("parkio.postgis.image"))
    if (image.isPresent) {
        systemProperty("parkio.postgis.image", image.get())
    }
    // Capture at configuration time so the Test task action stays configuration-cache safe.
    val evidenceDir = providers.environmentVariable("PARKIO_SPIKE02_EVIDENCE_DIR")
    if (evidenceDir.isPresent) {
        environment("PARKIO_SPIKE02_EVIDENCE_DIR", evidenceDir.get())
    }
    // Opt-in combined İzmir candidate coverage (IZUM+İZELMAN+OSM).
    listOf(
        "parkio.combined.izmir.candidate",
        "parkio.osm.real.izmir.geojson",
        "parkio.izelman.official.dir",
        "parkio.combined.report.dir",
    ).forEach { key ->
        val value = providers.systemProperty(key)
        if (value.isPresent) {
            systemProperty(key, value.get())
        }
    }
    // Also forward env-based OSM/İZELMAN paths used by opt-in ITs.
    listOf(
        "PARKIO_OSM_REAL_IZMIR_VALIDATION",
        "PARKIO_OSM_REAL_IZMIR_GEOJSON",
        "PARKIO_OSM_REAL_IZMIR_REPORT_DIR",
        "PARKIO_IZELMAN_OFFICIAL_DIR",
        "PARKIO_COMBINED_IZMIR_CANDIDATE",
        "PARKIO_COMBINED_REPORT_DIR",
    ).forEach { key ->
        val value = providers.environmentVariable(key)
        if (value.isPresent) {
            environment(key, value.get())
        }
    }
}
