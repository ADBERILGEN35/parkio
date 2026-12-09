package com.parkio.notification.infrastructure.smartreturn;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.Mockito.RETURNS_DEFAULTS;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.parkio.notification.infrastructure.persistence.jpa.OutboxEventJpaRepository;
import java.time.Duration;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.config.ScheduledTask;
import org.springframework.scheduling.config.ScheduledTaskHolder;
import org.springframework.test.context.bean.override.convention.TestBean;

/**
 * A Smart Return call that user-service does not answer must not hold up the outbox relay or the retention cleanup.
 * Here the first return-check claim blocks until the test releases it, like a peer that accepted the connection and
 * never answers. While it is blocked, the relay and the retention cleanup must keep their cadence. The real job beans
 * and the production scheduling configuration run; only their collaborators are replaced.
 */
@SpringBootTest(properties = {
        "parkio.kafka.relay.enabled=true",
        "parkio.kafka.relay.poll-interval-ms=20",
        "parkio.lifecycle.retention.outbox-enabled=true",
        "parkio.lifecycle.retention.fixed-delay-ms=20",
        "parkio.smart-return.enabled=true",
        "parkio.smart-return.scheduler.enabled=true",
        "parkio.smart-return.scheduler.return-check-fixed-delay-ms=50",
        "parkio.smart-return.scheduler.morning-prompt-cron=-"
})
class SmartReturnSchedulerIsolationTest {

    private static final Duration WAIT = Duration.ofSeconds(10);

    private static final CountDownLatch CLAIM_STALLED = new CountDownLatch(1);
    private static final CountDownLatch RELEASE_CLAIM = new CountDownLatch(1);
    private static final Probe RETURN_CHECK = new Probe();
    private static final Probe RELAY_POLL = new Probe();
    private static final Probe RETENTION = new Probe();

    @TestBean
    OutboxEventJpaRepository outboxEventJpaRepository;

    @TestBean
    JdbcTemplate jdbcTemplate;

    @TestBean
    SmartReturnUserClient smartReturnUserClient;

    @Autowired
    ScheduledTaskHolder scheduledTasks;

    static OutboxEventJpaRepository outboxEventJpaRepository() {
        OutboxEventJpaRepository outbox = mock(OutboxEventJpaRepository.class);
        when(outbox.findUnpublishedBatchForUpdate(anyInt())).thenAnswer(invocation -> {
            RELAY_POLL.record();
            return List.of();
        });
        return outbox;
    }

    static JdbcTemplate jdbcTemplate() {
        return mock(JdbcTemplate.class, invocation -> {
            Object[] arguments = invocation.getArguments();
            if ("update".equals(invocation.getMethod().getName()) && arguments.length > 0
                    && arguments[0] instanceof String sql && sql.contains("DELETE FROM outbox_events")) {
                RETENTION.record();
            }
            return RETURNS_DEFAULTS.answer(invocation);
        });
    }

    /** The first claim stalls until released; later claims find no due work. */
    static SmartReturnUserClient smartReturnUserClient() {
        SmartReturnUserClient users = mock(SmartReturnUserClient.class);
        when(users.claimDueReturnChecks(any(), anyInt())).thenAnswer(invocation -> {
            RETURN_CHECK.record();
            if (CLAIM_STALLED.getCount() > 0) {
                CLAIM_STALLED.countDown();
                RELEASE_CLAIM.await(3 * WAIT.toMillis(), TimeUnit.MILLISECONDS);
            }
            return List.of();
        });
        return users;
    }

    @Test
    void aStalledSmartReturnCallDelaysNeitherTheOutboxRelayNorTheRetentionCleanup() throws Exception {
        assertThat(CLAIM_STALLED.await(WAIT.toMillis(), TimeUnit.MILLISECONDS))
                .as("the return-check tick started a claim and stalled").isTrue();
        try {
            int relayPolls = RELAY_POLL.calls();
            int retentionRuns = RETENTION.calls();
            awaitCalls(RELAY_POLL, relayPolls + 5, "outbox relay polls while the Smart Return claim is stalled");
            awaitCalls(RETENTION, retentionRuns + 3, "retention runs while the Smart Return claim is stalled");
            assertThat(RETURN_CHECK.calls()).as("return-check claims while the first one is stalled").isEqualTo(1);
        } finally {
            RELEASE_CLAIM.countDown();
        }
        awaitCalls(RETURN_CHECK, 3, "return-check claims after the stall ends");

        assertThat(RETURN_CHECK.threads()).as("Smart Return threads").allMatch(name -> name.startsWith("smart-return-"));
        assertThat(RELAY_POLL.threads()).as("outbox relay threads").allMatch(name -> name.startsWith("scheduling-"));
    }

    @AfterEach
    void cancelTheSchedules() {
        RELEASE_CLAIM.countDown();
        scheduledTasks.getScheduledTasks().forEach(ScheduledTask::cancel);
    }

    private static void awaitCalls(Probe probe, int atLeast, String description) throws InterruptedException {
        long deadline = System.nanoTime() + WAIT.toNanos();
        while (probe.calls() < atLeast && System.nanoTime() - deadline < 0) {
            Thread.sleep(10);
        }
        assertThat(probe.calls()).as(description).isGreaterThanOrEqualTo(atLeast);
    }

    private static final class Probe {
        private final AtomicInteger calls = new AtomicInteger();
        private final Set<String> threads = ConcurrentHashMap.newKeySet();

        void record() {
            calls.incrementAndGet();
            threads.add(Thread.currentThread().getName());
        }

        int calls() {
            return calls.get();
        }

        Set<String> threads() {
            return Set.copyOf(threads);
        }
    }
}
