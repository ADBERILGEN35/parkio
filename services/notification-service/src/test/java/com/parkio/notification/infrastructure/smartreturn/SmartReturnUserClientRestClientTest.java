package com.parkio.notification.infrastructure.smartreturn;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.method;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.requestTo;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withSuccess;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.List;
import java.util.Properties;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.config.YamlPropertiesFactoryBean;
import org.springframework.boot.restclient.test.autoconfigure.RestClientTest;
import org.springframework.core.io.FileSystemResource;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.client.MockRestServiceServer;

/**
 * #796: the claim's instant round-trips through notification-service's own HTTP client setup: Spring Boot's
 * {@code RestClient.Builder}, with the JSON settings of the production {@code application.yml}. The client
 * reads {@code claimedAt}, ignores a field it does not know, and sends {@code claimedAt} back exactly.
 * {@link SmartReturnUserClientTest} covers the same calls on a plain builder.
 */
@RestClientTest(value = SmartReturnUserClient.class,
        properties = "parkio.smart-return.user-service.base-url=http://user-service.test")
class SmartReturnUserClientRestClientTest {

    private static final Path PRODUCTION_CONFIG = Path.of("src/main/resources/application.yml");
    private static final UUID USER = UUID.fromString("00000000-0000-4000-8000-0000000796a1");

    /**
     * On the test classpath the test {@code application.yml} hides the production one, so the slice takes the
     * production file's JSON and HTTP converter settings from it directly.
     */
    @DynamicPropertySource
    static void productionJsonSettings(DynamicPropertyRegistry registry) {
        if (!Files.isRegularFile(PRODUCTION_CONFIG)) {
            throw new IllegalStateException("Production config not found: " + PRODUCTION_CONFIG.toAbsolutePath());
        }
        YamlPropertiesFactoryBean yaml = new YamlPropertiesFactoryBean();
        yaml.setResources(new FileSystemResource(PRODUCTION_CONFIG));
        Properties production = yaml.getObject();
        // YAML booleans stay Booleans, which Properties.stringPropertyNames() would leave out.
        List<String> jsonSettings = production.keySet().stream()
                .map(String::valueOf)
                .filter(name -> name.startsWith("spring.jackson") || name.startsWith("spring.http.converters."))
                .sorted()
                .toList();
        if (jsonSettings.stream().noneMatch(name -> name.startsWith("spring.jackson"))) {
            throw new IllegalStateException("No Jackson settings found in " + PRODUCTION_CONFIG);
        }
        jsonSettings.forEach(name -> registry.add(name, () -> production.getProperty(name)));
    }

    @Autowired
    SmartReturnUserClient client;

    @Autowired
    MockRestServiceServer server;

    @Test
    void readsTheClaimIgnoringAnUnknownFieldAndSendsItBackExactly() {
        // A newer user-service may add fields this client does not know; "addedLater" is one.
        server.expect(requestTo("http://user-service.test/internal/users/smart-return/due-return-checks"
                        + "?now=2026-12-03T15:15:00.987654789Z&limit=100"))
                .andExpect(method(HttpMethod.POST))
                .andRespond(withSuccess("""
                        [{"userId": "%s", "homeLatitude": 38.4237, "homeLongitude": 27.1428, "homeLabel": "Konak",
                          "radiusMeters": 1000, "expectedReturnAt": "2026-12-03T15:30:00Z", "claimRetried": false,
                          "claimedAt": "2026-12-03T15:15:00.987654Z", "addedLater": "ignored"}]
                        """.formatted(USER), MediaType.APPLICATION_JSON));
        server.expect(requestTo("http://user-service.test/internal/users/smart-return/" + USER
                        + "/return-check-completed?claimedAt=2026-12-03T15:15:00.987654Z"
                        + "&notificationSent=true&completedAt=2026-12-03T15:16:30Z"))
                .andExpect(method(HttpMethod.POST))
                .andRespond(withSuccess());

        List<SmartReturnUserClient.ReturnCheckCandidate> due =
                client.claimDueReturnChecks(Instant.parse("2026-12-03T15:15:00.987654789Z"), 100);
        assertThat(due).singleElement().satisfies(candidate -> {
            assertThat(candidate.userId()).isEqualTo(USER);
            assertThat(candidate.claimedAt()).isEqualTo(Instant.parse("2026-12-03T15:15:00.987654Z"));
        });
        client.completeReturnCheck(USER, due.get(0).claimedAt(), true, Instant.parse("2026-12-03T15:16:30Z"));

        server.verify();
    }
}
