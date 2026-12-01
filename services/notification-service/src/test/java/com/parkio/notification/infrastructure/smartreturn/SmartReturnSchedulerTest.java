package com.parkio.notification.infrastructure.smartreturn;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.parkio.notification.application.NotificationApplicationService;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

class SmartReturnSchedulerTest {

    private static final Instant NOW = Instant.parse("2026-06-06T12:00:00Z");

    private SmartReturnUserClient users;
    private SmartReturnParkingClient parking;
    private NotificationApplicationService notifications;
    private SmartReturnScheduler scheduler;

    @BeforeEach
    void setUp() {
        users = mock(SmartReturnUserClient.class);
        parking = mock(SmartReturnParkingClient.class);
        notifications = mock(NotificationApplicationService.class);
        scheduler = new SmartReturnScheduler(users, parking, notifications,
                Clock.fixed(NOW, ZoneOffset.UTC), new SimpleMeterRegistry(),
                true, true, "UTC", 100, 10);
    }

    @Test
    void morningPromptClaimsAndCreatesPromptOnce() {
        UUID user = UUID.randomUUID();
        when(users.claimDuePrompts(LocalDate.of(2026, 6, 6), 100))
                .thenReturn(List.of(new SmartReturnUserClient.PromptCandidate(user)));

        SmartReturnSchedulerTickSummary summary = scheduler.sendMorningPrompts();

        assertThat(summary.enabled()).isTrue();
        assertThat(summary.eligibleUsers()).isEqualTo(1);
        assertThat(summary.promptedUsers()).isEqualTo(1);
        assertThat(summary.notificationsCreated()).isEqualTo(1);
        verify(notifications).createSmartReturnPrompt(user);
    }

    @Test
    void morningPromptWithNoClaimedCandidatesSendsNothing() {
        when(users.claimDuePrompts(LocalDate.of(2026, 6, 6), 100)).thenReturn(List.of());

        SmartReturnSchedulerTickSummary summary = scheduler.sendMorningPrompts();

        assertThat(summary.enabled()).isTrue();
        assertThat(summary.eligibleUsers()).isZero();
        assertThat(summary.notificationsCreated()).isZero();
        verify(notifications, never()).createSmartReturnPrompt(any());
    }

    /**
     * #732: one run claims batch after batch until one comes back short, so the 250 eligible users all get
     * the prompt with the default batch of 100, not the first 100 only.
     */
    @Test
    void morningPromptReachesEveryEligibleUserBeyondOneBatch() {
        List<UUID> eligible = eligibleUsers(250);

        SmartReturnSchedulerTickSummary summary = scheduler.sendMorningPrompts();

        assertThat(summary.eligibleUsers()).isEqualTo(250);
        assertThat(summary.notificationsCreated()).isEqualTo(250);
        for (UUID user : eligible) {
            verify(notifications, times(1)).createSmartReturnPrompt(user);
        }
        verify(users, times(3)).claimDuePrompts(LocalDate.of(2026, 6, 6), 100);
    }

    /** #732: user-service marks each claimed user for the day, so a repeated or retried run prompts no one twice. */
    @Test
    void aRepeatedOrRetriedRunPromptsNoUserTwiceOnTheSameDay() {
        List<UUID> eligible = eligibleUsers(5);
        SmartReturnScheduler smallBatches = scheduler(NOW, 2);

        smallBatches.sendMorningPrompts();
        smallBatches.sendMorningPrompts();
        smallBatches.sendMorningPrompts();

        for (UUID user : eligible) {
            verify(notifications, times(1)).createSmartReturnPrompt(user);
        }
        scheduler(NOW.plusSeconds(86_400), 2).sendMorningPrompts();
        for (UUID user : eligible) {
            verify(notifications, times(2)).createSmartReturnPrompt(user);
        }
    }

    /**
     * #732: the claimed users are marked for the day, so a prompt that fails must not drop the rest of
     * its batch. The run then claims no more, and the next one goes on.
     */
    @Test
    void aFailedPromptDoesNotDropTheRestOfItsClaimedBatch() {
        List<UUID> eligible = eligibleUsers(5);
        doThrow(new IllegalStateException("synthetic failure"))
                .when(notifications).createSmartReturnPrompt(eligible.get(0));
        SmartReturnScheduler smallBatches = scheduler(NOW, 2);

        SmartReturnSchedulerTickSummary first = smallBatches.sendMorningPrompts();

        assertThat(first.failures()).isEqualTo(1);
        assertThat(first.notificationsCreated()).isEqualTo(1);
        verify(notifications).createSmartReturnPrompt(eligible.get(1));
        verify(notifications, never()).createSmartReturnPrompt(eligible.get(2));

        smallBatches.sendMorningPrompts();

        for (UUID user : eligible) {
            verify(notifications, times(1)).createSmartReturnPrompt(user);
        }
    }

    /** #732: a run stops at its batch bound, counts it, and the next run goes on with the rest. */
    @Test
    void aRunStopsAtItsBatchBoundAndTheNextRunContinues() {
        List<UUID> eligible = eligibleUsers(5);
        SimpleMeterRegistry registry = new SimpleMeterRegistry();
        SmartReturnScheduler bounded = scheduler(NOW, 2, 2, registry);

        SmartReturnSchedulerTickSummary first = bounded.sendMorningPrompts();

        assertThat(first.notificationsCreated()).isEqualTo(4);
        assertThat(registry.counter("parkio.smart_return.morning_prompt_runs_capped_total").count()).isEqualTo(1.0);
        verify(notifications, never()).createSmartReturnPrompt(eligible.get(4));

        SmartReturnSchedulerTickSummary second = bounded.sendMorningPrompts();

        assertThat(second.notificationsCreated()).isEqualTo(1);
        assertThat(registry.counter("parkio.smart_return.morning_prompt_runs_capped_total").count()).isEqualTo(1.0);
        for (UUID user : eligible) {
            verify(notifications, times(1)).createSmartReturnPrompt(user);
        }
    }

    @Test
    void aBatchBoundBelowOneIsRefused() {
        assertThatThrownBy(() -> scheduler(NOW, 2, 0, new SimpleMeterRegistry()))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("morning-prompt-max-batches");
    }

    @Test
    void featureFlagOffPreventsSchedulerWork() {
        SmartReturnScheduler disabled = new SmartReturnScheduler(users, parking, notifications,
                Clock.fixed(NOW, ZoneOffset.UTC), new SimpleMeterRegistry(),
                false, true, "UTC", 100, 10);

        SmartReturnSchedulerTickSummary morningSummary = disabled.sendMorningPrompts();
        SmartReturnSchedulerTickSummary returnSummary = disabled.runReturnChecks();

        assertThat(morningSummary.enabled()).isFalse();
        assertThat(returnSummary.enabled()).isFalse();
        verify(users, never()).claimDuePrompts(LocalDate.of(2026, 6, 6), 100);
        verify(users, never()).claimDueReturnChecks(NOW, 100);
    }

    @Test
    void returnCheckWithNoSpotsCompletesWithoutNotification() {
        UUID user = UUID.randomUUID();
        SmartReturnUserClient.ReturnCheckCandidate candidate = candidate(user, false);
        when(users.claimDueReturnChecks(NOW, 100)).thenReturn(List.of(candidate));
        when(parking.searchNearby(user, 38.4237, 27.1428, 1000, 5)).thenReturn(List.of());

        SmartReturnSchedulerTickSummary summary = scheduler.runReturnChecks();

        assertThat(summary.enabled()).isTrue();
        assertThat(summary.eligibleUsers()).isEqualTo(1);
        assertThat(summary.returnChecksClaimed()).isEqualTo(1);
        assertThat(summary.noSpots()).isEqualTo(1);
        assertThat(summary.notificationsCreated()).isZero();
        verify(notifications, never()).createSmartReturnParkingAvailable(user, "Konak");
        verify(users).completeReturnCheck(user, false, NOW);
    }

    @Test
    void returnCheckUsesExpectedReturnAtMinusLeadMinutesClaimFromUserService() {
        when(users.claimDueReturnChecks(NOW, 100)).thenReturn(List.of());

        scheduler.runReturnChecks();

        verify(users).claimDueReturnChecks(NOW, 100);
        verifyNoAvailabilityNotification();
    }

    @Test
    void returnCheckWithRealSpotCreatesNotificationAndCompletesSent() {
        UUID user = UUID.randomUUID();
        SmartReturnUserClient.ReturnCheckCandidate candidate = candidate(user, true);
        when(users.claimDueReturnChecks(NOW, 100)).thenReturn(List.of(candidate));
        when(parking.searchNearby(user, 38.4237, 27.1428, 1000, 5))
                .thenReturn(List.of(new SmartReturnParkingClient.NearbySpot(
                        UUID.randomUUID(), "Konak", "AVAILABLE", NOW.plusSeconds(900))));

        SmartReturnSchedulerTickSummary summary = scheduler.runReturnChecks();

        assertThat(summary.enabled()).isTrue();
        assertThat(summary.eligibleUsers()).isEqualTo(1);
        assertThat(summary.returnChecksClaimed()).isEqualTo(1);
        assertThat(summary.claimRetries()).isEqualTo(1);
        assertThat(summary.noSpots()).isZero();
        assertThat(summary.notificationsCreated()).isEqualTo(1);
        verify(notifications).createSmartReturnParkingAvailable(user, "Konak");
        verify(users).completeReturnCheck(user, true, NOW);
    }

    private void verifyNoAvailabilityNotification() {
        verify(notifications, never()).createSmartReturnParkingAvailable(any(), any());
    }

    @Test
    void returnCheckProcessesEachClaimedCandidateOnce() {
        UUID user = UUID.randomUUID();
        SmartReturnUserClient.ReturnCheckCandidate candidate = candidate(user, false);
        when(users.claimDueReturnChecks(NOW, 100)).thenReturn(List.of(candidate), List.of());
        when(parking.searchNearby(user, 38.4237, 27.1428, 1000, 5))
                .thenReturn(List.of(new SmartReturnParkingClient.NearbySpot(
                        UUID.randomUUID(), "Konak", "AVAILABLE", NOW.plusSeconds(900))));

        scheduler.runReturnChecks();
        scheduler.runReturnChecks();

        verify(notifications, times(1)).createSmartReturnParkingAvailable(user, "Konak");
        verify(users, times(1)).completeReturnCheck(user, true, NOW);
    }

    private SmartReturnScheduler scheduler(Instant now, int batchSize) {
        return scheduler(now, batchSize, 10, new SimpleMeterRegistry());
    }

    private SmartReturnScheduler scheduler(Instant now, int batchSize, int maxBatches, MeterRegistry registry) {
        return new SmartReturnScheduler(users, parking, notifications,
                Clock.fixed(now, ZoneOffset.UTC), registry,
                true, true, "UTC", batchSize, maxBatches);
    }

    /**
     * Eligible users behind user-service's claim: each claim returns up to {@code limit} users not yet
     * prompted on that day, in a fixed order, and marks them for the day.
     */
    private List<UUID> eligibleUsers(int count) {
        Map<UUID, LocalDate> promptedOn = new LinkedHashMap<>();
        for (int n = 1; n <= count; n++) {
            promptedOn.put(UUID.fromString("00000000-0000-4000-8000-%012d".formatted(n)), null);
        }
        when(users.claimDuePrompts(any(LocalDate.class), anyInt())).thenAnswer(invocation -> {
            LocalDate day = invocation.getArgument(0);
            int limit = invocation.getArgument(1);
            List<SmartReturnUserClient.PromptCandidate> claimed = new ArrayList<>();
            for (Map.Entry<UUID, LocalDate> user : promptedOn.entrySet()) {
                if (claimed.size() == limit) {
                    break;
                }
                if (!day.equals(user.getValue())) {
                    user.setValue(day);
                    claimed.add(new SmartReturnUserClient.PromptCandidate(user.getKey()));
                }
            }
            return claimed;
        });
        return List.copyOf(promptedOn.keySet());
    }

    private static SmartReturnUserClient.ReturnCheckCandidate candidate(UUID user, boolean claimRetried) {
        return new SmartReturnUserClient.ReturnCheckCandidate(
                user, 38.4237, 27.1428, "Saved home area", 1000, NOW.plusSeconds(900), claimRetried);
    }
}
