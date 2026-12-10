package com.parkio.auth.infrastructure.security;

import com.parkio.auth.application.LoginThrottleKeys;
import com.parkio.auth.application.PasswordResetLimiter;
import java.time.Duration;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Component;

@Component
public class RedisPasswordResetLimiter implements PasswordResetLimiter {

    /** v2: keyed digest of the address (v1 held the address itself). */
    static final String PREFIX = "auth:password-reset:v2:";

    private final RedisCooldown cooldown;

    public RedisPasswordResetLimiter(
            StringRedisTemplate redis,
            LoginThrottleKeys keys,
            @Value("${parkio.security.password-reset.request-cooldown:PT5M}") Duration cooldown) {
        this.cooldown = new RedisCooldown(redis, keys, PREFIX, cooldown);
    }

    @Override
    public boolean tryAcquire(String normalizedEmail) {
        return cooldown.tryAcquire(normalizedEmail);
    }

    @Override
    public void release(String normalizedEmail) {
        cooldown.release(normalizedEmail);
    }
}
