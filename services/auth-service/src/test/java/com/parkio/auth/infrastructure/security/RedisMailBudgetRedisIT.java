package com.parkio.auth.infrastructure.security;

import static com.parkio.auth.application.MailBudget.Asker.REGISTRATION;
import static com.parkio.auth.application.MailBudget.Asker.UNVERIFIED;
import static com.parkio.auth.application.MailBudget.Asker.VERIFIED;
import static com.parkio.auth.application.MailBudget.Mail.LINK;
import static com.parkio.auth.application.MailBudget.Mail.NOTICE;
import static com.parkio.auth.application.MailBudget.Mail.ONLY_LINK;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.catchThrowableOfType;

import com.parkio.auth.application.LoginThrottleKeys;
import com.parkio.auth.application.MailBudget;
import com.parkio.auth.domain.exception.MailBudgetSpentException;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.EnumSource;
import org.springframework.data.redis.connection.lettuce.LettuceConnectionFactory;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.testcontainers.containers.GenericContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/** The counting behind the mail limits. Time passes by moving the counted mails into the past, not by waiting. */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
class RedisMailBudgetRedisIT {

    private static final Duration DAY = Duration.ofHours(24);
    private static final Duration HOUR = Duration.ofHours(1);
    private static final Duration MARGIN = Duration.ofMinutes(1);
    private static final String EMAIL = "limits.person@example.com";

    @Container
    static final GenericContainer<?> REDIS = new GenericContainer<>(DockerImageName.parse("redis:7-alpine"))
            .withExposedPorts(6379);

    private static LettuceConnectionFactory connectionFactory;
    private static StringRedisTemplate redis;

    private final LoginThrottleKeys keys = LoginThrottleKeys.ephemeral();
    private final SimpleMeterRegistry meters = new SimpleMeterRegistry();

    @BeforeAll
    static void connect() {
        connectionFactory = new LettuceConnectionFactory(REDIS.getHost(), REDIS.getMappedPort(6379));
        connectionFactory.afterPropertiesSet();
        redis = new StringRedisTemplate(connectionFactory);
    }

    @AfterAll
    static void disconnect() {
        connectionFactory.destroy();
    }

    @BeforeEach
    void flush() {
        redis.getConnectionFactory().getConnection().serverCommands().flushAll();
    }

    /** A window that moves with the time: each mail makes room for the next one when it is a day old. */
    @Test
    void theSixthMailToAnAddressWaitsUntilTheFirstIsADayOld() {
        RedisMailBudget budget = budget(5, 0);
        budget.take(EMAIL, LINK, VERIFIED);
        elapse(keyOf(EMAIL), Duration.ofHours(23));
        for (int mail = 2; mail <= 5; mail++) {
            budget.take(EMAIL, LINK, VERIFIED);
        }

        assertThat(refusal(budget, EMAIL)).isBetween(HOUR.minus(MARGIN), HOUR);
        budget.take("someone.else@example.com", LINK, VERIFIED);

        elapse(keyOf(EMAIL), HOUR);
        budget.take(EMAIL, LINK, VERIFIED);

        assertThat(refusal(budget, EMAIL)).isBetween(Duration.ofHours(23).minus(MARGIN), Duration.ofHours(23));
        assertThat(redis.opsForZSet().zCard(keyOf(EMAIL))).as("a mail older than a day is forgotten").isEqualTo(5);
    }

    @Test
    void theLimitOverAllAddressesFreesItsPlacesWithinTheHour() {
        RedisMailBudget budget = budget(5, 2);
        budget.take("first@example.com", LINK, VERIFIED);
        elapse(RedisMailBudget.ALL_ADDRESSES, Duration.ofMinutes(40));
        budget.take("second@example.com", LINK, VERIFIED);

        assertThat(refusal(budget, "third@example.com")).isBetween(Duration.ofMinutes(19), Duration.ofMinutes(20));

        elapse(RedisMailBudget.ALL_ADDRESSES, Duration.ofMinutes(20));
        budget.take("third@example.com", LINK, VERIFIED);
    }

    /**
     * Whoever makes up addresses can register them and then ask again for each, so neither may use the hour's last
     * mails. However low the limit is, every kind of mail can go out.
     */
    @ParameterizedTest
    @CsvSource({"60, 40, 50", "8, 6, 7", "3, 2, 3", "1, 1, 1"})
    void theLastMailsOfAnHourAreNotForAddressesThatNobodyHasVerified(int hourlyLimit, int registrations, int unverified) {
        RedisMailBudget budget = budget(0, hourlyLimit);

        assertThat(mailsOfTheHourOnceRefused(budget, REGISTRATION)).isEqualTo(registrations);
        assertThat(mailsOfTheHourOnceRefused(budget, UNVERIFIED)).isEqualTo(unverified);
        assertThat(mailsOfTheHourOnceRefused(budget, VERIFIED)).isEqualTo(hourlyLimit);

        assertThat(withheld("registrations")).isEqualTo(1);
        assertThat(withheld("unverified")).isEqualTo(1);
        assertThat(withheld("all")).isEqualTo(1);
    }

    @ParameterizedTest
    @EnumSource(names = {"VERIFIED", "ADMIN"})
    void whoHasAVerifiedAddressAndAnAdministratorMayUseTheWholeHour(MailBudget.Asker asker) {
        assertThat(mailsOfTheHourOnceRefused(budget(0, 60), asker)).isEqualTo(60);
        assertThat(withheld("all")).isEqualTo(1);
    }

    /** A mail that one limit keeps back must not use up the other. */
    @Test
    void aWithheldMailCountsNowhere() {
        RedisMailBudget budget = budget(1, 2);
        budget.take(EMAIL, LINK, VERIFIED);
        refusal(budget, EMAIL);
        refusal(budget, EMAIL);
        budget.take("second@example.com", LINK, VERIFIED);
        refusal(budget, "third@example.com");

        assertThat(redis.opsForZSet().zCard(RedisMailBudget.ALL_ADDRESSES)).isEqualTo(2);
        assertThat(redis.hasKey(keyOf("third@example.com"))).isFalse();
        assertThat(withheld("address")).isEqualTo(2);
        assertThat(withheld("all")).isEqualTo(1);
    }

    @Test
    void aMailThatDidNotGoOutMakesRoomInBothLimits() {
        RedisMailBudget budget = budget(2, 2);
        budget.take(EMAIL, LINK, VERIFIED);
        MailBudget.Place place = budget.take(EMAIL, LINK, VERIFIED);
        refusal(budget, EMAIL);

        place.giveBack();
        place.giveBack();

        budget.take(EMAIL, LINK, VERIFIED);
        refusal(budget, EMAIL);
    }

    /** The last place of an address is for a mail with a link, whoever used up the others. */
    @Test
    void aNoticeGoesOutTwiceADayAndNeverInTheLastPlace() {
        RedisMailBudget budget = budget(5, 0);
        budget.take(EMAIL, NOTICE, VERIFIED);
        budget.take(EMAIL, NOTICE, VERIFIED);
        assertThat(refusal(budget, EMAIL, NOTICE)).isBetween(DAY.minus(MARGIN), DAY);

        String other = "someone.else@example.com";
        for (int mail = 1; mail <= 4; mail++) {
            budget.take(other, LINK, VERIFIED);
        }
        refusal(budget, other, NOTICE);
        budget.take(other, LINK, VERIFIED);
    }

    @Test
    void withOneMailADayNoNoticeGoesOut() {
        RedisMailBudget budget = budget(1, 0);

        assertThat(refusal(budget, EMAIL, NOTICE)).isEqualTo(DAY);
        budget.take(EMAIL, LINK, VERIFIED);
    }

    @Test
    void theOnlyLinkOfAnAddressGoesOutAboveItsLimitButNotAboveTheOneOverAll() {
        RedisMailBudget budget = budget(2, 5);
        budget.take(EMAIL, LINK, VERIFIED);
        budget.take(EMAIL, LINK, VERIFIED);
        refusal(budget, EMAIL);

        budget.take(EMAIL, ONLY_LINK, VERIFIED);
        budget.take(EMAIL, ONLY_LINK, VERIFIED);
        refusal(budget, EMAIL, ONLY_LINK);

        budget.take("second@example.com", LINK, VERIFIED);
        refusal(budget, "third@example.com", ONLY_LINK);
        assertThat(withheld("address")).isEqualTo(2);
        assertThat(withheld("all")).isEqualTo(1);
    }

    /** A link has to live that long when it came with the last mail that its address gets for now. */
    @Test
    void aMailTellsHowLongTheNextOneHasToWait() {
        RedisMailBudget budget = budget(3, 60);
        assertThat(budget.take(EMAIL, LINK, VERIFIED).untilNextMail()).isZero();
        elapse(keyOf(EMAIL), Duration.ofHours(10));
        assertThat(budget.take(EMAIL, LINK, VERIFIED).untilNextMail()).isZero();
        elapse(keyOf(EMAIL), Duration.ofHours(5));

        assertThat(budget.take(EMAIL, LINK, VERIFIED).untilNextMail()).as("until the first one is a day old")
                .isBetween(Duration.ofHours(9).minus(MARGIN), Duration.ofHours(9));
        assertThat(budget.take(EMAIL, ONLY_LINK, VERIFIED).untilNextMail()).as("until two of the four are")
                .isBetween(Duration.ofHours(19).minus(MARGIN), Duration.ofHours(19));
    }

    @Test
    void withoutALimitOfItsOwnAnAddressNeverWaits() {
        assertThat(budget(0, 1).take(EMAIL, LINK, VERIFIED).untilNextMail()).isZero();
    }

    /** A limit lowered below what was sent already waits until enough of those mails are old. */
    @Test
    void aLoweredLimitWaitsForEnoughMailsToGrowOld() {
        for (int hours = 0; hours < 4; hours++) {
            budget(5, 0).take(EMAIL, LINK, VERIFIED);
            elapse(keyOf(EMAIL), HOUR);
        }

        assertThat(refusal(budget(2, 0), EMAIL)).as("three of the four mails, 4, 3 and 2 hours old, have to go")
                .isBetween(Duration.ofHours(22).minus(MARGIN), Duration.ofHours(22));
    }

    @Test
    void severalInstancesTogetherNeverSendMoreThanTheLimit() throws Exception {
        List<RedisMailBudget> instances = List.of(budget(5, 60), budget(5, 60), budget(5, 60));
        List<Callable<Boolean>> requests = new ArrayList<>();
        for (int request = 0; request < 30; request++) {
            RedisMailBudget instance = instances.get(request % instances.size());
            requests.add(() -> {
                try {
                    instance.take(EMAIL, LINK, VERIFIED);
                    return true;
                } catch (MailBudgetSpentException spent) {
                    return false;
                }
            });
        }

        int sent = 0;
        try (ExecutorService pool = Executors.newFixedThreadPool(10)) {
            for (Future<Boolean> request : pool.invokeAll(requests)) {
                sent += request.get() ? 1 : 0;
            }
        }

        assertThat(sent).isEqualTo(5);
    }

    @Test
    void noKeyNamesTheAddressAndEveryKeyEnds() {
        budget(5, 60).take(EMAIL, NOTICE, VERIFIED);

        String notices = keyOf(EMAIL) + ":notices";
        Set<String> written = redis.keys("*");
        assertThat(written).containsExactlyInAnyOrder(keyOf(EMAIL), notices, RedisMailBudget.ALL_ADDRESSES)
                .noneMatch(key -> key.contains("limits.person") || key.contains("example.com"));
        assertThat(redis.opsForZSet().range(keyOf(EMAIL), 0, -1)).noneMatch(mail -> mail.contains("example.com"));
        assertThat(Duration.ofSeconds(redis.getExpire(keyOf(EMAIL)))).isBetween(DAY.minus(MARGIN), DAY);
        assertThat(Duration.ofSeconds(redis.getExpire(notices))).isBetween(DAY.minus(MARGIN), DAY);
        assertThat(Duration.ofSeconds(redis.getExpire(RedisMailBudget.ALL_ADDRESSES))).isBetween(HOUR.minus(MARGIN), HOUR);
    }

    private RedisMailBudget budget(int dailyLimitPerAddress, int hourlyLimit) {
        return new RedisMailBudget(redis, keys, meters, dailyLimitPerAddress, hourlyLimit);
    }

    private String keyOf(String email) {
        return RedisMailBudget.PREFIX + keys.kid() + ":" + keys.digest(email);
    }

    private static Duration refusal(RedisMailBudget budget, String email) {
        return refusal(budget, email, LINK);
    }

    private static Duration refusal(RedisMailBudget budget, String email, MailBudget.Mail mail) {
        MailBudgetSpentException spent =
                catchThrowableOfType(MailBudgetSpentException.class, () -> budget.take(email, mail, VERIFIED));
        assertThat(spent).as("a mail above the limit is refused").isNotNull();
        return spent.retryAfter();
    }

    /** Sends for one kind of asker until a mail is refused; how many mails of all kinds the hour has had by then. */
    private static long mailsOfTheHourOnceRefused(RedisMailBudget budget, MailBudget.Asker asker) {
        for (int mail = 0; mail <= 60; mail++) {
            String address = asker + "." + mail + "@example.com";
            if (catchThrowableOfType(MailBudgetSpentException.class, () -> budget.take(address, LINK, asker)) != null) {
                return redis.opsForZSet().zCard(RedisMailBudget.ALL_ADDRESSES);
            }
        }
        throw new AssertionError("No mail was refused.");
    }

    private double withheld(String limit) {
        return meters.get("email_withheld").tag("limit", limit).counter().count();
    }

    /** What was counted under the key is now that much older. */
    private static void elapse(String key, Duration time) {
        redis.opsForZSet().range(key, 0, -1)
                .forEach(mail -> redis.opsForZSet().incrementScore(key, mail, -time.toMillis()));
    }
}
