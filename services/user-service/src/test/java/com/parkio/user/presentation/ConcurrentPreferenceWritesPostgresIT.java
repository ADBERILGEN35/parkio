package com.parkio.user.presentation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.awaitility.Awaitility.await;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import com.parkio.user.application.UserApplicationService;
import com.parkio.user.application.command.SmartReturnReturnTimeCommand;
import com.parkio.user.application.command.UpdatePreferencesCommand;
import com.parkio.user.domain.SmartReturnTodayStatus;
import com.parkio.user.domain.UserPreference;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

/**
 * Two writers of one preferences row, with real transactions: the HTTP request reads the row, another
 * transaction changes it and commits while the request waits on its row lock. The user's request gets 409
 * CONFLICT; the scheduler's return-check completion is tried again in a new transaction on the fresh row.
 */
@Tag("integration")
@SpringBootTest(properties = "parkio.smart-return.enabled=true")
@AutoConfigureMockMvc
@Testcontainers(disabledWithoutDocker = true)
@Timeout(60)
class ConcurrentPreferenceWritesPostgresIT {

    @Container
    static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>("postgres:16-alpine");

    @DynamicPropertySource
    static void properties(DynamicPropertyRegistry r) {
        r.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        r.add("spring.datasource.username", POSTGRES::getUsername);
        r.add("spring.datasource.password", POSTGRES::getPassword);
        r.add("spring.datasource.driver-class-name", POSTGRES::getDriverClassName);
        r.add("spring.jpa.hibernate.ddl-auto", () -> "validate");
        r.add("spring.flyway.enabled", () -> "true");
    }

    private static final UUID AUTH_USER = UUID.fromString("00000000-0000-4000-8000-00000000c0a1");
    private static final UUID PROFILE = UUID.fromString("00000000-0000-4000-8000-00000000c0b1");

    @Autowired
    MockMvc mvc;

    @Autowired
    UserApplicationService users;

    @Autowired
    JdbcTemplate jdbc;

    @Autowired
    PlatformTransactionManager transactionManager;

    @Value("${parkio.gateway.internal-secret}")
    String gatewaySecret;

    @BeforeEach
    void oneUserWithSmartReturn() {
        jdbc.execute("TRUNCATE user_profiles CASCADE");
        jdbc.update("INSERT INTO user_profiles (id, auth_user_id, display_name, status) VALUES (?, ?, 'Synthetic', 'ACTIVE')",
                PROFILE, AUTH_USER);
        jdbc.update("""
                INSERT INTO user_preferences (
                    id, user_profile_id, notifications_enabled, smart_return_enabled, home_latitude, home_longitude)
                VALUES (?, ?, true, true, 38.4237, 27.1428)
                """, UUID.randomUUID(), PROFILE);
    }

    @Test
    void aPreferenceChangeThatLosesTheRaceIsAConflict() throws Exception {
        MvcResult result = whileAnotherTransactionWins(
                () -> users.updateMyPreferences(AUTH_USER, new UpdatePreferencesCommand(2000, null, null)),
                () -> mvc.perform(patch("/api/v1/users/me/preferences")
                        .header("X-Gateway-Auth", gatewaySecret)
                        .header("X-User-Id", AUTH_USER.toString())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"preferredRadiusMeters\":3000}")).andReturn());

        assertThat(result.getResponse().getStatus()).isEqualTo(409);
        assertThat(result.getResponse().getContentAsString()).contains("\"code\":\"CONFLICT\"");
        assertThat(users.getMyPreferences(AUTH_USER).preferredRadiusMeters()).isEqualTo(2000);
    }

    @Test
    void aReturnCheckCompletionThatLosesTheRaceToAnEditIsTriedAgainAndIgnored() throws Exception {
        Instant now = Instant.now().truncatedTo(ChronoUnit.SECONDS);
        users.markSmartReturnLeftByCar(AUTH_USER, new SmartReturnReturnTimeCommand(now.plusSeconds(120)));
        Instant claimedAt = users.claimDueSmartReturnChecks(now, 10).get(0).claimedAt();
        Instant movedTo = now.plusSeconds(3600);

        MvcResult result = whileAnotherTransactionWins(
                () -> users.updateSmartReturnTime(AUTH_USER, new SmartReturnReturnTimeCommand(movedTo)),
                () -> mvc.perform(post("/internal/users/smart-return/{id}/return-check-completed", AUTH_USER)
                        .header("X-Gateway-Auth", gatewaySecret)
                        .param("claimedAt", claimedAt.toString())
                        .param("notificationSent", "true")
                        .param("completedAt", now.plusSeconds(5).toString())).andReturn());

        assertThat(result.getResponse().getStatus()).isEqualTo(200);
        UserPreference plan = users.getMySmartReturn(AUTH_USER);
        assertThat(plan.smartReturnTodayStatus()).isEqualTo(SmartReturnTodayStatus.LEFT_BY_CAR);
        assertThat(plan.todayExpectedReturnAt()).isEqualTo(movedTo);
        assertThat(plan.todayNotificationSentAt()).isNull();
    }

    /**
     * Runs {@code winner} in a transaction that first locks the preferences row, starts {@code loser}, waits
     * until the loser's write is blocked on that lock, then commits the winner.
     */
    private MvcResult whileAnotherTransactionWins(Runnable winner, Loser loser) throws Exception {
        CountDownLatch locked = new CountDownLatch(1);
        CountDownLatch commit = new CountDownLatch(1);
        ExecutorService executor = Executors.newFixedThreadPool(2);
        try {
            Future<?> winning = executor.submit(() -> new TransactionTemplate(transactionManager).executeWithoutResult(
                    status -> {
                        jdbc.queryForList("SELECT id FROM user_preferences WHERE user_profile_id = ? FOR UPDATE",
                                PROFILE);
                        winner.run();
                        locked.countDown();
                        try {
                            assertThat(commit.await(20, TimeUnit.SECONDS)).isTrue();
                        } catch (InterruptedException e) {
                            Thread.currentThread().interrupt();
                            throw new IllegalStateException(e);
                        }
                    }));
            assertThat(locked.await(20, TimeUnit.SECONDS)).isTrue();
            Future<MvcResult> losing = executor.submit(loser::perform);
            await().atMost(Duration.ofSeconds(20)).until(() -> jdbc.queryForObject(
                    "SELECT count(*) FROM pg_locks WHERE NOT granted", Long.class) > 0);
            commit.countDown();
            winning.get(20, TimeUnit.SECONDS);
            return losing.get(20, TimeUnit.SECONDS);
        } finally {
            commit.countDown();
            executor.shutdownNow();
        }
    }

    @FunctionalInterface
    private interface Loser {
        MvcResult perform() throws Exception;
    }
}
