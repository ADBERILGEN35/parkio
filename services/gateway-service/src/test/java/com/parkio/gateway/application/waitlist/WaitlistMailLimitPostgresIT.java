package com.parkio.gateway.application.waitlist;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.parkio.gateway.infrastructure.persistence.waitlist.JdbcWaitlistInterestRepository;
import com.parkio.gateway.infrastructure.persistence.waitlist.JdbcWaitlistMailBudget;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.Callable;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.stream.IntStream;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.jdbc.support.JdbcTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;
import reactor.core.publisher.Mono;

/** Two instances of the gateway share the day's number of waitlist mails, whatever happens at the same time. */
@Tag("integration")
@Testcontainers
class WaitlistMailLimitPostgresIT {

    private static final Instant EVENING = Instant.parse("2026-10-16T21:00:00Z");
    private static final Instant NEXT_MORNING = Instant.parse("2026-10-17T00:05:00Z");
    private static final int DAILY_LIMIT = 5;
    private static final int PEOPLE = 20;

    @Container
    static final PostgreSQLContainer<?> POSTGRES =
            new PostgreSQLContainer<>(DockerImageName.parse("postgres:16-alpine"))
                    .withDatabaseName("parkio_gateway")
                    .withUsername("parkio_gateway")
                    .withPassword("parkio_gateway");

    private static JdbcTemplate jdbc;

    private final ConcurrentLinkedQueue<String> mailed = new ConcurrentLinkedQueue<>();

    @BeforeAll
    static void migrate() {
        DriverManagerDataSource dataSource = new DriverManagerDataSource(
                POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword());
        Flyway.configure().dataSource(dataSource).locations("classpath:db/migration").load().migrate();
        jdbc = new JdbcTemplate(dataSource);
    }

    @BeforeEach
    void anEmptyList() {
        jdbc.update("DELETE FROM waitlist_interest");
        jdbc.update("UPDATE waitlist_mail_count SET mail_day = DATE '1970-01-01', sent = 0");
    }

    @Test
    void signUpsAtTheSameTimeStayWithinTheDaysNumberAndNoneIsLost() throws Exception {
        List<WaitlistApplicationService> instances = instances(EVENING);

        atTheSameTime(IntStream.range(0, PEOPLE).<Callable<Void>>mapToObj(person -> () -> {
            instances.get(person % 2).submit(signUp("person-" + person + "@example.test")).block();
            return null;
        }).toList());

        assertThat(mailed).hasSize(DAILY_LIMIT).doesNotHaveDuplicates();
        assertThat(count("status = 'PENDING'")).isEqualTo(PEOPLE);
        assertThat(count("verification_sent_at IS NULL AND confirmation_queued_at IS NOT NULL"))
                .isEqualTo(PEOPLE - DAILY_LIMIT);
    }

    @Test
    void theJobOfBothInstancesSendsEverybodyTheirMailOnce() throws Exception {
        for (int person = 0; person < PEOPLE; person++) {
            instances(EVENING.plusSeconds(person)).get(0).submit(signUp("person-" + person + "@example.test")).block();
        }
        for (int day = 0; mailed.size() < PEOPLE; day++) {
            assertThat(day).as("days until everybody has a mail").isLessThan(PEOPLE / DAILY_LIMIT);
            int before = mailed.size();
            List<WaitlistApplicationService> instances = instances(NEXT_MORNING.plus(Duration.ofDays(day)));

            atTheSameTime(instances.stream().<Callable<Void>>map(instance -> () -> {
                instance.sendQueuedConfirmations();
                return null;
            }).toList());

            assertThat(mailed.stream().skip(before)).as("the longest waiting first").containsExactlyInAnyOrder(
                    IntStream.range(before, before + DAILY_LIMIT)
                            .mapToObj(person -> "person-" + person + "@example.test").toArray(String[]::new));
        }
        assertThat(mailed).doesNotHaveDuplicates();
        assertThat(count("confirmation_queued_at IS NOT NULL OR verification_sent_at IS NULL")).isZero();
    }

    /** Both find nobody and take a place, but only one can add the entry: the other's place is free again. */
    @Test
    void theSameAddressTwiceAtOnceCountsTheMailsThatWentOut() throws Exception {
        CyclicBarrier bothFoundNobody = new CyclicBarrier(2);
        WaitlistApplicationService instance = instance(EVENING, new JdbcWaitlistInterestRepository(jdbc) {
            @Override
            public boolean insertPendingIfAbsent(WaitlistInterest interest, Instant confirmationQueuedAt) {
                await(bothFoundNobody);
                return super.insertPendingIfAbsent(interest, confirmationQueuedAt);
            }
        });
        Callable<Void> signUp = () -> {
            instance.submit(signUp("person@example.test")).block();
            return null;
        };

        atTheSameTime(List.of(signUp, signUp));

        assertThat(count("TRUE")).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT sent FROM waitlist_mail_count", Integer.class)).isEqualTo(mailed.size());
    }

    private List<WaitlistApplicationService> instances(Instant now) {
        return List.of(instance(now, new JdbcWaitlistInterestRepository(jdbc)),
                instance(now, new JdbcWaitlistInterestRepository(jdbc)));
    }

    private WaitlistApplicationService instance(Instant now, WaitlistInterestRepository repository) {
        WaitlistProperties properties = new WaitlistProperties();
        properties.setAdmissionsEnabled(true);
        properties.setHashSecret("test-only-waitlist-hash-secret-0123456789");
        properties.getMail().setDailyLimit(DAILY_LIMIT);
        Clock clock = Clock.fixed(now, ZoneOffset.UTC);
        WaitlistRateLimiter rateLimiter = mock(WaitlistRateLimiter.class);
        when(rateLimiter.check(anyString(), anyString())).thenReturn(Mono.empty());
        return new WaitlistApplicationService(repository, new WaitlistHasher(properties),
                rateLimiter, new RecordingSender(), new JdbcWaitlistMailBudget(jdbc, properties, clock), properties,
                mock(WaitlistOpsNotifier.class),
                new TransactionTemplate(new JdbcTransactionManager(jdbc.getDataSource())), clock);
    }

    private static SubmitWaitlistCommand signUp(String email) {
        return new SubmitWaitlistCommand(email, EVENING, true, WaitlistConsentText.CURRENT_VERSION,
                null, null, null, "parkio.dev-landing", "tr", "198.51.100.7", null);
    }

    private static int count(String where) {
        return jdbc.queryForObject("SELECT COUNT(*) FROM waitlist_interest WHERE " + where, Integer.class);
    }

    private static void atTheSameTime(List<Callable<Void>> actions) throws Exception {
        CyclicBarrier start = new CyclicBarrier(actions.size());
        ExecutorService threads = Executors.newFixedThreadPool(actions.size());
        try {
            List<Future<Void>> running = new ArrayList<>();
            for (Callable<Void> action : actions) {
                running.add(threads.submit(() -> {
                    await(start);
                    return action.call();
                }));
            }
            for (Future<Void> one : running) {
                one.get(60, TimeUnit.SECONDS);
            }
        } finally {
            threads.shutdownNow();
        }
    }

    private static void await(CyclicBarrier others) {
        try {
            others.await(30, TimeUnit.SECONDS);
        } catch (Exception ex) {
            throw new IllegalStateException("the others did not come", ex);
        }
    }

    private final class RecordingSender implements WaitlistEmailSender {

        @Override
        public void sendConfirmation(String email, String verificationToken, String withdrawToken, String locale) {
            mailed.add(email);
        }

        @Override
        public void sendWithdrawalNotice(String email, String locale) {
            throw new AssertionError("nobody withdraws here");
        }
    }
}
