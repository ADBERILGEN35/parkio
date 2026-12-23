package com.parkio.auth.infrastructure.security;

import com.parkio.auth.application.LoginThrottleKeys;
import com.parkio.auth.application.RegistrationMailLimiter;
import java.time.Duration;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Component;

@Component
public class RedisRegistrationMailLimiter implements RegistrationMailLimiter {

    static final String PREFIX = "auth:registration-mail:v1:";

    private final RedisCooldown cooldown;

    public RedisRegistrationMailLimiter(
            StringRedisTemplate redis,
            LoginThrottleKeys keys,
            @Value("${parkio.auth.registration.notice-cooldown:PT1H}") Duration cooldown) {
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
