package com.parkio.auth.infrastructure.security;

import java.time.Duration;
import java.util.List;
import java.util.stream.Stream;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.script.RedisScript;

/**
 * Counts in Redis what happened in a rolling window. A key is a sorted set of single events, scored with the time of
 * Redis: all instances count together and by one clock, and no count starts afresh at midnight. One script asks every
 * limit of an event and counts the event only when each of them has room.
 */
final class RedisRollingWindows {

    /**
     * At most {@code max} events under {@code key} in any {@code window}. The event that asks is counted while there
     * are fewer than {@code admittedBelow}, which can be less or more than an ordinary one may have.
     */
    record Limit(String key, int max, Duration window, int admittedBelow) {
        Limit(String key, int max, Duration window) {
            this(key, max, window, max);
        }
    }

    /**
     * @param full   the limit that has no room for the event for the longest time, or null: the event was counted
     * @param roomIn how long until that limit has room; after a counted event until the first limit has room for an
     *               ordinary one, zero when it has it at once
     */
    record Answer(Limit full, Duration roomIn) {
    }

    @SuppressWarnings("rawtypes")
    private static final RedisScript<List> ADMIT = RedisScript.of("""
            local time = redis.call('TIME')
            local now = time[1] * 1000 + math.floor(time[2] / 1000)
            -- How long until the key holds fewer events than this; 0 when it does.
            local function room_in(key, events, window)
              if events == 0 then
                return window
              end
              local last = redis.call('ZRANGE', key, -events, -events, 'WITHSCORES')[2]
              return last and last + window - now or 0
            end
            local full, wait = 0, 0
            for i, key in ipairs(KEYS) do
              local window, admitted_below = tonumber(ARGV[3 * i]), tonumber(ARGV[3 * i + 1])
              redis.call('ZREMRANGEBYSCORE', key, '-inf', now - window)
              local free_in = room_in(key, admitted_below, window)
              if free_in > wait then
                full, wait = i, free_in
              end
            end
            if full == 0 then
              for i, key in ipairs(KEYS) do
                redis.call('ZADD', key, now, ARGV[1])
                redis.call('PEXPIRE', key, ARGV[3 * i])
              end
              wait = room_in(KEYS[1], tonumber(ARGV[2]), tonumber(ARGV[3]))
            end
            return {full, wait}
            """, List.class);

    private final StringRedisTemplate redis;

    RedisRollingWindows(StringRedisTemplate redis) {
        this.redis = redis;
    }

    /** Counts the event under every limit, or under none when one of them is full. Without limits Redis is not asked. */
    Answer admit(String event, List<Limit> limits) {
        if (limits.isEmpty()) {
            return new Answer(null, Duration.ZERO);
        }
        Object[] arguments = Stream.concat(Stream.of(event), limits.stream()
                .flatMap(limit -> Stream.of(Integer.toString(limit.max()), Long.toString(limit.window().toMillis()),
                        Integer.toString(limit.admittedBelow()))))
                .toArray();
        List<?> answer = redis.execute(ADMIT, limits.stream().map(Limit::key).toList(), arguments);
        int full = ((Number) answer.get(0)).intValue();
        return new Answer(full == 0 ? null : limits.get(full - 1),
                Duration.ofMillis(((Number) answer.get(1)).longValue()));
    }

    /** Takes the event out of every count again. */
    void remove(String event, List<Limit> limits) {
        limits.forEach(limit -> redis.opsForZSet().remove(limit.key(), event));
    }
}
