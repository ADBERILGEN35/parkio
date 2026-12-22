package com.parkio.auth.infrastructure.security;

import com.parkio.auth.application.LoginThrottleKeys;
import com.parkio.auth.application.VerificationResendLimiter;
import java.time.Duration;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Component;

@Component
public class RedisVerificationResendLimiter implements VerificationResendLimiter {

    /** v2: keyed digest of the address (v1 held the address itself). */
    static final String PREFIX = "auth:email-verification:resend:v2:";

    private final RedisCooldown cooldown;

    public RedisVerificationResendLimiter(
            StringRedisTemplate redis,
            LoginThrottleKeys keys,
            @Value("${parkio.security.email-verification.resend-cooldown:PT5M}") Duration cooldown) {
        this.cooldown = new RedisCooldown(redis, keys, PREFIX, cooldown);
    }

    @Override
    public boolean tryAcquire(String normalizedEmail) {
        return cooldown.tryAcquire(normalizedEmail);
    }

    @Override
    public Duration retryAfter(String normalizedEmail) {
        return cooldown.remaining(normalizedEmail);
    }

    @Override
    public void release(String normalizedEmail) {
        cooldown.release(normalizedEmail);
    }
}
