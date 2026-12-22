package com.parkio.auth.application;

import java.time.Duration;
import java.util.List;
import java.util.stream.LongStream;

/**
 * Login throttling policy v2 (CL-F15 follow-up; owner decision 2026-10-08 item 6, approved as revised:
 * keyed digests, 14-day retention, documented rotation and reset behaviour).
 *
 * <ul>
 *   <li><b>Per client.</b> Failures are counted per (account, client) pair. The client is the
 *       gateway-resolved IPv4 address or the IPv6 /64 network ({@link LoginClientKeys}), so rotating
 *       addresses inside one /64 is one client. A pair waits 30 s from its 5th failure, 5 min from its
 *       10th and 1 h from its 20th. Its counter lives 24 h after the last failure once it has reached the
 *       first wait, and before that one hour per failure it holds ({@link #pairWindow}).</li>
 *   <li><b>Per account, for clients that are not known.</b> Failures from all clients of an account are
 *       counted too (the counter lives 1 h after the last failure). From the 50th, each further failure
 *       makes the account's unknown clients wait 10 s; from the 100th, 60 s; from the 200th, 5 min. A
 *       distributed attack on one account therefore gets about 150 guesses in its first hour and 12 per
 *       hour once it passes 200, however many addresses it has and however many attempts it sends at once:
 *       admission claims each wait atomically before the password is checked
 *       ({@code LoginThrottleSimulationTest}).</li>
 *   <li><b>Known clients</b> logged into the account (or changed its password with the right current
 *       password), completed its password reset, or rotated one of its refresh tokens within the last 14
 *       days (one marker per client, expiring 14 days after that client's last login, password change,
 *       reset or refresh). They are exempt from the account wait, so a distributed
 *       attacker cannot keep the owner out of a network the owner used before; their own pair tiers
 *       still apply. (NIST SP 800-63B 5.2.2 lists this allowlist of previously authenticated addresses
 *       among the measures against lockout.) Only a successful authentication writes the marker.</li>
 *   <li><b>Key space.</b> E-mails and clients are stored as HMAC-SHA256 digests under a separately
 *       managed secret ({@link LoginThrottleKeys}), rotated every {@link #HMAC_KEY_ROTATION_INTERVAL}
 *       with a {@link #HMAC_KEY_OVERLAP} in which the previous secret is read but not written.</li>
 *   <li><b>Recovery.</b> Completing a password reset clears every pair of the account and marks the
 *       resetting client known, so the owner can log in from that client at once, also during an
 *       attack. The account counter stays, so neither a reset nor a successful login gives a
 *       distributed attacker a fresh budget.</li>
 * </ul>
 */
public final class LoginThrottlePolicy {

    /** Pair failures from which the pair waits before each further attempt. */
    public static final long PAIR_FIRST_CAP = 5;
    /** Pair failure counters that reached {@link #PAIR_FIRST_CAP} live this long after the last failure. */
    public static final Duration PAIR_WINDOW = Duration.ofHours(24);
    /** A smaller pair counter lives this long per failure it holds. */
    public static final Duration PAIR_WINDOW_PER_FAILURE = Duration.ofHours(1);
    /** {@link #pairWindow} of the 1st, 2nd, ... failure; the last one holds for every later failure. */
    public static final List<Duration> PAIR_WINDOWS =
            LongStream.rangeClosed(1, PAIR_FIRST_CAP).mapToObj(LoginThrottlePolicy::pairWindow).toList();
    /** Account-wide failure counters live this long after the last failure. */
    public static final Duration ACCOUNT_WINDOW = Duration.ofHours(1);
    /** Account failures from which unknown clients wait {@link #ACCOUNT_FIRST_DELAY} per further failure. */
    public static final long ACCOUNT_FIRST_CAP = 50;
    public static final Duration ACCOUNT_FIRST_DELAY = Duration.ofSeconds(10);
    public static final long ACCOUNT_SECOND_CAP = 100;
    public static final Duration ACCOUNT_SECOND_DELAY = Duration.ofSeconds(60);
    public static final long ACCOUNT_THIRD_CAP = 200;
    public static final Duration ACCOUNT_THIRD_DELAY = Duration.ofMinutes(5);
    /**
     * How long a successful login, a change-password with the right current password, a completed reset
     * or a successful token refresh keeps a client known for the account (the retention of the
     * account-to-client digest; owner decision 2026-10-08 item 6).
     */
    public static final Duration KNOWN_CLIENT_TTL = Duration.ofDays(14);
    /** Scheduled rotation interval of the keyed-hashing secret (operations; not enforced by code). */
    public static final Duration HMAC_KEY_ROTATION_INTERVAL = Duration.ofDays(180);
    /**
     * How long the previous secret stays configured (read-only) after a rotation: at least the longest
     * lifetime of any entry written under it, so nothing written under the old secret is still needed
     * when it is removed.
     */
    public static final Duration HMAC_KEY_OVERLAP = Duration.ofDays(14);
    /** IPv6 clients are keyed by their network of this prefix length. */
    public static final int IPV6_CLIENT_PREFIX_BITS = 64;

    private LoginThrottlePolicy() {
    }

    /** Delay the (account, client) pair must wait after its {@code pairFailures}-th failure. */
    public static Duration pairDelay(long pairFailures) {
        if (pairFailures >= 20) {
            return Duration.ofHours(1);
        }
        if (pairFailures >= 10) {
            return Duration.ofMinutes(5);
        }
        if (pairFailures >= PAIR_FIRST_CAP) {
            return Duration.ofSeconds(30);
        }
        return Duration.ZERO;
    }

    /**
     * How long the (account, client) counter lives after its {@code pairFailures}-th failure. One stray failure is
     * the bulk of what a flood of random addresses leaves in Redis, and is forgotten after an hour instead of a
     * day. The hours add up with the failures so that forgetting never pays: a client that lets its counter
     * expire before the first wait gets one guess per hour, fewer than one that sits the waits out.
     */
    public static Duration pairWindow(long pairFailures) {
        return pairFailures >= PAIR_FIRST_CAP
                ? PAIR_WINDOW
                : PAIR_WINDOW_PER_FAILURE.multipliedBy(Math.max(1, pairFailures));
    }

    /** Delay the account's unknown clients must wait after its {@code accountFailures}-th failure. */
    public static Duration accountDelay(long accountFailures) {
        if (accountFailures >= ACCOUNT_THIRD_CAP) {
            return ACCOUNT_THIRD_DELAY;
        }
        if (accountFailures >= ACCOUNT_SECOND_CAP) {
            return ACCOUNT_SECOND_DELAY;
        }
        if (accountFailures >= ACCOUNT_FIRST_CAP) {
            return ACCOUNT_FIRST_DELAY;
        }
        return Duration.ZERO;
    }

    public static Duration max(Duration a, Duration b) {
        return a.compareTo(b) >= 0 ? a : b;
    }
}
