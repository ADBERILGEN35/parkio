package com.parkio.auth.infrastructure.security;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

/**
 * The limits ship with the same numbers in {@code application.yml} and in the Compose file, whose {@code :-default}
 * wins in production.
 */
class MailLimitDefaultsTest {

    private static final Path APPLICATION_YAML = Path.of("src/main/resources/application.yml");
    private static final Path APPS_COMPOSE = Path.of("../../docker/docker-compose.apps.yml");

    @ParameterizedTest
    @CsvSource({
            "PARKIO_AUTH_MAIL_DAILY_LIMIT_PER_ADDRESS, 5",
            "PARKIO_AUTH_MAIL_HOURLY_LIMIT, 60",
            "PARKIO_AUTH_REGISTRATION_CLIENT_HOURLY_LIMIT, 20"
    })
    void applicationYamlAndComposeShipTheSameLimit(String variable, int limit) throws IOException {
        assertThat(Files.readString(APPLICATION_YAML)).contains("${" + variable + ":" + limit + "}");
        assertThat(Files.readString(APPS_COMPOSE)).contains(variable + ": ${" + variable + ":-" + limit + "}");
    }
}
