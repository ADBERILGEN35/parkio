package com.parkio.auth.infrastructure.security;

import com.parkio.auth.application.LoginThrottleKeys;
import java.time.Duration;
import java.util.concurrent.TimeUnit;
import org.springframework.data.redis.core.StringRedisTemplate;

/**
 * A per-address cooldown in Redis. The key holds a keyed digest of the address under the login throttle's
 * secret, never the address itself, so a copy of Redis or of its append-only file names nobody. A rotation of
 * that secret starts every running cooldown afresh, which costs at most one extra mail per address.
 */
final class RedisCooldown {

    private final StringRedisTemplate redis;
    private final LoginThrottleKeys keys;
    private final String prefix;
    private final Duration cooldown;

    RedisCooldown(StringRedisTemplate redis, LoginThrottleKeys keys, String prefix, Duration cooldown) {
        this.redis = redis;
        this.keys = keys;
        this.prefix = prefix;
        this.cooldown = cooldown;
    }

    /** A zero cooldown limits nothing and does not touch Redis. */
    boolean tryAcquire(String normalizedEmail) {
        if (cooldown.isZero() || cooldown.isNegative()) {
            return true;
        }
        return Boolean.TRUE.equals(redis.opsForValue().setIfAbsent(key(normalizedEmail), "1", cooldown));
    }

    /** Zero when no cooldown is running. */
    Duration remaining(String normalizedEmail) {
        if (cooldown.isZero() || cooldown.isNegative()) {
            return Duration.ZERO;
        }
        Long millis = redis.getExpire(key(normalizedEmail), TimeUnit.MILLISECONDS);
        return millis == null || millis <= 0 ? Duration.ZERO : Duration.ofMillis(millis);
    }

    void release(String normalizedEmail) {
        if (cooldown.isZero() || cooldown.isNegative()) {
            return;
        }
        redis.delete(key(normalizedEmail));
    }

    String key(String normalizedEmail) {
        return prefix + keys.kid() + ":" + keys.digest(normalizedEmail);
    }
}
