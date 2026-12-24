package com.parkio.auth.infrastructure.security;

import com.parkio.auth.application.LoginFailureTracker;
import com.parkio.auth.application.LoginThrottleKeys;
import com.parkio.auth.application.RegistrationClientLimiter;
import com.parkio.auth.infrastructure.security.RedisRollingWindows.Answer;
import com.parkio.auth.infrastructure.security.RedisRollingWindows.Limit;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import java.time.Duration;
import java.util.List;
import java.util.Objects;
import java.util.Optional;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Component;

/**
 * Registrations per client in Redis, under a keyed digest of the client. A limit of 0 is no limit. Without Redis a
 * registration goes on, as it does without the cooldown of its mail.
 */
@Component
public class RedisRegistrationClientLimiter implements RegistrationClientLimiter {

    static final String PREFIX = "auth:registration-client:v1:";
    private static final Duration HOUR = Duration.ofHours(1);
    private static final Logger log = LoggerFactory.getLogger(RedisRegistrationClientLimiter.class);

    private final RedisRollingWindows windows;
    private final LoginThrottleKeys keys;
    private final int hourlyLimit;
    private final Counter refused;

    public RedisRegistrationClientLimiter(StringRedisTemplate redis,
                                          LoginThrottleKeys keys,
                                          MeterRegistry registry,
                                          @Value("${parkio.auth.registration.client-hourly-limit:20}") int hourlyLimit) {
        if (hourlyLimit < 0) {
            throw new IllegalArgumentException(
                    "parkio.auth.registration.client-hourly-limit must not be negative (0 is no limit)");
        }
        this.windows = new RedisRollingWindows(redis);
        this.keys = keys;
        this.hourlyLimit = hourlyLimit;
        this.refused = Counter.builder("registration_client_limited")
                .description("Registrations refused because their client had sent too many in an hour")
                .register(registry);
    }

    @Override
    public Optional<Duration> take(String clientKey) {
        String client = Objects.requireNonNullElse(clientKey, LoginFailureTracker.UNKNOWN_CLIENT);
        List<Limit> limits = hourlyLimit == 0
                ? List.of()
                : List.of(new Limit(PREFIX + keys.kid() + ":" + keys.digest(client), hourlyLimit, HOUR));
        Answer answer;
        try {
            answer = windows.admit(UUID.randomUUID().toString(), limits);
        } catch (RuntimeException ex) {
            log.warn("Registration limit per client unavailable, registering anyway; cause={}",
                    ex.getClass().getSimpleName());
            return Optional.empty();
        }
        if (answer.full() == null) {
            return Optional.empty();
        }
        refused.increment();
        log.warn("Registration refused, its client sent too many; limit={} an hour, clientRef={}, retryAfter={}",
                hourlyLimit, keys.logPseudonym(client), answer.roomIn());
        return Optional.of(answer.roomIn());
    }
}
