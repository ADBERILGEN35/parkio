package com.parkio.auth.infrastructure.security;

import java.time.Duration;
import java.util.List;
import java.util.Optional;
import java.util.stream.Stream;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.script.RedisScript;

/**
 * Counts in Redis what happened in a rolling window. A key is a sorted set of single events, scored with the time of
 * Redis: all instances count together and by one clock, and no count starts afresh at midnight. One script asks every
 * limit of an event and counts the event only when each of them has room.
 */
final class RedisRollingWindows {

    /** At most {@code max} events under {@code key} in any {@code window}. */
    record Limit(String key, int max, Duration window) {
    }

    /** The limit that has no room for the longest time, and that time. */
    record Full(Limit limit, Duration retryAfter) {
    }

    @SuppressWarnings("rawtypes")
    private static final RedisScript<List> ADMIT = RedisScript.of("""
            local time = redis.call('TIME')
            local now = time[1] * 1000 + math.floor(time[2] / 1000)
            local full, wait = 0, 0
            for i, key in ipairs(KEYS) do
              local max, window = tonumber(ARGV[2 * i]), tonumber(ARGV[2 * i + 1])
              redis.call('ZREMRANGEBYSCORE', key, '-inf', now - window)
              if redis.call('ZCARD', key) >= max then
                local room_in = redis.call('ZRANGE', key, -max, -max, 'WITHSCORES')[2] + window - now
                if room_in > wait then
                  full, wait = i, room_in
                end
              end
            end
            if full == 0 then
              for i, key in ipairs(KEYS) do
                redis.call('ZADD', key, now, ARGV[1])
                redis.call('PEXPIRE', key, ARGV[2 * i + 1])
              end
            end
            return {full, wait}
            """, List.class);

    private final StringRedisTemplate redis;

    RedisRollingWindows(StringRedisTemplate redis) {
        this.redis = redis;
    }

    /** Counts the event under every limit, or under none when one of them is full. Without limits Redis is not asked. */
    Optional<Full> admit(String event, List<Limit> limits) {
        if (limits.isEmpty()) {
            return Optional.empty();
        }
        Object[] arguments = Stream.concat(Stream.of(event), limits.stream()
                .flatMap(limit -> Stream.of(Integer.toString(limit.max()), Long.toString(limit.window().toMillis()))))
                .toArray();
        List<?> answer = redis.execute(ADMIT, limits.stream().map(Limit::key).toList(), arguments);
        int full = ((Number) answer.get(0)).intValue();
        return full == 0
                ? Optional.empty()
                : Optional.of(new Full(limits.get(full - 1), Duration.ofMillis(((Number) answer.get(1)).longValue())));
    }

    /** Takes the event out of every count again. */
    void remove(String event, List<Limit> limits) {
        limits.forEach(limit -> redis.opsForZSet().remove(limit.key(), event));
    }
}
