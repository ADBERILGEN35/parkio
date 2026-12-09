package com.parkio.gamification.application;

import static org.assertj.core.api.Assertions.assertThat;

import java.nio.charset.StandardCharsets;
import java.util.UUID;
import org.junit.jupiter.api.Test;

class LeaderboardPseudonymsTest {

    private static final byte[] SECRET = "test-secret-value".getBytes(StandardCharsets.UTF_8);

    @Test
    void pseudonymIsStableForTheSameKeyAndDiffersFromTheRealId() {
        UUID user = UUID.randomUUID();
        LeaderboardPseudonyms pseudonyms = new LeaderboardPseudonyms(SECRET);

        UUID pseudonym = pseudonyms.pseudonymFor(user);

        assertThat(pseudonym).isNotEqualTo(user);
        assertThat(new LeaderboardPseudonyms(SECRET).pseudonymFor(user)).isEqualTo(pseudonym);
        assertThat(pseudonyms.pseudonymFor(UUID.randomUUID())).isNotEqualTo(pseudonym);
    }

    @Test
    void pseudonymDependsOnTheKey() {
        UUID user = UUID.randomUUID();

        assertThat(new LeaderboardPseudonyms("other-test-secret".getBytes(StandardCharsets.UTF_8))
                .pseudonymFor(user))
                .isNotEqualTo(new LeaderboardPseudonyms(SECRET).pseudonymFor(user));
        assertThat(LeaderboardPseudonyms.withRandomKey().pseudonymFor(user))
                .isNotEqualTo(new LeaderboardPseudonyms(SECRET).pseudonymFor(user));
    }

    @Test
    void pseudonymIsAWellFormedUuidThatClientsAccept() {
        UUID pseudonym = new LeaderboardPseudonyms(SECRET).pseudonymFor(UUID.randomUUID());

        assertThat(pseudonym.version()).isEqualTo(8);
        assertThat(pseudonym.variant()).isEqualTo(2);
        assertThat(pseudonym.toString())
                .matches("^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$");
    }

    @Test
    void handleIsTakenFromThePseudonym() {
        UUID user = UUID.randomUUID();
        LeaderboardPseudonyms pseudonyms = new LeaderboardPseudonyms(SECRET);

        assertThat(pseudonyms.handleFor(user))
                .hasSize(6)
                .isEqualTo(pseudonyms.pseudonymFor(user).toString().substring(0, 6).toUpperCase());
    }
}
