package com.parkio.gateway.infrastructure.ratelimit.waitlist;

import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.parkio.gateway.application.waitlist.WaitlistProperties;
import org.junit.jupiter.api.Test;
import org.springframework.data.redis.core.ReactiveStringRedisTemplate;
import org.springframework.data.redis.core.script.RedisScript;
import reactor.core.publisher.Flux;

/** The counting itself is proven against a real Redis in {@code RedisWaitlistRateLimiterRedisIT}. */
class RedisWaitlistRateLimiterTest {

    /** An attempt that could not be counted is not let through. */
    @Test
    @SuppressWarnings("unchecked")
    void attemptWithoutACountIsRefused() {
        ReactiveStringRedisTemplate redis = mock(ReactiveStringRedisTemplate.class);
        when(redis.execute(any(RedisScript.class), anyList(), anyList())).thenReturn(Flux.empty());
        RedisWaitlistRateLimiter limiter = new RedisWaitlistRateLimiter(redis, new WaitlistProperties());

        assertThatThrownBy(() -> limiter.check("address", "mailbox").block())
                .isInstanceOf(IllegalStateException.class);
    }
}
