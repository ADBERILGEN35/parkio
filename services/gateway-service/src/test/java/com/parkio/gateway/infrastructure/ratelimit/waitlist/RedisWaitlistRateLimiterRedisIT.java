package com.parkio.gateway.infrastructure.ratelimit.waitlist;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.parkio.gateway.application.waitlist.WaitlistProperties;
import com.parkio.gateway.application.waitlist.WaitlistRateLimitExceededException;
import java.io.IOException;
import java.time.Duration;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.boot.context.properties.bind.Binder;
import org.springframework.boot.env.YamlPropertySourceLoader;
import org.springframework.core.env.StandardEnvironment;
import org.springframework.core.io.ClassPathResource;
import org.springframework.data.redis.connection.RedisStandaloneConfiguration;
import org.springframework.data.redis.connection.lettuce.LettuceConnectionFactory;
import org.springframework.data.redis.core.ReactiveStringRedisTemplate;
import org.testcontainers.containers.GenericContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/**
 * The waitlist counters against a real Redis. A counter whose expiry was never set (the
 * {@code EXPIRE} after the first {@code INCR} lost to a timeout, a dropped connection, a
 * restart or a cancelled request) used to keep counting for ever, so an address that reached
 * the limit once was refused until someone deleted the key.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
class RedisWaitlistRateLimiterRedisIT {

    @Container
    static final GenericContainer<?> REDIS =
            new GenericContainer<>(DockerImageName.parse("redis:7-alpine")).withExposedPorts(6379);

    private static LettuceConnectionFactory connections;
    private static ReactiveStringRedisTemplate redis;

    private final WaitlistProperties properties = new WaitlistProperties();
    private RedisWaitlistRateLimiter limiter;

    @BeforeAll
    static void connect() {
        connections = new LettuceConnectionFactory(
                new RedisStandaloneConfiguration(REDIS.getHost(), REDIS.getMappedPort(6379)));
        connections.afterPropertiesSet();
        connections.start();
        redis = new ReactiveStringRedisTemplate(connections);
    }

    @AfterAll
    static void disconnect() {
        connections.destroy();
    }

    @BeforeEach
    void setUp() {
        redis.execute(connection -> connection.serverCommands().flushAll()).blockLast();
        properties.getIpRateLimit().setMaxAttempts(3);
        properties.getIpRateLimit().setWindow(Duration.ofHours(1));
        properties.getEmailRateLimit().setMaxAttempts(3);
        properties.getEmailRateLimit().setWindow(Duration.ofHours(1));
        limiter = new RedisWaitlistRateLimiter(redis, properties);
    }

    @Test
    void counterThatLostItsExpiryGetsOneAgainOnTheNextCheck() {
        // Counted twice, without an expiry.
        redis.opsForValue().set("waitlist:ip:stuck", "2").block();

        limiter.check("stuck", "address").block();

        assertThat(redis.opsForValue().get("waitlist:ip:stuck").block()).isEqualTo("3");
        assertThat(ttl("waitlist:ip:stuck")).isPositive().isLessThanOrEqualTo(Duration.ofHours(1));
    }

    @Test
    void firstCheckOpensTheWindowAndALaterCheckDoesNotExtendIt() {
        limiter.check("fresh", "address").block();
        assertThat(ttl("waitlist:ip:fresh")).isPositive().isLessThanOrEqualTo(Duration.ofHours(1));
        assertThat(ttl("waitlist:email:address")).isPositive().isLessThanOrEqualTo(Duration.ofHours(1));

        redis.expire("waitlist:ip:fresh", Duration.ofSeconds(100)).block();
        limiter.check("fresh", "address").block();

        assertThat(ttl("waitlist:ip:fresh")).isPositive().isLessThanOrEqualTo(Duration.ofSeconds(100));
    }

    @Test
    void attemptsOverTheLimitAreRefusedInsideTheWindow() {
        for (int attempt = 1; attempt <= 3; attempt++) {
            limiter.check("busy", "address-" + attempt).block();
        }

        assertThatThrownBy(() -> limiter.check("busy", "address-4").block())
                .isInstanceOfSatisfying(WaitlistRateLimitExceededException.class, ex -> assertThat(ex.retryAfter())
                        .isPositive().isLessThanOrEqualTo(Duration.ofHours(1)));
    }

    /**
     * Unsubscribing is the person's right: with the default settings the eleventh unsubscribe from
     * one address within the hour goes through, also after that address used up its submissions.
     */
    @Test
    void theEleventhUnsubscribeFromOneAddressWithinTheHourGoesThrough() {
        WaitlistProperties defaults = new WaitlistProperties();
        RedisWaitlistRateLimiter withDefaults = new RedisWaitlistRateLimiter(redis, defaults);
        for (int attempt = 1; attempt <= defaults.getIpRateLimit().getMaxAttempts(); attempt++) {
            withDefaults.check("shared", "address-" + attempt).block();
        }
        assertThatThrownBy(() -> withDefaults.check("shared", "address-x").block())
                .isInstanceOf(WaitlistRateLimitExceededException.class);

        for (int unsubscribe = 1; unsubscribe <= 11; unsubscribe++) {
            withDefaults.checkTokenAttempt("shared").block();
        }

        assertThat(defaults.getTokenRateLimit().getMaxAttempts()).isEqualTo(120);
        assertThat(redis.opsForValue().get("waitlist:token-ip:shared").block()).isEqualTo("11");
        assertThat(ttl("waitlist:token-ip:shared")).isPositive().isLessThanOrEqualTo(Duration.ofHours(1));
    }

    /** An office, a campus or a mobile carrier shares one address: sixty of its people can sign up in an hour. */
    @Test
    void sixtyPeopleBehindOneAddressSignUpWithinTheHourWithTheShippedLimits() throws IOException {
        WaitlistProperties shipped = shippedProperties();
        RedisWaitlistRateLimiter withShipped = new RedisWaitlistRateLimiter(redis, shipped);
        for (int person = 1; person <= 60; person++) {
            withShipped.check("campus", "address-" + person).block();
        }

        assertThatThrownBy(() -> withShipped.check("campus", "address-61").block())
                .isInstanceOf(WaitlistRateLimitExceededException.class);
    }

    /** The limit per e-mail address stays three, whatever address the requests come from. */
    @Test
    void theFourthMailToOneAddressWithinTheHourIsRefusedWithTheShippedLimits() throws IOException {
        RedisWaitlistRateLimiter withShipped = new RedisWaitlistRateLimiter(redis, shippedProperties());
        for (int attempt = 1; attempt <= 3; attempt++) {
            withShipped.check("client-" + attempt, "one-person").block();
        }

        assertThatThrownBy(() -> withShipped.check("client-4", "one-person").block())
                .isInstanceOf(WaitlistRateLimitExceededException.class);
    }

    @Test
    void confirmAndUnsubscribeHaveALimitOfTheirOwn() {
        properties.getTokenRateLimit().setMaxAttempts(2);
        limiter.checkTokenAttempt("busy").block();
        limiter.checkTokenAttempt("busy").block();

        assertThatThrownBy(() -> limiter.checkTokenAttempt("busy").block())
                .isInstanceOfSatisfying(WaitlistRateLimitExceededException.class, ex -> {
                    assertThat(ex.tokenAttempt()).isTrue();
                    assertThat(ex.retryAfter()).isPositive().isLessThanOrEqualTo(Duration.ofHours(1));
                });
        // Submissions from that address are counted apart.
        limiter.check("busy", "address").block();
    }

    private static WaitlistProperties shippedProperties() throws IOException {
        StandardEnvironment environment = new StandardEnvironment();
        new YamlPropertySourceLoader().load("application.yml", new ClassPathResource("application.yml"))
                .forEach(environment.getPropertySources()::addLast);
        return Binder.get(environment).bind("parkio.waitlist", WaitlistProperties.class).get();
    }

    private static Duration ttl(String key) {
        return redis.getExpire(key).block();
    }
}
