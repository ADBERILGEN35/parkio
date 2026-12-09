package com.parkio.auth.infrastructure.security;

import static org.assertj.core.api.Assertions.assertThat;

import java.nio.charset.StandardCharsets;
import org.junit.jupiter.api.Test;

class HmacRefreshTokenSuccessorsTest {

    private static final byte[] KEY = "testtest-testtest-1".getBytes(StandardCharsets.US_ASCII);
    private static final byte[] OTHER_KEY = "testtest-testtest-2".getBytes(StandardCharsets.US_ASCII);

    @Test
    void theSameTokenAlwaysHasTheSameSuccessor() {
        assertThat(new HmacRefreshTokenSuccessors(KEY).successorOf("parent-token"))
                .isEqualTo(new HmacRefreshTokenSuccessors(KEY).successorOf("parent-token"));
    }

    @Test
    void theSuccessorDependsOnTheTokenAndOnTheKey() {
        HmacRefreshTokenSuccessors successors = new HmacRefreshTokenSuccessors(KEY);
        String successor = successors.successorOf("parent-token");

        assertThat(successor).isNotEqualTo(successors.successorOf("parent-token-2"));
        assertThat(successor).isNotEqualTo(new HmacRefreshTokenSuccessors(OTHER_KEY).successorOf("parent-token"));
        assertThat(successor).isNotEqualTo("parent-token");
        // 32 bytes, URL-safe Base64 without padding, like a random token.
        assertThat(successor).hasSize(43).matches("[A-Za-z0-9_-]+");
    }
}
