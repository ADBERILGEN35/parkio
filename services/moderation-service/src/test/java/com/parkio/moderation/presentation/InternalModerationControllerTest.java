package com.parkio.moderation.presentation;

import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.moderation.application.port.SpotHolds;
import com.parkio.moderation.infrastructure.web.GatewayAuthFilter;
import java.time.Clock;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Stream;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

/** {@code POST /internal/moderation/spot-holds} as parking-service calls it. */
class InternalModerationControllerTest {

    private static final String SECRET = "test-internal-secret";

    private final ObjectMapper objectMapper = new ObjectMapper();
    private final SpotHolds holds = mock(SpotHolds.class);
    private MockMvc mockMvc;

    @BeforeEach
    void setUp() {
        mockMvc = MockMvcBuilders.standaloneSetup(new InternalModerationController(holds))
                .setControllerAdvice(new GlobalExceptionHandler(Clock.systemUTC()))
                .addFilters(new GatewayAuthFilter(SECRET, objectMapper))
                .build();
    }

    @Test
    void namesTheHeldSpots() throws Exception {
        UUID held = UUID.randomUUID();
        UUID free = UUID.randomUUID();
        UUID photo = UUID.randomUUID();
        when(holds.heldSpots(List.of(new SpotHolds.AskedSpot(held, photo), new SpotHolds.AskedSpot(free, null))))
                .thenReturn(Set.of(held));

        ask(Map.of("spots", List.of(Map.of("spotId", held, "mediaId", photo), Map.of("spotId", free))), true)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.held.length()").value(1))
                .andExpect(jsonPath("$.held[0]").value(held.toString()));
    }

    @Test
    void needsTheInternalSecret() throws Exception {
        ask(Map.of("spots", List.of(Map.of("spotId", UUID.randomUUID()))), false)
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("GATEWAY_AUTH_REQUIRED"));
    }

    /** "Nothing held" must never be the answer to a question that was not understood. */
    @Test
    void refusesAQuestionItCannotAnswer() throws Exception {
        ask(Map.of(), true).andExpect(status().isBadRequest());
        ask(Map.of("spots", Collections.singletonList(null)), true).andExpect(status().isBadRequest());
        ask(Map.of("spots", List.of(Map.of("mediaId", UUID.randomUUID()))), true).andExpect(status().isBadRequest());
        ask(Map.of("spots", Stream.generate(() -> Map.of("spotId", UUID.randomUUID())).limit(201).toList()), true)
                .andExpect(status().isBadRequest());
    }

    private ResultActions ask(Map<String, ?> body, boolean withSecret) throws Exception {
        MockHttpServletRequestBuilder request = post("/internal/moderation/spot-holds")
                .contentType(MediaType.APPLICATION_JSON).content(objectMapper.writeValueAsString(body));
        return mockMvc.perform(withSecret ? request.header("X-Gateway-Auth", SECRET) : request);
    }
}
