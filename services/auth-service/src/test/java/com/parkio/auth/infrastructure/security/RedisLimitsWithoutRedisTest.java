package com.parkio.auth.infrastructure.security;

import static com.parkio.auth.application.MailBudget.Asker.REGISTRATION;
import static com.parkio.auth.application.MailBudget.Mail.LINK;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.parkio.auth.application.LoginThrottleKeys;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.Test;
import org.springframework.data.redis.RedisConnectionFailureException;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.script.RedisScript;

/** The mail limits and the limit of registrations per client while Redis is away, and when they are switched off. */
class RedisLimitsWithoutRedisTest {

    private final StringRedisTemplate redis = mock(StringRedisTemplate.class);
    private final LoginThrottleKeys keys = LoginThrottleKeys.ephemeral();
    private final MeterRegistry meters = new SimpleMeterRegistry();

    /** The waiting times refuse a request before this (503), so it is a rare race: the answer has promised a mail. */
    @Test
    void whileRedisIsAwayMailsAndRegistrationsGoOn() {
        when(redis.execute(any(RedisScript.class), anyList(), any(Object[].class)))
                .thenThrow(new RedisConnectionFailureException("Unable to connect to Redis"));

        new RedisMailBudget(redis, keys, meters, 5, 60).take("person@example.com", LINK, REGISTRATION).giveBack();

        assertThat(new RedisRegistrationClientLimiter(redis, keys, meters, 20).take("198.51.100.7")).isEmpty();
    }

    @Test
    void zeroIsNoLimitAndAsksNobody() {
        new RedisMailBudget(redis, keys, meters, 0, 0).take("person@example.com", LINK, REGISTRATION).giveBack();
        assertThat(new RedisRegistrationClientLimiter(redis, keys, meters, 0).take("198.51.100.7")).isEmpty();

        verifyNoInteractions(redis);
    }

    @Test
    void aNegativeLimitStopsTheStart() {
        assertThatThrownBy(() -> new RedisMailBudget(redis, keys, meters, -1, 60))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> new RedisMailBudget(redis, keys, meters, 5, -1))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> new RedisRegistrationClientLimiter(redis, keys, meters, -1))
                .isInstanceOf(IllegalArgumentException.class);
    }
}
