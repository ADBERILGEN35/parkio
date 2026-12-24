package com.parkio.user.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.user.application.UserApplicationService;
import com.parkio.user.application.result.SmartReturnPromptCandidate;
import java.time.LocalDate;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

/**
 * #756: two morning prompt claims at once, for example from two notification-service replicas, hand each
 * due user out once on the day. The first claim keeps its transaction open, its rows locked and marked but
 * not committed, while the second one runs. {@code FOR UPDATE SKIP LOCKED} makes the second claim pass over
 * those rows instead of waiting for them or handing them out again. Real PostgreSQL and the real query.
 */
@Tag("integration")
@SpringBootTest
@Testcontainers(disabledWithoutDocker = true)
@Timeout(60)
class SmartReturnPromptClaimConcurrencyPostgresIT {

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

    private static final LocalDate DAY = LocalDate.of(2026, 12, 1);

    @Autowired
    UserApplicationService users;

    @Autowired
    JdbcTemplate jdbc;

    @Autowired
    PlatformTransactionManager transactionManager;

    @Test
    void twoClaimsAtOnceHandEachDueUserOutOnce() throws Exception {
        Set<UUID> due = new HashSet<>();
        for (int n = 1; n <= 9; n++) {
            due.add(dueUser(n));
        }
        TransactionTemplate transaction = new TransactionTemplate(transactionManager);
        CountDownLatch firstClaimed = new CountDownLatch(1);
        CountDownLatch secondDone = new CountDownLatch(1);
        ExecutorService other = Executors.newSingleThreadExecutor();
        try {
            Future<List<UUID>> first = other.submit(() -> transaction.execute(status -> {
                List<UUID> claimed = claim(5);
                firstClaimed.countDown();
                awaitOrFail(secondDone); // keep the transaction, and its row locks, open meanwhile
                return claimed;
            }));
            awaitFirstClaim(firstClaimed, first);

            List<UUID> second = claim(9);
            secondDone.countDown();
            List<UUID> firstClaims = first.get(30, TimeUnit.SECONDS);

            assertThat(firstClaims).hasSize(5);
            assertThat(second).hasSize(4).doesNotContainAnyElementsOf(firstClaims);
            Set<UUID> handedOut = new HashSet<>(firstClaims);
            handedOut.addAll(second);
            assertThat(handedOut).isEqualTo(due);
            assertThat(claim(9)).as("a later claim on the same day").isEmpty();
        } finally {
            secondDone.countDown();
            other.shutdownNow();
        }
    }

    private List<UUID> claim(int limit) {
        return users.claimDueSmartReturnPrompts(DAY, null, limit).stream()
                .map(SmartReturnPromptCandidate::userId)
                .toList();
    }

    /** Waits until the first claim has claimed; if it failed instead, fails with its cause. */
    private static void awaitFirstClaim(CountDownLatch claimed, Future<?> first) throws Exception {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(30);
        while (!claimed.await(100, TimeUnit.MILLISECONDS)) {
            if (first.isDone()) {
                first.get(); // throws the first claim's own failure
                throw new AssertionError("the first claim ended without claiming");
            }
            if (System.nanoTime() > deadline) {
                throw new AssertionError("the first claim did not claim within 30s");
            }
        }
    }

    private static void awaitOrFail(CountDownLatch latch) {
        try {
            if (!latch.await(30, TimeUnit.SECONDS)) {
                throw new IllegalStateException("the second claim did not finish");
            }
        } catch (InterruptedException ex) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException(ex);
        }
    }

    private UUID dueUser(int n) {
        UUID authUserId = UUID.fromString("00000000-0000-4000-8000-0000000756a" + n);
        UUID profileId = UUID.fromString("00000000-0000-4000-8000-0000000756b" + n);
        jdbc.update("INSERT INTO user_profiles (id, auth_user_id, display_name, status) VALUES (?, ?, ?, 'ACTIVE')",
                profileId, authUserId, "User " + n);
        jdbc.update("""
                INSERT INTO user_preferences (
                    id, user_profile_id, notifications_enabled, smart_return_enabled, home_latitude, home_longitude)
                VALUES (?, ?, true, true, 38.4237, 27.1428)
                """,
                UUID.fromString("00000000-0000-4000-8000-0000000756c" + n), profileId);
        return authUserId;
    }
}
