package com.parkio.user.infrastructure.messaging;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.user.application.UserApplicationService;
import com.parkio.user.application.command.CreateProfileCommand;
import com.parkio.user.infrastructure.persistence.entity.OutboxEventEntity;
import com.parkio.user.infrastructure.persistence.jpa.OutboxEventJpaRepository;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;

/**
 * Producer side of {@code PreferredLocaleChanged}: the app language both apps write with
 * {@code PATCH /api/v1/users/me/preferences} is queued in the outbox, in the same transaction, so the
 * account language can follow it outside user-service. Full stack with H2. The payload must have the shape
 * of the shared fixture {@code docs/architecture/event-fixtures/PreferredLocaleChanged.json}.
 */
@SpringBootTest
@AutoConfigureMockMvc
class PreferredLocaleEventContractTest {

    static final String FIXTURE = "docs/architecture/event-fixtures/PreferredLocaleChanged.json";

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private UserApplicationService userService;

    @Autowired
    private OutboxEventJpaRepository outbox;

    @Autowired
    private ObjectMapper objectMapper;

    @Value("${parkio.gateway.internal-secret}")
    private String gatewaySecret;

    @Test
    void eachLanguageChangeTheAppsWriteIsQueuedAsTheSharedEvent() throws Exception {
        UUID user = UUID.randomUUID();
        userService.createProfile(new CreateProfileCommand(user, "locale-" + user + "@parkio.test", "Locale", null, null));
        JsonNode fixture = objectMapper.readTree(fixture().toFile());

        writePreferences(user, "{\"preferredLocale\":\"en\"}");
        writePreferences(user, "{\"preferredLocale\":\"en\"}"); // no change, no event
        writePreferences(user, "{\"preferredRadiusMeters\":2500}"); // another field, no event
        writePreferences(user, "{\"preferredLocale\":\"tr\"}");

        List<OutboxEventEntity> events = outbox.findAll().stream()
                .filter(row -> "PreferredLocaleChanged".equals(row.getEventType()))
                .filter(row -> user.equals(row.getAggregateId()))
                .toList();
        assertThat(events).hasSize(2);
        List<String> locales = new ArrayList<>();
        for (OutboxEventEntity row : events) {
            // Same aggregate as the notifications switch: keyed by the authUserId on parkio.user.profile.
            assertThat(row.getAggregateType()).isEqualTo("UserPreference");
            JsonNode payload = objectMapper.readTree(row.getPayload());
            NotificationsSwitchEventContractTest.assertSameShape(payload, fixture);
            assertThat(payload.get("eventId").asText()).isEqualTo(row.getEventId().toString());
            assertThat(payload.get("authUserId").asText()).isEqualTo(user.toString());
            assertThat(Instant.parse(payload.get("occurredAt").asText())).isEqualTo(row.getOccurredAt());
            locales.add(payload.get("preferredLocale").asText());
        }
        assertThat(locales).containsExactlyInAnyOrder("en", "tr");
    }

    private void writePreferences(UUID user, String body) throws Exception {
        mockMvc.perform(patch("/api/v1/users/me/preferences")
                        .header("X-Gateway-Auth", gatewaySecret)
                        .header("X-User-Id", user.toString())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.preferredLocale").exists());
    }

    /** The fixture lives at the repository root; tests run from the service directory. */
    static Path fixture() throws IOException {
        for (Path dir = Path.of("").toAbsolutePath(); dir != null; dir = dir.getParent()) {
            Path candidate = dir.resolve(FIXTURE);
            if (Files.isRegularFile(candidate)) {
                return candidate;
            }
        }
        throw new IOException("Shared event fixture not found: " + FIXTURE);
    }
}
