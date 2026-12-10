package com.parkio.gateway.infrastructure.ratelimit.waitlist;

import com.parkio.gateway.application.waitlist.WaitlistProperties;
import com.parkio.gateway.application.waitlist.WaitlistRateLimitExceededException;
import com.parkio.gateway.application.waitlist.WaitlistRateLimiter;
import java.time.Duration;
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
     *
     * <p>An attempt within the limit returns its count; an attempt over it returns
     * {@code -(milliseconds left in the window + 1)}, so the refusal can say how long to wait.
     */
    private static final RedisScript<Long> COUNT_IN_WINDOW = RedisScript.of("""
            local count = redis.call('INCR', KEYS[1])
            local ttl = redis.call('PTTL', KEYS[1])
            if ttl < 0 then
              redis.call('PEXPIRE', KEYS[1], ARGV[1])
              ttl = tonumber(ARGV[1])
            end
            if count > tonumber(ARGV[2]) then
              return -(ttl + 1)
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

    /** A per-client limit of its own ({@code token-rate-limit}), far above the submission limit. */
    @Override
    public Mono<Void> checkTokenAttempt(String ipHash) {
        return checkKey("waitlist:token-ip:" + ipHash, properties.getTokenRateLimit(), true);
    }

    private Mono<Void> checkKey(String key, WaitlistProperties.RateLimit limit) {
        return checkKey(key, limit, false);
    }

    private Mono<Void> checkKey(String key, WaitlistProperties.RateLimit limit, boolean tokenAttempt) {
        return redis.execute(COUNT_IN_WINDOW, List.of(key), List.of(
                        String.valueOf(limit.getWindow().toMillis()), String.valueOf(limit.getMaxAttempts())))
                .next()
                // Without a count the attempt cannot be weighed: refuse it rather than let it through.
                .switchIfEmpty(Mono.error(new IllegalStateException("waitlist rate limit script returned no count")))
                .flatMap(result -> result < 0
                        ? Mono.error(tokenAttempt
                                ? WaitlistRateLimitExceededException.forTokenAttempt(retryAfter(-result - 1))
                                : new WaitlistRateLimitExceededException(retryAfter(-result - 1)))
                        : Mono.empty());
    }

    /** Whole seconds, rounded up, at least one: a client that waits this long is counted afresh. */
    static Duration retryAfter(long millisLeft) {
        return Duration.ofSeconds(Math.max(1, (millisLeft + 999) / 1000));
    }
}
