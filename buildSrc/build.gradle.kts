plugins {
    `kotlin-dsl`
}

repositories {
    gradlePluginPortal()
    mavenCentral()
}

dependencies {
    // Make the Spring plugins available to the precompiled convention plugin so it
    // can apply them by id. Versions are single-sourced from the version catalog.
    implementation("org.springframework.boot:spring-boot-gradle-plugin:${libs.versions.springBoot.get()}")
    implementation("io.spring.gradle:dependency-management-plugin:${libs.versions.springDependencyManagement.get()}")
    // CycloneDX SBOM plugin, so the convention plugin can apply `org.cyclonedx.bom` by id
    // and every service emits a CycloneDX SBOM of its resolved runtime dependencies.
    implementation("org.cyclonedx:cyclonedx-gradle-plugin:${libs.versions.cyclonedx.get()}")

    constraints {
        // Build-time only, in no service image: the first versions with the fixes for what these plugins
        // bring (found by the weekly dependency vulnerability report, #1089). Drop a line once the plugins bring
        // the same version or a higher one.
        implementation("com.fasterxml.jackson.core:jackson-core:2.22.3") // CVE-2026-89407, CVE-2026-89425 (HIGH)
        implementation("com.fasterxml.jackson.core:jackson-databind:2.22.3") // CVE-2026-91776, CVE-2026-91777 (HIGH)
        implementation("com.google.guava:guava:33.7.2-jre") // CVE-2026-102554 (HIGH)
        implementation("org.apache.commons:commons-lang3:3.18.0") // CVE-2025-48924 (MEDIUM)
    }
}
