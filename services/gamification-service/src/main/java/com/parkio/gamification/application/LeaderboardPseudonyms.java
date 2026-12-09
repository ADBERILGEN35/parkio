package com.parkio.gamification.application;

import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.SecureRandom;
import java.util.Locale;
import java.util.Objects;
import java.util.UUID;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/**
 * Stable pseudonymous ids for other users' leaderboard rows. Each is an HMAC-SHA256 of the user
 * id under a key derived from a service secret with a purpose label, so it cannot be computed or
 * reversed without that secret and is never equal to an id another endpoint accepts. The result
 * keeps the UUID shape (RFC 9562 version 8) that installed clients parse.
 */
public final class LeaderboardPseudonyms {

    private static final String ALGORITHM = "HmacSHA256";
    private static final byte[] PURPOSE =
            "parkio/gamification/leaderboard-pseudonym/v1".getBytes(StandardCharsets.UTF_8);
    private static final int HANDLE_LENGTH = 6;

    private final SecretKeySpec key;

    public LeaderboardPseudonyms(byte[] secret) {
        Objects.requireNonNull(secret, "secret");
        if (secret.length == 0) {
            throw new IllegalArgumentException("secret must not be empty");
        }
        this.key = new SecretKeySpec(hmac(new SecretKeySpec(secret, ALGORITHM), PURPOSE), ALGORITHM);
    }

    /** A key that lives only as long as this process: pseudonyms change on every start. */
    public static LeaderboardPseudonyms withRandomKey() {
        byte[] secret = new byte[32];
        new SecureRandom().nextBytes(secret);
        return new LeaderboardPseudonyms(secret);
    }

    public UUID pseudonymFor(UUID userId) {
        byte[] digest = hmac(key, ByteBuffer.allocate(16)
                .putLong(userId.getMostSignificantBits())
                .putLong(userId.getLeastSignificantBits())
                .array());
        digest[6] = (byte) ((digest[6] & 0x0f) | 0x80);
        digest[8] = (byte) ((digest[8] & 0x3f) | 0x80);
        ByteBuffer bits = ByteBuffer.wrap(digest, 0, 16);
        return new UUID(bits.getLong(), bits.getLong());
    }

    /** The short label shown instead of a name, taken from the pseudonymous id. */
    public String handleFor(UUID userId) {
        return pseudonymFor(userId).toString().substring(0, HANDLE_LENGTH).toUpperCase(Locale.ROOT);
    }

    private static byte[] hmac(SecretKeySpec key, byte[] message) {
        try {
            Mac mac = Mac.getInstance(ALGORITHM);
            mac.init(key);
            return mac.doFinal(message);
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("HmacSHA256 is unavailable", e);
        }
    }
}
