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
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;

/**
 * #666, producer side of the {@code NotificationsSwitchChanged} contract. The switch both apps write
 * with {@code PATCH /api/v1/users/me/preferences} is queued in user-service's outbox, in the same
 * transaction, as the event notification-service gates every push on. Full stack: real filters,
 * controller, service, outbox adapter and H2.
 *
 * <p>The payload must have the shape of the shared fixture
 * {@code docs/architecture/event-fixtures/NotificationsSwitchChanged.json}, which notification-service's
 * consumer test reads too, so a rename on either side fails a build.
 */
@SpringBootTest
@AutoConfigureMockMvc
class NotificationsSwitchEventContractTest {

    static final String FIXTURE = "docs/architecture/event-fixtures/NotificationsSwitchChanged.json";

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
    void eachSwitchChangeTheAppsWriteIsQueuedAsTheSharedEvent() throws Exception {
        UUID user = UUID.randomUUID();
        userService.createProfile(new CreateProfileCommand(user, "switch-" + user + "@parkio.test", "Switch", null, null));
        JsonNode fixture = objectMapper.readTree(sharedFixture().toFile());

        writeSwitch(user, false);
        writeSwitch(user, false); // no change, no event
        writeSwitch(user, true);

        List<OutboxEventEntity> events = outbox.findAll().stream()
                .filter(row -> "NotificationsSwitchChanged".equals(row.getEventType()))
                .filter(row -> user.equals(row.getAggregateId()))
                .toList();
        assertThat(events).hasSize(2);
        Set<Boolean> values = new HashSet<>();
        for (OutboxEventEntity row : events) {
            // The relay keys the record by the aggregate id: one user's changes stay in order.
            assertThat(row.getAggregateType()).isEqualTo("UserPreference");
            JsonNode payload = objectMapper.readTree(row.getPayload());
            assertSameShape(payload, fixture);
            assertThat(payload.get("eventId").asText()).isEqualTo(row.getEventId().toString());
            assertThat(payload.get("authUserId").asText()).isEqualTo(user.toString());
            assertThat(Instant.parse(payload.get("occurredAt").asText())).isEqualTo(row.getOccurredAt());
            values.add(payload.get("notificationsEnabled").asBoolean());
        }
        assertThat(values).containsExactlyInAnyOrder(false, true);
    }

    private void writeSwitch(UUID user, boolean enabled) throws Exception {
        mockMvc.perform(patch("/api/v1/users/me/preferences")
                        .header("X-Gateway-Auth", gatewaySecret)
                        .header("X-User-Id", user.toString())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"notificationsEnabled\":" + enabled + "}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.notificationsEnabled").value(enabled));
    }

    /** Same field names, and each field of the same JSON type, as the fixture. */
    static void assertSameShape(JsonNode actual, JsonNode fixture) {
        Set<String> actualFields = new HashSet<>();
        actual.fieldNames().forEachRemaining(actualFields::add);
        Set<String> fixtureFields = new HashSet<>();
        fixture.fieldNames().forEachRemaining(fixtureFields::add);
        assertThat(actualFields).isEqualTo(fixtureFields);
        for (String field : fixtureFields) {
            assertThat(actual.get(field).getNodeType()).as(field).isEqualTo(fixture.get(field).getNodeType());
        }
    }

    /** The fixture lives at the repository root; tests run from the service directory. */
    static Path sharedFixture() throws IOException {
        for (Path dir = Path.of("").toAbsolutePath(); dir != null; dir = dir.getParent()) {
            Path candidate = dir.resolve(FIXTURE);
            if (Files.isRegularFile(candidate)) {
                return candidate;
            }
        }
        throw new IOException("Shared event fixture not found: " + FIXTURE);
    }
}
