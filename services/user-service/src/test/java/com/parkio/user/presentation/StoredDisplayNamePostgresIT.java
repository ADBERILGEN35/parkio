package com.parkio.user.presentation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.parkio.user.infrastructure.messaging.ModerationActionsKafkaConsumer;
import java.util.UUID;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.kafka.support.Acknowledgment;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

/**
 * A display name stored before the control-character rule (C22) existed, holding a tab, a newline, DEL or a C1
 * character, still loads: the user reads and edits their profile, the gateway's status read answers, and an event
 * that loads the profile is processed. The rule applies only where a name enters a profile.
 */
@Tag("integration")
@SpringBootTest
@AutoConfigureMockMvc
@Testcontainers(disabledWithoutDocker = true)
class StoredDisplayNamePostgresIT {

    @Container
    static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>("postgres:16-alpine");

    @DynamicPropertySource
    static void properties(DynamicPropertyRegistry r) {
        r.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        r.add("spring.datasource.username", POSTGRES::getUsername);
        r.add("spring.datasource.password", POSTGRES::getPassword);
        r.add("spring.datasource.driver-class-name", POSTGRES::getDriverClassName);
        r.add("spring.jpa.hibernate.ddl-auto", () -> "validate");
        r.add("spring.flyway.enabled", () -> "true");
    }

    private static final UUID AUTH_USER = UUID.fromString("00000000-0000-4000-8000-00000000d0a1");
    private static final UUID PROFILE = UUID.fromString("00000000-0000-4000-8000-00000000d0b1");

    @Autowired
    MockMvc mvc;

    @Autowired
    JdbcTemplate jdbc;

    @Autowired
    ModerationActionsKafkaConsumer moderationActions;

    @Value("${parkio.gateway.internal-secret}")
    String gatewaySecret;

    private final ObjectMapper json = new ObjectMapper();

    @BeforeEach
    void clean() {
        jdbc.execute("TRUNCATE user_profiles CASCADE");
    }

    @ParameterizedTest
    @ValueSource(strings = {"Ali\tVeli", "Ali\nVeli", "Ali\u007fVeli", "Ali\u0085Veli"})
    void aStoredNameWithAControlCharacterStillLoadsAndKeepsItsUserIn(String storedName) throws Exception {
        jdbc.update("INSERT INTO user_profiles (id, auth_user_id, display_name, status) VALUES (?, ?, ?, 'ACTIVE')",
                PROFILE, AUTH_USER, storedName);

        mvc.perform(get("/api/v1/users/me")
                        .header("X-Gateway-Auth", gatewaySecret)
                        .header("X-User-Id", AUTH_USER.toString()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.displayName").value(storedName));

        // Another field changes; the stored name stays as it is.
        mvc.perform(patch("/api/v1/users/me")
                        .header("X-Gateway-Auth", gatewaySecret)
                        .header("X-User-Id", AUTH_USER.toString())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"city\":\"Izmir\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.city").value("Izmir"))
                .andExpect(jsonPath("$.displayName").value(storedName));

        mvc.perform(get("/internal/users/{id}/status", AUTH_USER)
                        .header("X-Gateway-Auth", gatewaySecret))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("ACTIVE"));

        Acknowledgment ack = mock(Acknowledgment.class);
        moderationActions.onMessage(suspended(AUTH_USER), null, ack);
        verify(ack).acknowledge();
        assertThat(jdbc.queryForObject("SELECT status FROM user_profiles WHERE id = ?", String.class, PROFILE))
                .isEqualTo("SUSPENDED");
        assertThat(jdbc.queryForObject("SELECT display_name FROM user_profiles WHERE id = ?", String.class, PROFILE))
                .isEqualTo(storedName);
    }

    private ConsumerRecord<String, String> suspended(UUID userId) throws Exception {
        ObjectNode payload = json.createObjectNode();
        payload.put("eventId", UUID.randomUUID().toString());
        payload.put("caseId", UUID.randomUUID().toString());
        payload.put("userId", userId.toString());
        payload.put("moderatorId", UUID.randomUUID().toString());
        payload.put("occurredAt", "2026-12-10T12:00:00Z");
        ObjectNode envelope = json.createObjectNode();
        envelope.put("eventId", UUID.randomUUID().toString());
        envelope.put("eventType", "UserSuspended");
        envelope.put("aggregateType", "User");
        envelope.put("aggregateId", userId.toString());
        envelope.put("occurredAt", "2026-12-10T12:00:00Z");
        envelope.put("version", 1);
        envelope.set("payload", payload);
        return new ConsumerRecord<>(ModerationActionsKafkaConsumer.MODERATION_ACTION_TOPIC, 0, 0L,
                userId.toString(), json.writeValueAsString(envelope));
    }
}
