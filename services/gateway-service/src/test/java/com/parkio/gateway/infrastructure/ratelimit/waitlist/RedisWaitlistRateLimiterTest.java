package com.parkio.gateway.infrastructure.ratelimit.waitlist;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.parkio.gateway.application.waitlist.WaitlistProperties;
import com.parkio.gateway.application.waitlist.WaitlistRateLimitExceededException;
import java.time.Duration;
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

    /** The refusal says how long the window that refused it still runs, rounded up to seconds. */
    @Test
    @SuppressWarnings("unchecked")
    void refusalCarriesTheTimeLeftInTheWindow() {
        ReactiveStringRedisTemplate redis = mock(ReactiveStringRedisTemplate.class);
        when(redis.execute(any(RedisScript.class), anyList(), anyList())).thenReturn(Flux.just(-(89_001L + 1)));
        RedisWaitlistRateLimiter limiter = new RedisWaitlistRateLimiter(redis, new WaitlistProperties());

        assertThatThrownBy(() -> limiter.check("address", "mailbox").block())
                .isInstanceOfSatisfying(WaitlistRateLimitExceededException.class,
                        ex -> assertThat(ex.retryAfter()).isEqualTo(Duration.ofSeconds(90)));
        assertThat(RedisWaitlistRateLimiter.retryAfter(0)).isEqualTo(Duration.ofSeconds(1));
    }
}
