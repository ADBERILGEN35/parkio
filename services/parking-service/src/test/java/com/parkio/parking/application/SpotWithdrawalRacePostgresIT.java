package com.parkio.parking.application;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.parkio.parking.application.port.ParkingSpotRepository;
import com.parkio.parking.application.result.AiValidationApplyOutcome;
import com.parkio.parking.application.result.SpotView;
import com.parkio.parking.domain.LegalStatus;
import com.parkio.parking.domain.ParkingContext;
import com.parkio.parking.domain.ParkingSpot;
import com.parkio.parking.domain.ParkingSpotStatus;
import com.parkio.parking.domain.SpotEndReason;
import com.parkio.parking.domain.VehicleType;
import com.parkio.parking.domain.exception.ParkingErrorCode;
import com.parkio.parking.domain.exception.ParkingException;
import com.parkio.parking.testsupport.PostgisTestImages;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.locks.LockSupport;
import java.util.function.Supplier;
import org.assertj.core.api.ThrowableAssert.ThrowingCallable;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.dao.OptimisticLockingFailureException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

/**
 * A spot's owner withdraws it while somebody claims it, or while its photo check answers, in two real
 * transactions: the spot's row lock puts them one after the other, exactly one of them wins, and the other one
 * is told what happened.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest
class SpotWithdrawalRacePostgresIT {

    @Container
    static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>(PostgisTestImages.dockerImageName())
            .withDatabaseName("parkio_withdrawal_race_it")
            .withUsername("parkio")
            .withPassword("parkio");

    @Autowired ParkingApplicationService parking;
    @Autowired ParkingSpotRepository spots;
    @Autowired JdbcTemplate jdbc;
    @Autowired PlatformTransactionManager transactionManager;

    @DynamicPropertySource
    static void properties(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        registry.add("spring.datasource.username", POSTGRES::getUsername);
        registry.add("spring.datasource.password", POSTGRES::getPassword);
        registry.add("spring.datasource.driver-class-name", POSTGRES::getDriverClassName);
        registry.add("spring.jpa.hibernate.ddl-auto", () -> "validate");
        registry.add("spring.flyway.enabled", () -> "true");
        registry.add("parkio.kafka.provision-topics", () -> "false");
        registry.add("parkio.kafka.relay.enabled", () -> "false");
        registry.add("parkio.kafka.moderation-consumer.enabled", () -> "false");
        registry.add("parkio.kafka.ai-validation-consumer.enabled", () -> "false");
        registry.add("parkio.lifecycle.parking-expiry.enabled", () -> "false");
        registry.add("parkio.lifecycle.moderation-timeout.enabled", () -> "false");
    }

    @Test
    void aWithdrawalThatArrivesDuringAClaimIsToldThatTheSpotIsTaken() throws Exception {
        UUID owner = UUID.randomUUID();
        UUID driver = UUID.randomUUID();
        UUID spot = spot(owner, ParkingSpotStatus.ACTIVE);

        CompletableFuture<ParkingSpot> withdrawal = whileOpen(
                () -> parking.claimSpotWithRecord(spot, driver),
                () -> parking.withdrawSpot(spot, owner));

        assertRefused(() -> withdrawal.get(30, TimeUnit.SECONDS), ParkingErrorCode.SPOT_NOT_WITHDRAWABLE);
        assertThat(spots.findById(spot).orElseThrow().status()).isEqualTo(ParkingSpotStatus.FILLED);
        assertThat(spots.findById(spot).orElseThrow().endReason()).isNull();
        assertThat(historyReasons(spot)).containsExactly("CLAIMED");
        assertThat(eventTypes(spot)).containsExactly("ParkingSpotClaimed");
    }

    @Test
    void aClaimThatArrivesDuringAWithdrawalFindsNoSpot() throws Exception {
        UUID owner = UUID.randomUUID();
        UUID driver = UUID.randomUUID();
        UUID spot = spot(owner, ParkingSpotStatus.ACTIVE);

        CompletableFuture<SpotView> claim = whileOpen(
                () -> parking.withdrawSpot(spot, owner),
                () -> parking.claimSpotWithRecord(spot, driver));

        assertRefused(() -> claim.get(30, TimeUnit.SECONDS), ParkingErrorCode.SPOT_NOT_FOUND);
        assertWithdrawn(spot);
        assertThat(records(driver)).isZero();
    }

    /** Without a pause between them: whichever comes first, one wins and nothing of the other one is stored. */
    @Test
    void ofAClaimAndAWithdrawalAtTheSameMomentExactlyOneWins() throws Exception {
        for (int round = 0; round < 20; round++) {
            UUID owner = UUID.randomUUID();
            UUID driver = UUID.randomUUID();
            UUID spot = spot(owner, ParkingSpotStatus.ACTIVE);
            CyclicBarrier start = new CyclicBarrier(2);
            CompletableFuture<ParkingErrorCode> claim =
                    refusalOf(start, () -> parking.claimSpotWithRecord(spot, driver));
            CompletableFuture<ParkingErrorCode> withdrawal =
                    refusalOf(start, () -> parking.withdrawSpot(spot, owner));

            ParkingErrorCode claimRefusal = claim.get(30, TimeUnit.SECONDS);
            ParkingErrorCode withdrawalRefusal = withdrawal.get(30, TimeUnit.SECONDS);

            if (claimRefusal == null) {
                assertThat(withdrawalRefusal).isEqualTo(ParkingErrorCode.SPOT_NOT_WITHDRAWABLE);
                assertThat(historyReasons(spot)).containsExactly("CLAIMED");
                assertThat(records(driver)).isEqualTo(1);
            } else {
                assertThat(claimRefusal).isEqualTo(ParkingErrorCode.SPOT_NOT_FOUND);
                assertThat(withdrawalRefusal).isNull();
                assertWithdrawn(spot);
                assertThat(records(driver)).isZero();
            }
        }
    }

    /** The photo check read the spot as pending before the withdrawal was stored; its result is delivered again. */
    @Test
    void aPhotoCheckThatAnswersDuringAWithdrawalNeverPublishesTheSpot() throws Exception {
        UUID owner = UUID.randomUUID();
        UUID spot = spot(owner, ParkingSpotStatus.PENDING_VALIDATION);
        Supplier<AiValidationApplyOutcome> passed = () -> parking.applyAiValidationResult(
                spot, "PASSED", List.of(), UUID.randomUUID(), Instant.now());

        CompletableFuture<AiValidationApplyOutcome> verdict = whileOpen(() -> parking.withdrawSpot(spot, owner), passed);

        assertThatThrownBy(() -> verdict.get(30, TimeUnit.SECONDS))
                .cause().isInstanceOf(OptimisticLockingFailureException.class);
        assertThat(passed.get().kind()).isEqualTo(AiValidationApplyOutcome.Kind.NO_CHANGE);
        assertWithdrawn(spot);
        assertThat(spots.findById(spot).orElseThrow().activatedAt()).isNull();
    }

    /** The other way round the spot is published first and withdrawn at once. */
    @Test
    void aWithdrawalThatArrivesWhileTheSpotIsPublishedStillEndsIt() throws Exception {
        UUID owner = UUID.randomUUID();
        UUID spot = spot(owner, ParkingSpotStatus.PENDING_VALIDATION);

        CompletableFuture<ParkingSpot> withdrawal = whileOpen(
                () -> parking.applyAiValidationResult(spot, "PASSED", List.of(), UUID.randomUUID(), Instant.now()),
                () -> parking.withdrawSpot(spot, owner));

        assertThat(withdrawal.get(30, TimeUnit.SECONDS).activatedAt()).isNotNull();
        assertThat(spots.findById(spot).orElseThrow().endReason()).isEqualTo(SpotEndReason.WITHDRAWN_BY_OWNER);
        assertThat(eventTypes(spot)).containsExactly("ParkingSpotActivated", "ParkingSpotExpired");
    }

    /**
     * Runs {@code first} in a transaction that stays open until {@code second}, started meanwhile, waits for the
     * spot's row; then the first one commits. The answer is that of the second one.
     */
    private <T> CompletableFuture<T> whileOpen(Runnable first, Supplier<T> second) throws Exception {
        CountDownLatch firstDone = new CountDownLatch(1);
        CountDownLatch secondWaits = new CountDownLatch(1);
        CompletableFuture<Void> firstRequest = CompletableFuture.runAsync(() ->
                new TransactionTemplate(transactionManager).executeWithoutResult(tx -> {
                    first.run();
                    tx.flush();
                    firstDone.countDown();
                    await(secondWaits);
                }));
        try {
            assertThat(firstDone.await(30, TimeUnit.SECONDS)).isTrue();
            CompletableFuture<T> secondRequest = CompletableFuture.supplyAsync(second);
            awaitRequestWaitingForTheSpot();
            assertThat(secondRequest).isNotDone();
            return secondRequest;
        } finally {
            secondWaits.countDown();
            firstRequest.get(30, TimeUnit.SECONDS);
        }
    }

    /** On any table of the spot: a photo check waits at its history row, whose foreign key needs the locked spot. */
    private void awaitRequestWaitingForTheSpot() {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(20);
        while (jdbc.queryForObject("""
                SELECT count(*) FROM pg_stat_activity
                WHERE datname = current_database() AND wait_event_type = 'Lock' AND query ILIKE '%parking_spot%'
                """, Integer.class) == 0) {
            assertThat(System.nanoTime() - deadline).as("the second request does not wait for the first").isNegative();
            LockSupport.parkNanos(TimeUnit.MILLISECONDS.toNanos(20));
        }
    }

    /** The code the request is refused with, or null when it succeeds. */
    private static CompletableFuture<ParkingErrorCode> refusalOf(CyclicBarrier start, Runnable request) {
        return CompletableFuture.supplyAsync(() -> {
            try {
                start.await(30, TimeUnit.SECONDS);
                request.run();
                return null;
            } catch (ParkingException refusal) {
                return refusal.errorCode();
            } catch (Exception e) {
                throw new IllegalStateException(e);
            }
        });
    }

    private static void assertRefused(ThrowingCallable answer, ParkingErrorCode code) {
        assertThatThrownBy(answer).cause().isInstanceOfSatisfying(ParkingException.class,
                refusal -> assertThat(refusal.errorCode()).isEqualTo(code));
    }

    private void assertWithdrawn(UUID spot) {
        ParkingSpot stored = spots.findById(spot).orElseThrow();
        assertThat(stored.status()).isEqualTo(ParkingSpotStatus.EXPIRED);
        assertThat(stored.endReason()).isEqualTo(SpotEndReason.WITHDRAWN_BY_OWNER);
        assertThat(historyReasons(spot)).containsExactly("WITHDRAWN_BY_OWNER");
        assertThat(eventTypes(spot)).containsExactly("ParkingSpotExpired");
    }

    private List<String> historyReasons(UUID spot) {
        return jdbc.queryForList(
                "SELECT reason FROM parking_spot_status_history WHERE spot_id = ? ORDER BY created_at",
                String.class, spot);
    }

    private List<String> eventTypes(UUID spot) {
        return jdbc.queryForList("SELECT event_type FROM outbox_events WHERE aggregate_id = ? ORDER BY occurred_at",
                String.class, spot);
    }

    private int records(UUID user) {
        return jdbc.queryForObject("SELECT count(*) FROM parking_sessions WHERE user_id = ?", Integer.class, user);
    }

    private UUID spot(UUID owner, ParkingSpotStatus status) {
        Instant now = Instant.now();
        boolean pending = status.isPendingModeration();
        return spots.save(new ParkingSpot(UUID.randomUUID(), owner, UUID.randomUUID(),
                41.0082, 28.9784, null, null, false, Set.of(VehicleType.SEDAN), ParkingContext.STREET_PARKING,
                LegalStatus.LEGAL, Set.of(), status, 1.0, 0, 0,
                pending ? null : now.plus(Duration.ofMinutes(10)), now.minusSeconds(60), now.minusSeconds(60), null,
                pending ? null : now.minusSeconds(60), now.plus(Duration.ofHours(24)), 0,
                pending ? null : now.minusSeconds(60), null, null)).id();
    }

    private static void await(CountDownLatch latch) {
        try {
            assertThat(latch.await(30, TimeUnit.SECONDS)).isTrue();
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException(e);
        }
    }
}
