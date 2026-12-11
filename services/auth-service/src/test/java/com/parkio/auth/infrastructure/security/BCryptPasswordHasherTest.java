package com.parkio.auth.infrastructure.security;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.auth.domain.AuthUser;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.security.crypto.password.PasswordEncoder;

class BCryptPasswordHasherTest {

    private static final String PASSWORD = "Testtest-testtest-1A";

    /** Records the hashes it compares with, and compares as BCrypt does. */
    private static final class RecordingEncoder implements PasswordEncoder {
        private final BCryptPasswordEncoder bcrypt = new BCryptPasswordEncoder(4);
        private final List<String> comparedWith = new ArrayList<>();

        @Override
        public String encode(CharSequence rawPassword) {
            return bcrypt.encode(rawPassword);
        }

        @Override
        public boolean matches(CharSequence rawPassword, String encodedPassword) {
            comparedWith.add(encodedPassword);
            return bcrypt.matches(rawPassword, encodedPassword);
        }
    }

    /**
     * #994 review N3: the sentinel and any other stored value that is not a BCrypt hash are refused after one
     * comparison with the dummy BCrypt hash, at the pace of a wrong password (BCrypt itself would answer false at
     * once, with a warning, and so faster).
     */
    @Test
    void aHashThatIsNotBCryptIsRefusedAfterOneDummyComparison() {
        for (String stored : new String[] {AuthUser.UNUSABLE_PASSWORD_HASH, "plain-text", "", null, "$1$abc"}) {
            RecordingEncoder encoder = new RecordingEncoder();
            BCryptPasswordHasher hasher = new BCryptPasswordHasher(encoder);

            assertThat(hasher.matches(PASSWORD, stored)).as("stored %s", stored).isFalse();

            assertThat(encoder.comparedWith).as("stored %s", stored).hasSize(1);
            assertThat(encoder.comparedWith.get(0)).as("stored %s", stored).startsWith("$2").isNotEqualTo(stored);
        }
    }

    @Test
    void aBCryptHashIsComparedOnceWithItself() {
        RecordingEncoder encoder = new RecordingEncoder();
        BCryptPasswordHasher hasher = new BCryptPasswordHasher(encoder);
        String stored = encoder.encode(PASSWORD);

        assertThat(hasher.matches(PASSWORD, stored)).isTrue();
        assertThat(hasher.matches("Testtest-testtest-2B", stored)).isFalse();

        assertThat(encoder.comparedWith).containsExactly(stored, stored);
    }
}
