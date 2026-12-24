package com.parkio.auth.infrastructure.security;

import com.parkio.auth.application.LoginThrottleKeys;
import com.parkio.auth.application.MailBudget;
import com.parkio.auth.domain.exception.MailBudgetSpentException;
import com.parkio.auth.infrastructure.security.RedisRollingWindows.Answer;
import com.parkio.auth.infrastructure.security.RedisRollingWindows.Limit;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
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
    /** Somebody else's registration can end every link of an address, and its owner asks for a reset: one mail each. */
    private static final int ONLY_LINKS_ABOVE_THE_LIMIT = 2;
    private static final int NOTICES_A_DAY = 2;
    private static final Logger log = LoggerFactory.getLogger(RedisMailBudget.class);

    private final RedisRollingWindows windows;
    private final LoginThrottleKeys keys;
    private final int dailyLimitPerAddress;
    private final int hourlyLimit;
    private final Counter withheldForTheAddress;
    private final Map<Asker, Counter> withheldForTheHour;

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
        this.withheldForTheHour = Map.of(
                Asker.REGISTRATION, withheld(registry, "registrations"),
                Asker.UNVERIFIED, withheld(registry, "unverified"),
                Asker.VERIFIED, withheld(registry, "all"),
                Asker.ADMIN, withheld(registry, "all"));
    }

    private static Counter withheld(MeterRegistry registry, String limit) {
        return Counter.builder("email_withheld")
                .description("Transactional emails not sent because a limit of mails was reached")
                .tag("limit", limit)
                .register(registry);
    }

    @Override
    public Place take(String normalizedEmail, Mail mail, Asker asker) {
        List<Limit> limits = limitsOf(normalizedEmail, mail, asker);
        String event = UUID.randomUUID().toString();
        Answer answer;
        try {
            answer = windows.admit(event, limits);
        } catch (RuntimeException ex) {
            log.warn("Mail limits unavailable, mailing anyway; emailRef={}, cause={}",
                    keys.logPseudonym(normalizedEmail), ex.getClass().getSimpleName());
            return Place.WITHOUT_LIMITS;
        }
        if (answer.full() != null) {
            boolean forTheHour = answer.full().key().equals(ALL_ADDRESSES);
            (forTheHour ? withheldForTheHour.get(asker) : withheldForTheAddress).increment();
            log.warn("Mail withheld, its limit is reached; limit={}, mail={}, asker={}, emailRef={}, retryAfter={}",
                    forTheHour ? shareOfTheHour(asker) + " of " + hourlyLimit + " an hour to all"
                            : dailyLimitPerAddress + " a day to one address",
                    mail, asker, keys.logPseudonym(normalizedEmail), answer.roomIn());
            throw new MailBudgetSpentException(answer.roomIn());
        }
        // The answer is about the first limit, and that is not the address's own when it has none.
        return new Place(dailyLimitPerAddress == 0 ? Duration.ZERO : answer.roomIn(), () -> takeBack(event, limits));
    }

    private List<Limit> limitsOf(String normalizedEmail, Mail mail, Asker asker) {
        List<Limit> limits = new ArrayList<>();
        if (dailyLimitPerAddress > 0) {
            String address = PREFIX + keys.kid() + ":" + keys.digest(normalizedEmail);
            limits.add(new Limit(address, dailyLimitPerAddress, DAY, switch (mail) {
                case LINK -> dailyLimitPerAddress;
                case ONLY_LINK -> dailyLimitPerAddress + ONLY_LINKS_ABOVE_THE_LIMIT;
                case NOTICE -> dailyLimitPerAddress - 1;
            }));
            if (mail == Mail.NOTICE) {
                limits.add(new Limit(address + ":notices", NOTICES_A_DAY, DAY));
            }
        }
        if (hourlyLimit > 0) {
            limits.add(new Limit(ALL_ADDRESSES, hourlyLimit, HOUR, shareOfTheHour(asker)));
        }
        return limits;
    }

    /** Parts of the limit and not numbers of their own, so that a lowered limit still lets every kind go out. */
    private int shareOfTheHour(Asker asker) {
        return switch (asker) {
            case REGISTRATION -> hourlyLimit - hourlyLimit / 3;
            case UNVERIFIED -> hourlyLimit - hourlyLimit / 6;
            case VERIFIED, ADMIN -> hourlyLimit;
        };
    }

    private void takeBack(String event, List<Limit> limits) {
        try {
            windows.remove(event, limits);
        } catch (RuntimeException ex) {
            log.warn("A mail that did not go out stays counted; cause={}", ex.getClass().getSimpleName());
        }
    }
}
