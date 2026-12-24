package com.parkio.auth.infrastructure.security;

import com.parkio.auth.application.LoginThrottleKeys;
import com.parkio.auth.application.MailBudget;
import com.parkio.auth.domain.exception.MailBudgetSpentException;
import com.parkio.auth.infrastructure.security.RedisRollingWindows.Full;
import com.parkio.auth.infrastructure.security.RedisRollingWindows.Limit;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import java.time.Duration;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.stream.Stream;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Component;

/**
 * The mail limits in Redis. An address appears only as a keyed digest, for 24 hours at the most, like in the
 * cooldowns ({@link RedisCooldown}); a rotation of that secret starts the counts of the addresses afresh. A limit of 0
 * is no limit.
 */
@Component
public class RedisMailBudget implements MailBudget {

    static final String PREFIX = "auth:mail-count:v1:";
    static final String ALL_ADDRESSES = PREFIX + "all";
    private static final Duration DAY = Duration.ofHours(24);
    private static final Duration HOUR = Duration.ofHours(1);
    private static final Logger log = LoggerFactory.getLogger(RedisMailBudget.class);

    private final RedisRollingWindows windows;
    private final LoginThrottleKeys keys;
    private final int dailyLimitPerAddress;
    private final int hourlyLimit;
    private final Counter withheldForTheAddress;
    private final Counter withheldForAll;

    public RedisMailBudget(StringRedisTemplate redis,
                           LoginThrottleKeys keys,
                           MeterRegistry registry,
                           @Value("${parkio.auth.mail.daily-limit-per-address:5}") int dailyLimitPerAddress,
                           @Value("${parkio.auth.mail.hourly-limit:60}") int hourlyLimit) {
        if (dailyLimitPerAddress < 0 || hourlyLimit < 0) {
            throw new IllegalArgumentException("parkio.auth.mail limits must not be negative (0 is no limit)");
        }
        this.windows = new RedisRollingWindows(redis);
        this.keys = keys;
        this.dailyLimitPerAddress = dailyLimitPerAddress;
        this.hourlyLimit = hourlyLimit;
        this.withheldForTheAddress = withheld(registry, "address");
        this.withheldForAll = withheld(registry, "all");
    }

    private static Counter withheld(MeterRegistry registry, String limit) {
        return Counter.builder("email_withheld")
                .description("Transactional emails not sent because a limit of mails was reached")
                .tag("limit", limit)
                .register(registry);
    }

    @Override
    public Runnable take(String normalizedEmail) {
        Limit ofTheAddress = new Limit(
                PREFIX + keys.kid() + ":" + keys.digest(normalizedEmail), dailyLimitPerAddress, DAY);
        List<Limit> limits = Stream.of(ofTheAddress, new Limit(ALL_ADDRESSES, hourlyLimit, HOUR))
                .filter(limit -> limit.max() > 0)
                .toList();
        String mail = UUID.randomUUID().toString();
        Optional<Full> full;
        try {
            full = windows.admit(mail, limits);
        } catch (RuntimeException ex) {
            log.warn("Mail limits unavailable, mailing anyway; emailRef={}, cause={}",
                    keys.logPseudonym(normalizedEmail), ex.getClass().getSimpleName());
            return () -> { };
        }
        if (full.isPresent()) {
            boolean forTheAddress = full.get().limit().equals(ofTheAddress);
            (forTheAddress ? withheldForTheAddress : withheldForAll).increment();
            log.warn("Mail withheld, its limit is reached; limit={}, emailRef={}, retryAfter={}",
                    forTheAddress ? dailyLimitPerAddress + " a day to one address" : hourlyLimit + " an hour to all",
                    keys.logPseudonym(normalizedEmail), full.get().retryAfter());
            throw new MailBudgetSpentException(full.get().retryAfter());
        }
        return () -> takeBack(mail, limits);
    }

    private void takeBack(String mail, List<Limit> limits) {
        try {
            windows.remove(mail, limits);
        } catch (RuntimeException ex) {
            log.warn("A mail that did not go out stays counted; cause={}", ex.getClass().getSimpleName());
        }
    }
}
