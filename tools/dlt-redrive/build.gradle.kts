import java.util.concurrent.TimeUnit

plugins {
    java
    application
}

group = "com.parkio"
version = "0.0.1-SNAPSHOT"

java {
    toolchain {
        languageVersion = JavaLanguageVersion.of(21)
    }
}

repositories {
    mavenCentral()
}

dependencies {
    implementation(libs.kafka.clients)
    // Reads the value of a dead letter; the same patched Jackson 2 release as the services.
    implementation(platform("com.fasterxml.jackson:jackson-bom:${project.property("jacksonBomVersion")}"))
    implementation("com.fasterxml.jackson.core:jackson-databind")
    constraints {
        // The same two floors as platform/parkio-platform, which this tool does not use. kafka-clients 4.2.2
        // pins lz4-java 1.11.2 (CVE-2026-106451 HIGH, fixed in 1.11.4) and snappy-java 1.1.10.7
        // (CVE-2026-108106 and CVE-2026-93451, both HIGH, fixed in 1.1.10.9).
        implementation("at.yawk.lz4:lz4-java:1.16.0")
        implementation("org.xerial.snappy:snappy-java:1.1.10.12")
    }
    testImplementation(platform("org.springframework.boot:spring-boot-dependencies:${libs.versions.springBoot.get()}"))
    testImplementation(libs.spring.boot.starter.test)
    // Disposable-Kafka replay tests (`integrationTest` only).
    testImplementation(libs.testcontainers.kafka)
    testImplementation(libs.testcontainers.junit)
    testRuntimeOnly(libs.junit.platform.launcher)
}

application {
    mainClass = "com.parkio.tools.dltredrive.KafkaDltRedriveTool"
}

// Same split as the services (buildSrc parkio.spring-service): `test` never needs Docker,
// `integrationTest` runs the @Tag("integration") Testcontainers suites.
tasks.named<Test>("test") {
    useJUnitPlatform {
        excludeTags("integration")
    }
}

tasks.register<Test>("integrationTest") {
    description = "Runs @Tag(\"integration\") Testcontainers integration tests (requires Docker)."
    group = "verification"
    useJUnitPlatform {
        includeTags("integration")
    }
    testClassesDirs = sourceSets["test"].output.classesDirs
    classpath = sourceSets["test"].runtimeClasspath
    shouldRunAfter(tasks.named("test"))
    val requireDocker = providers.gradleProperty("parkio.integrationTest.requireDocker")
        .map(String::toBoolean).orElse(false)
    inputs.property("requireDocker", requireDocker)
    // With requireDocker the run itself is the evidence: a build-cache restore or an up-to-date skip
    // would bypass the Docker check below and report tests that never ran (#205 review B1).
    outputs.doNotCacheIf("parkio.integrationTest.requireDocker=true: the tests must execute") {
        requireDocker.get()
    }
    outputs.upToDateWhen { !requireDocker.get() }
    // A suite that finds no Docker after the probe below fails instead of being skipped (see buildSrc's
    // parkio.spring-service).
    if (requireDocker.get()) {
        systemProperty("junit.jupiter.conditions.deactivate", "org.testcontainers.*")
    }
    doFirst {
        if (requireDocker.get()) {
            val available = try {
                val process = ProcessBuilder("docker", "info")
                    .redirectOutput(ProcessBuilder.Redirect.DISCARD)
                    .redirectError(ProcessBuilder.Redirect.DISCARD)
                    .start()
                if (process.waitFor(60, TimeUnit.SECONDS)) {
                    process.exitValue() == 0
                } else {
                    process.destroyForcibly()
                    false
                }
            } catch (ex: Exception) {
                false
            }
            if (!available) {
                throw GradleException(
                    "parkio.integrationTest.requireDocker=true but no Docker daemon is reachable.",
                )
            }
        }
    }
}
