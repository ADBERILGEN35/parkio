package com.parkio.gamification.presentation.dto;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.gamification.application.LeaderboardPseudonyms;
import com.parkio.gamification.domain.UserLevelProgress;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.Test;

class LeaderboardEntryResponseTest {

    private static final Instant NOW = Instant.parse("2026-12-09T10:00:00Z");
    private final LeaderboardPseudonyms pseudonyms =
            new LeaderboardPseudonyms("test-secret-value".getBytes(StandardCharsets.UTF_8));
    private final ObjectMapper objectMapper = new ObjectMapper();

    @Test
    void anotherUsersRowDoesNotCarryTheirRealId() throws Exception {
        UUID other = UUID.randomUUID();
        UUID viewer = UUID.randomUUID();

        JsonNode json = objectMapper.valueToTree(
                LeaderboardEntryResponse.from(1, progress(other, 120), viewer, pseudonyms));

        assertThat(json.get("userId").asText()).isNotEqualTo(other.toString())
                .isEqualTo(pseudonyms.pseudonymFor(other).toString());
        assertThat(json.get("isMe").asBoolean()).isFalse();
        assertThat(json.get("handle").asText()).isEqualTo(pseudonyms.handleFor(other));
        assertThat(json.get("rank").asInt()).isEqualTo(1);
        assertThat(json.get("totalPoints").asLong()).isEqualTo(120);
        assertThat(json.get("currentLevel").asInt()).isEqualTo(2);
    }

    @Test
    void theCallersOwnRowKeepsTheRealIdAndTheSameHandleOthersSee() throws Exception {
        UUID viewer = UUID.randomUUID();

        JsonNode json = objectMapper.valueToTree(
                LeaderboardEntryResponse.from(3, progress(viewer, 40), viewer, pseudonyms));

        assertThat(json.get("userId").asText()).isEqualTo(viewer.toString());
        assertThat(json.get("isMe").asBoolean()).isTrue();
        assertThat(json.get("handle").asText()).isEqualTo(pseudonyms.handleFor(viewer));
    }

    @Test
    void withoutAKnownCallerEveryRowIsPseudonymous() {
        UUID user = UUID.randomUUID();

        LeaderboardEntryResponse row = LeaderboardEntryResponse.from(1, progress(user, 5), null, pseudonyms);

        assertThat(row.userId()).isNotEqualTo(user);
        assertThat(row.isMe()).isFalse();
    }

    private static UserLevelProgress progress(UUID userId, long points) {
        return new UserLevelProgress(userId, points, points >= 100 ? 2 : 1, NOW, NOW, 0L);
    }
}
