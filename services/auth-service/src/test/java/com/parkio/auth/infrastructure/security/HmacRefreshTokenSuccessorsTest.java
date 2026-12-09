package com.parkio.auth.infrastructure.security;

import static org.assertj.core.api.Assertions.assertThat;

import java.nio.charset.StandardCharsets;
import org.junit.jupiter.api.Test;

class HmacRefreshTokenSuccessorsTest {

    private static final byte[] KEY = "testtest-testtest-1".getBytes(StandardCharsets.US_ASCII);
    private static final byte[] OTHER_KEY = "testtest-testtest-2".getBytes(StandardCharsets.US_ASCII);

    /** RFC 5869 appendix A.3 (SHA-256, empty salt and info), the first 32 bytes of its output. */
    private static final String RFC5869_CASE3_PREFIX =
            "8da4e775a563c18f715f802a063c5a31b8a11f5c5ee1879ec3454e5f3c738d2d";

    @Test
    void theDerivationIsHkdfSha256() {
        byte[] input = new byte[22];
        java.util.Arrays.fill(input, (byte) 0x0b);

        assertThat(java.util.HexFormat.of().formatHex(HmacRefreshTokenSuccessors.hkdf(input, new byte[0])))
                .isEqualTo(RFC5869_CASE3_PREFIX);
    }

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
