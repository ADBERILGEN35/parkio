package com.parkio.media.application;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.catchThrowableOfType;

import com.parkio.media.application.UploadGate.Admission;
import com.parkio.media.application.UploadGate.Refusal;
import com.parkio.media.application.UploadGate.RefusedException;
import com.parkio.media.domain.exception.MediaErrorCode;
import java.time.Duration;
import java.time.Instant;
import java.time.InstantSource;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletionService;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.ExecutorCompletionService;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;

/** Who is let into the upload slots; the wait for a slot itself is {@link UploadSlotsTest}'s. */
@Timeout(20)
class UploadGateTest {

    /** Longer than any test here may take: whoever is refused before it was not queued. */
    private static final Duration LONG_WAIT = Duration.ofMinutes(5);
    private static final Duration NO_WAIT = Duration.ZERO;

    private final MutableClock clock = new MutableClock(Instant.parse("2026-12-24T10:00:00Z"));
    private final UUID account = UUID.randomUUID();
    private final UUID other = UUID.randomUUID();

    @Test
    void anAccountHasOneUploadAtATimeAndLeavesTheOtherSlotToOthers() {
        UploadGate gate = gate(2, LONG_WAIT, 30);
        Admission first = gate.admit(account);

        RefusedException refused = refusal(gate, account);

        assertThat(refused.refusal()).isEqualTo(Refusal.ALREADY_UPLOADING);
        assertThat(refused.errorCode()).isEqualTo(MediaErrorCode.SERVICE_UNAVAILABLE);
        gate.admit(other).close();
        first.close();
        gate.admit(account).close();
    }

    @Test
    void anAccountWaitsForASlotOnlyOnce() throws Exception {
        UploadGate gate = gate(1, LONG_WAIT, 30);
        Admission running = gate.admit(other);
        ExecutorService clients = Executors.newFixedThreadPool(2);
        try {
            CompletionService<Admission> answers = new ExecutorCompletionService<>(clients);
            answers.submit(() -> gate.admit(account));
            answers.submit(() -> gate.admit(account));

            // Whichever of the two came second; the other one is in the queue.
            Future<Admission> refused = answers.poll(10, TimeUnit.SECONDS);
            assertThat(refused).as("one of the two is answered while the slot is taken").isNotNull();
            assertThatThrownBy(refused::get).cause().isInstanceOfSatisfying(RefusedException.class,
                    cause -> assertThat(cause.refusal()).isEqualTo(Refusal.ALREADY_UPLOADING));
            assertThat(answers.poll()).as("the other one waits").isNull();

            running.close();
            answers.poll(10, TimeUnit.SECONDS).get().close();
        } finally {
            clients.shutdownNow();
        }
    }

    @Test
    void ofManyUploadsOfOneAccountAtTheSameMomentOneIsLetIn() throws Exception {
        int requests = 16;
        ExecutorService clients = Executors.newFixedThreadPool(requests);
        try {
            for (int round = 0; round < 200; round++) {
                UploadGate gate = gate(2, LONG_WAIT, 30);
                CyclicBarrier start = new CyclicBarrier(requests);
                List<Future<Boolean>> answers = new ArrayList<>();
                for (int i = 0; i < requests; i++) {
                    answers.add(clients.submit(() -> {
                        start.await();
                        try {
                            gate.admit(account);
                            return true;
                        } catch (RefusedException refused) {
                            return false;
                        }
                    }));
                }
                int letIn = 0;
                for (Future<Boolean> answer : answers) {
                    letIn += answer.get(10, TimeUnit.SECONDS) ? 1 : 0;
                }
                assertThat(letIn).as("round %d", round).isEqualTo(1);
            }
        } finally {
            clients.shutdownNow();
        }
    }

    @Test
    void anUploadThatFoundNoSlotGivesItsPlaceBackAndDoesNotCount() {
        UploadGate gate = gate(1, NO_WAIT, 1);
        Admission running = gate.admit(other);

        assertThat(refusal(gate, account).refusal()).isEqualTo(Refusal.NO_SLOT);
        assertThat(refusal(gate, account).refusal()).isEqualTo(Refusal.NO_SLOT);

        running.close();
        gate.admit(account).close();
    }

    @Test
    void anUploadInterruptedWhileItWaitsGivesItsPlaceBack() {
        UploadGate gate = gate(1, LONG_WAIT, 30);
        Admission running = gate.admit(other);
        Thread.currentThread().interrupt();

        assertThat(refusal(gate, account).refusal()).isEqualTo(Refusal.NO_SLOT);

        assertThat(Thread.interrupted()).as("the interrupt is kept for the caller").isTrue();
        running.close();
        gate.admit(account).close();
    }

    @Test
    void anUploadWhoseAttemptCannotBeCountedGivesItsSlotAndItsPlaceBack() {
        AtomicBoolean memoryIsFull = new AtomicBoolean(true);
        InstantSource failsOnce = () -> {
            if (memoryIsFull.getAndSet(false)) {
                throw new OutOfMemoryError("synthetic");
            }
            return clock.instant();
        };
        UploadGate gate = new UploadGate(new UploadSlots(1, NO_WAIT), 30, failsOnce.withZone(ZoneOffset.UTC));

        assertThatThrownBy(() -> gate.admit(account)).isInstanceOf(OutOfMemoryError.class);

        gate.admit(other).close();
        gate.admit(account).close();
    }

    @Test
    void theAttemptPastTheHourlyLimitIsRefusedUntilTheOldestIsAnHourOld() {
        UploadGate gate = gate(1, NO_WAIT, 3);
        for (int minutes : new int[] {0, 10, 10}) {
            clock.advance(Duration.ofMinutes(minutes));
            gate.admit(account).close();
        }
        clock.advance(Duration.ofMinutes(15));

        RefusedException refused = refusal(gate, account);

        assertThat(refused.refusal()).isEqualTo(Refusal.HOURLY_LIMIT);
        assertThat(refused.errorCode()).isEqualTo(MediaErrorCode.RATE_LIMITED);
        assertThat(refused.retryAfter()).contains(Duration.ofMinutes(25));
        gate.admit(other).close();

        clock.advance(Duration.ofMinutes(25));
        gate.admit(account).close();
        assertThat(refusal(gate, account).retryAfter()).as("until the second one is an hour old")
                .contains(Duration.ofMinutes(10));
    }

    @Test
    void anAccountAtItsLimitIsRefusedWithoutWaitingForASlot() {
        UploadGate gate = gate(1, LONG_WAIT, 1);
        gate.admit(account).close();
        Admission running = gate.admit(other);

        assertThat(refusal(gate, account).refusal()).isEqualTo(Refusal.HOURLY_LIMIT);

        running.close();
    }

    @Test
    void theAttemptsOfAccountsThatStayAwayAreForgottenAfterAnHour() {
        UploadGate gate = gate(1, NO_WAIT, 30);
        for (int i = 0; i < 50; i++) {
            gate.admit(UUID.randomUUID()).close();
        }
        clock.advance(Duration.ofMinutes(59));
        gate.admit(account).close();
        assertThat(gate.accountsOnRecord()).isEqualTo(51);

        clock.advance(Duration.ofMinutes(1));
        gate.admit(account).close();

        assertThat(gate.accountsOnRecord()).isEqualTo(1);
    }

    @Test
    void zeroSwitchesTheHourlyLimitOffAndKeepsNoRecord() {
        UploadGate gate = gate(1, NO_WAIT, 0);
        for (int i = 0; i < 100; i++) {
            gate.admit(account).close();
        }

        assertThat(gate.accountsOnRecord()).isZero();
        assertThatThrownBy(() -> gate(1, NO_WAIT, -1)).isInstanceOf(IllegalArgumentException.class);
    }

    private UploadGate gate(int slots, Duration maxWait, int hourlyAttempts) {
        return new UploadGate(new UploadSlots(slots, maxWait), hourlyAttempts, clock);
    }

    private static RefusedException refusal(UploadGate gate, UUID accountId) {
        RefusedException refused = catchThrowableOfType(RefusedException.class, () -> gate.admit(accountId));
        assertThat(refused).as("refused").isNotNull();
        return refused;
    }
}
