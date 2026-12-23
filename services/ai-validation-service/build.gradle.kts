plugins {
    id("parkio.spring-service")
}

description = "AI-assisted validation of submissions"

dependencyManagement {
    imports {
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

    implementation(libs.spring.boot.starter.flyway)
    implementation(libs.flyway.database.postgresql)

    // Asynchronous event transport (Kafka). Topic provisioning + config now;
    // outbox relay and consumers are added later.
    implementation(libs.spring.boot.starter.kafka)

    // Circuit breaker for outbound vision provider calls (mirrors parking geocoding).
    implementation(libs.spring.boot.starter.aspectj)
    implementation(libs.resilience4j.spring.boot4)

    // Claude vision provider (parkio.ai.vision.provider=claude): official Anthropic Java SDK.
    implementation(libs.anthropic.java) {
        // victools jsonschema-module-swagger-2 pulls swagger-annotations, whose classes
        // springdoc's swagger-annotations-jakarta already provides; keep one copy.
        exclude(group = "io.swagger.core.v3", module = "swagger-annotations")
    }

    runtimeOnly(libs.postgresql)

    testImplementation(libs.spring.boot.starter.test)
    testImplementation(testFixtures(project(":platform:parkio-platform")))
    testImplementation(libs.spring.boot.starter.webmvc.test)
    testImplementation(libs.testcontainers.kafka)
    testImplementation(libs.testcontainers.junit)
    testImplementation(libs.testcontainers.postgresql)
    testRuntimeOnly(libs.h2)
    testRuntimeOnly(libs.junit.platform.launcher)
}
