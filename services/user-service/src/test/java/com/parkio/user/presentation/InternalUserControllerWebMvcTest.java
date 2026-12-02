package com.parkio.user.presentation;

import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.jayway.jsonpath.JsonPath;
import com.parkio.user.application.UserApplicationService;
import com.parkio.user.application.result.SmartReturnCheckCandidate;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Properties;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.beans.factory.config.YamlPropertiesFactoryBean;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.context.annotation.Bean;
import org.springframework.core.io.FileSystemResource;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

/**
 * #796: the claim's instant round-trips through user-service's own HTTP setup: Spring Boot's message
 * converters and MVC conversion, with the JSON settings of the production {@code application.yml}, and the
 * gateway-auth filter in front. {@link InternalUserControllerTest} covers the same endpoints standalone.
 */
@WebMvcTest(controllers = InternalUserController.class, properties = "parkio.smart-return.enabled=true")
class InternalUserControllerWebMvcTest {

    private static final Path PRODUCTION_CONFIG = Path.of("src/main/resources/application.yml");

    /**
     * On the test classpath the test {@code application.yml} hides the production one, so the slice takes the
     * production file's JSON and HTTP conversion settings from it directly.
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
                .filter(name -> name.startsWith("spring.jackson") || name.startsWith("spring.http.converters.")
                        || name.startsWith("spring.mvc."))
                .sorted()
                .toList();
        if (jsonSettings.stream().noneMatch(name -> name.startsWith("spring.jackson"))) {
            throw new IllegalStateException("No Jackson settings found in " + PRODUCTION_CONFIG);
        }
        jsonSettings.forEach(name -> registry.add(name, () -> production.getProperty(name)));
    }

    @TestConfiguration
    static class ExceptionHandlerClock {
        @Bean
        Clock clock() {
            return Clock.fixed(Instant.parse("2026-12-03T15:16:00Z"), ZoneOffset.UTC);
        }
    }

    @Autowired
    MockMvc mvc;

    @MockitoBean
    UserApplicationService userService;

    @Value("${parkio.gateway.internal-secret}")
    String gatewaySecret;

    @Test
    void theClaimIsWrittenToTheMicrosecondAndBoundBackToTheSameInstant() throws Exception {
        UUID authUserId = UUID.fromString("00000000-0000-4000-8000-0000000796a1");
        Instant claimedAt = Instant.parse("2026-12-03T15:15:00.987654Z");
        when(userService.claimDueSmartReturnChecks(Instant.parse("2026-12-03T15:15:00.987654789Z"), 100))
                .thenReturn(List.of(new SmartReturnCheckCandidate(authUserId, 38.4237, 27.1428, "Konak", 1000,
                        Instant.parse("2026-12-03T15:30:00Z"), false, claimedAt)));

        // The claim's `now` has nanoseconds, as the scheduler's clock gives them.
        String candidates = mvc.perform(post("/internal/users/smart-return/due-return-checks")
                        .header("X-Gateway-Auth", gatewaySecret)
                        .param("now", "2026-12-03T15:15:00.987654789Z"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].userId").value(authUserId.toString()))
                .andExpect(jsonPath("$[0].claimedAt").value("2026-12-03T15:15:00.987654Z"))
                .andReturn().getResponse().getContentAsString();

        // The completion sends back the string the candidate carried.
        String written = JsonPath.read(candidates, "$[0].claimedAt");
        mvc.perform(post("/internal/users/smart-return/{id}/return-check-completed", authUserId)
                        .header("X-Gateway-Auth", gatewaySecret)
                        .param("claimedAt", written)
                        .param("notificationSent", "true")
                        .param("completedAt", "2026-12-03T15:16:30Z"))
                .andExpect(status().isOk());

        verify(userService).completeSmartReturnCheck(authUserId, claimedAt, true,
                Instant.parse("2026-12-03T15:16:30Z"));
    }

    @Test
    void theSliceKeepsTheGatewayAuthFilterInFront() throws Exception {
        // The slice is not opened up for the test: a call without the gateway secret is refused.
        mvc.perform(post("/internal/users/smart-return/due-return-checks").param("now", "2026-12-03T15:15:00Z"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("GATEWAY_AUTH_REQUIRED"));
    }
}
