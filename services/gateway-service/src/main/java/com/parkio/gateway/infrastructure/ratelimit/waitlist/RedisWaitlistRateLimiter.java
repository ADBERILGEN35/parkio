package com.parkio.gateway.infrastructure.ratelimit.waitlist;

import com.parkio.gateway.application.waitlist.WaitlistProperties;
import com.parkio.gateway.application.waitlist.WaitlistRateLimitExceededException;
import com.parkio.gateway.application.waitlist.WaitlistRateLimiter;
import java.util.List;
import org.springframework.data.redis.core.ReactiveStringRedisTemplate;
import org.springframework.data.redis.core.script.RedisScript;
import org.springframework.stereotype.Component;
import reactor.core.publisher.Mono;

@Component
public class RedisWaitlistRateLimiter implements WaitlistRateLimiter {

    /**
     * Counts and opens the window in one step. With a separate {@code EXPIRE} after the first
     * {@code INCR}, a timeout, dropped connection, restart or cancelled request in between left
     * a counter without expiry, which then refused the address for ever. A counter without one
     * gets it here on its next attempt; an open window is never extended.
     */
    private static final RedisScript<Long> COUNT_IN_WINDOW = RedisScript.of("""
            local count = redis.call('INCR', KEYS[1])
            if redis.call('PTTL', KEYS[1]) < 0 then
              redis.call('PEXPIRE', KEYS[1], ARGV[1])
            end
            return count
            """, Long.class);

    private final ReactiveStringRedisTemplate redis;
    private final WaitlistProperties properties;

    public RedisWaitlistRateLimiter(ReactiveStringRedisTemplate redis, WaitlistProperties properties) {
        this.redis = redis;
        this.properties = properties;
    }

    @Override
    public Mono<Void> check(String ipHash, String emailHash) {
        return checkKey("waitlist:ip:" + ipHash, properties.getIpRateLimit())
                .then(checkKey("waitlist:email:" + emailHash, properties.getEmailRateLimit()));
    }

    private Mono<Void> checkKey(String key, WaitlistProperties.RateLimit limit) {
        return redis.execute(COUNT_IN_WINDOW, List.of(key), List.of(String.valueOf(limit.getWindow().toMillis())))
                .next()
                // Without a count the attempt cannot be weighed: refuse it rather than let it through.
                .switchIfEmpty(Mono.error(new IllegalStateException("waitlist rate limit script returned no count")))
                .flatMap(count -> count > limit.getMaxAttempts()
                        ? Mono.error(new WaitlistRateLimitExceededException())
                        : Mono.empty());
    }
}
