package com.parkio.auth.infrastructure.security;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.parkio.auth.application.LoginThrottleKeys;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.ValueOperations;

/**
 * The reset, resend and registration-mail cooldowns key Redis by a keyed digest of the address, like the login
 * throttle: neither Redis nor its append-only file holds the address.
 */
class RedisCooldownKeysTest {

    private static final String EMAIL = "cooldown.person@example.com";
    private final LoginThrottleKeys keys = LoginThrottleKeys.ephemeral();

    @Test
    void everyCooldownKeyIsADigestOfTheAddress() {
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        @SuppressWarnings("unchecked")
        ValueOperations<String, String> values = mock(ValueOperations.class);
        when(redis.opsForValue()).thenReturn(values);
        when(values.setIfAbsent(anyString(), anyString(), any(Duration.class))).thenReturn(true);

        List<Consumer<String>> acquires = List.of(
                new RedisPasswordResetLimiter(redis, keys, Duration.ofMinutes(5))::tryAcquire,
                new RedisVerificationResendLimiter(redis, keys, Duration.ofMinutes(5))::tryAcquire,
                new RedisRegistrationMailLimiter(redis, keys, Duration.ofHours(1))::tryAcquire);
        acquires.forEach(acquire -> acquire.accept(EMAIL));

        ArgumentCaptor<String> written = ArgumentCaptor.forClass(String.class);
        verify(values, org.mockito.Mockito.times(3)).setIfAbsent(written.capture(), eq("1"), any(Duration.class));
        assertThat(written.getAllValues())
                .containsExactly(
                        "auth:password-reset:v2:" + keys.kid() + ":" + keys.digest(EMAIL),
                        "auth:email-verification:resend:v2:" + keys.kid() + ":" + keys.digest(EMAIL),
                        "auth:registration-mail:v1:" + keys.kid() + ":" + keys.digest(EMAIL))
                .noneMatch(key -> key.contains("cooldown.person") || key.contains("example.com"));
    }

    @Test
    void theRemainingCooldownIsReadFromTheSameDigestKey() {
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        String key = "auth:email-verification:resend:v2:" + keys.kid() + ":" + keys.digest(EMAIL);
        RedisVerificationResendLimiter limiter = new RedisVerificationResendLimiter(redis, keys, Duration.ofMinutes(5));

        when(redis.getExpire(key, TimeUnit.MILLISECONDS)).thenReturn(41_200L).thenReturn(-2L);

        assertThat(limiter.retryAfter(EMAIL)).isEqualTo(Duration.ofMillis(41_200));
        assertThat(limiter.retryAfter(EMAIL)).as("no cooldown is running").isZero();
        assertThat(new RedisVerificationResendLimiter(redis, keys, Duration.ZERO).retryAfter(EMAIL)).isZero();
    }

    @Test
    void releasingDeletesTheSameDigestKey() {
        StringRedisTemplate redis = mock(StringRedisTemplate.class);

        new RedisPasswordResetLimiter(redis, keys, Duration.ofMinutes(5)).release(EMAIL);
        new RedisVerificationResendLimiter(redis, keys, Duration.ofMinutes(5)).release(EMAIL);
        new RedisRegistrationMailLimiter(redis, keys, Duration.ofHours(1)).release(EMAIL);

        verify(redis).delete("auth:password-reset:v2:" + keys.kid() + ":" + keys.digest(EMAIL));
        verify(redis).delete("auth:email-verification:resend:v2:" + keys.kid() + ":" + keys.digest(EMAIL));
        verify(redis).delete("auth:registration-mail:v1:" + keys.kid() + ":" + keys.digest(EMAIL));
    }
}
