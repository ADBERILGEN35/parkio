package com.parkio.auth.application;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import org.junit.jupiter.api.Test;

class LoginThrottlePolicyTest {

    @Test
    void pairTiersAreProgressive() {
        assertThat(LoginThrottlePolicy.pairDelay(1)).isEqualTo(Duration.ZERO);
        assertThat(LoginThrottlePolicy.pairDelay(4)).isEqualTo(Duration.ZERO);
        assertThat(LoginThrottlePolicy.pairDelay(5)).isEqualTo(Duration.ofSeconds(30));
        assertThat(LoginThrottlePolicy.pairDelay(9)).isEqualTo(Duration.ofSeconds(30));
        assertThat(LoginThrottlePolicy.pairDelay(10)).isEqualTo(Duration.ofMinutes(5));
        assertThat(LoginThrottlePolicy.pairDelay(20)).isEqualTo(Duration.ofHours(1));
        assertThat(LoginThrottlePolicy.pairDelay(500)).isEqualTo(Duration.ofHours(1));
    }

    /**
     * Forgetting a counter early must not pay. A client that stops before the n-th failure and lets the counter
     * expire gets n - 1 guesses per window, which is never more than one per hour; sitting the waits out gives 20
     * in the first hour and then one per hour. Without the graduation (an hour for every counter) it would be
     * four per hour.
     */
    @Test
    void lettingAPairCounterExpireNeverGivesMoreThanOneGuessAnHour() {
        for (long failures = 1; failures < LoginThrottlePolicy.PAIR_FIRST_CAP; failures++) {
            assertThat(LoginThrottlePolicy.pairWindow(failures))
                    .isGreaterThanOrEqualTo(Duration.ofHours(failures));
        }
        assertThat(LoginThrottlePolicy.pairWindow(1)).isEqualTo(Duration.ofHours(1));
        for (long failures : new long[] {5, 10, 20, 500}) {
            assertThat(LoginThrottlePolicy.pairWindow(failures)).isEqualTo(Duration.ofHours(24));
        }
        assertThat(LoginThrottlePolicy.PAIR_WINDOWS).containsExactly(Duration.ofHours(1), Duration.ofHours(2),
                Duration.ofHours(3), Duration.ofHours(4), Duration.ofHours(24));
    }

    /** Owner decision 2026-10-08 item 6: 14-day retention of the account-to-client digest, documented rotation. */
    @Test
    void retentionAndRotationConstantsAreTheApprovedOnes() {
        assertThat(LoginThrottlePolicy.KNOWN_CLIENT_TTL).isEqualTo(Duration.ofDays(14));
        assertThat(LoginThrottlePolicy.HMAC_KEY_ROTATION_INTERVAL).isEqualTo(Duration.ofDays(180));
        assertThat(LoginThrottlePolicy.HMAC_KEY_OVERLAP).isEqualTo(Duration.ofDays(14))
                .isGreaterThanOrEqualTo(LoginThrottlePolicy.KNOWN_CLIENT_TTL)
                .isGreaterThanOrEqualTo(LoginThrottlePolicy.PAIR_WINDOW);
    }

    @Test
    void accountTiersEscalateAndStayBounded() {
        assertThat(LoginThrottlePolicy.accountDelay(LoginThrottlePolicy.ACCOUNT_FIRST_CAP - 1)).isEqualTo(Duration.ZERO);
        assertThat(LoginThrottlePolicy.accountDelay(LoginThrottlePolicy.ACCOUNT_FIRST_CAP))
                .isEqualTo(LoginThrottlePolicy.ACCOUNT_FIRST_DELAY);
        assertThat(LoginThrottlePolicy.accountDelay(LoginThrottlePolicy.ACCOUNT_SECOND_CAP - 1))
                .isEqualTo(LoginThrottlePolicy.ACCOUNT_FIRST_DELAY);
        assertThat(LoginThrottlePolicy.accountDelay(LoginThrottlePolicy.ACCOUNT_SECOND_CAP))
                .isEqualTo(LoginThrottlePolicy.ACCOUNT_SECOND_DELAY);
        assertThat(LoginThrottlePolicy.accountDelay(LoginThrottlePolicy.ACCOUNT_THIRD_CAP))
                .isEqualTo(LoginThrottlePolicy.ACCOUNT_THIRD_DELAY);
        assertThat(LoginThrottlePolicy.accountDelay(100_000)).isEqualTo(LoginThrottlePolicy.ACCOUNT_THIRD_DELAY);
        // The longest account wait is shorter than the account window, so the window restarts with every
        // failure of a sustained attack and the tier holds; it ends 1 h after the attack stops.
        assertThat(LoginThrottlePolicy.ACCOUNT_THIRD_DELAY).isLessThan(LoginThrottlePolicy.ACCOUNT_WINDOW);
    }

    /**
     * One client alone cannot trip the first account cap: inside the account window its own pair
     * delays allow at most 5 + 5 + 10 failures before each further one costs an hour.
     */
    @Test
    void aSingleClientCannotReachTheAccountCapWithinTheAccountWindow() {
        long failures = 0;
        Duration elapsed = Duration.ZERO;
        while (elapsed.compareTo(LoginThrottlePolicy.ACCOUNT_WINDOW) < 0) {
            failures++;
            elapsed = elapsed.plus(LoginThrottlePolicy.pairDelay(failures));
        }
        assertThat(failures).isLessThan(LoginThrottlePolicy.ACCOUNT_FIRST_CAP);
    }

    @Test
    void maxPicksTheLongerDelay() {
        assertThat(LoginThrottlePolicy.max(Duration.ofSeconds(3), Duration.ofSeconds(10))).isEqualTo(Duration.ofSeconds(10));
        assertThat(LoginThrottlePolicy.max(Duration.ofSeconds(10), Duration.ZERO)).isEqualTo(Duration.ofSeconds(10));
    }
}
