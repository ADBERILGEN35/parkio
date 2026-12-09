package com.parkio.gamification.presentation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.parkio.gamification.application.GamificationApplicationService;
import com.parkio.gamification.application.LeaderboardPseudonyms;
import com.parkio.gamification.domain.UserLevelProgress;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.mock.http.MockHttpInputMessage;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

/** Request errors get a 4xx in the service's error format, and the leaderboard hides other ids. */
class GamificationControllerErrorTest {

    private static final Instant NOW = Instant.parse("2026-12-09T10:00:00Z");
    private static final Clock CLOCK = Clock.fixed(NOW, ZoneOffset.UTC);

    private GamificationApplicationService service;
    private LeaderboardPseudonyms pseudonyms;
    private MockMvc mockMvc;

    @BeforeEach
    void setUp() {
        service = mock(GamificationApplicationService.class);
        pseudonyms = new LeaderboardPseudonyms("test-secret-value".getBytes(StandardCharsets.UTF_8));
        mockMvc = MockMvcBuilders.standaloneSetup(new GamificationController(service, pseudonyms))
                .setControllerAdvice(new GlobalExceptionHandler(CLOCK))
                .build();
    }

    @Test
    void leaderboardShowsTheCallersOwnIdOnlyOnTheirRow() throws Exception {
        UUID me = UUID.randomUUID();
        UUID other = UUID.randomUUID();
        when(service.getLeaderboard(null)).thenReturn(List.of(
                new UserLevelProgress(other, 120, 2, NOW, NOW, 0L),
                new UserLevelProgress(me, 40, 1, NOW, NOW, 0L)));

        mockMvc.perform(get("/api/v1/gamification/leaderboard").header("X-User-Id", me.toString()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].userId").value(pseudonyms.pseudonymFor(other).toString()))
                .andExpect(jsonPath("$[0].isMe").value(false))
                .andExpect(jsonPath("$[0].handle").value(pseudonyms.handleFor(other)))
                .andExpect(jsonPath("$[1].userId").value(me.toString()))
                .andExpect(jsonPath("$[1].isMe").value(true))
                .andExpect(jsonPath("$[1].rank").value(2));
    }

    @Test
    void aMalformedQueryValueIsABadRequest() throws Exception {
        mockMvc.perform(get("/api/v1/gamification/leaderboard?limit=many"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("MALFORMED_REQUEST"));
    }

    @Test
    void anUnknownPathIsNotFound() throws Exception {
        mockMvc.perform(get("/api/v1/gamification/does-not-exist"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("NOT_FOUND"));
    }

    @Test
    void aWrongMethodIsMethodNotAllowed() throws Exception {
        mockMvc.perform(post("/api/v1/gamification/leaderboard"))
                .andExpect(status().isMethodNotAllowed())
                .andExpect(jsonPath("$.code").value("METHOD_NOT_ALLOWED"));
    }

    @Test
    void anUnreadableBodyIsABadRequest() {
        HttpMessageNotReadableException unreadable = new HttpMessageNotReadableException(
                "JSON parse error", new MockHttpInputMessage(new byte[0]));
        assertThat(new org.springframework.web.method.annotation.ExceptionHandlerMethodResolver(
                GlobalExceptionHandler.class).resolveMethodByThrowable(unreadable).getName())
                .isEqualTo("handleBadParam");
        var response = new GlobalExceptionHandler(CLOCK).handleBadParam(unreadable);

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
        assertThat(response.getBody().code()).isEqualTo("MALFORMED_REQUEST");
    }
}
