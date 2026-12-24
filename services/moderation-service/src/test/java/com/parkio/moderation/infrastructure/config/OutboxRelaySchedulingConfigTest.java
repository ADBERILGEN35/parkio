package com.parkio.moderation.infrastructure.config;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.timeout;
import static org.mockito.Mockito.verify;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.moderation.infrastructure.messaging.ModerationOutboxRelay;
import com.parkio.moderation.infrastructure.persistence.jpa.OutboxEventJpaRepository;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.springframework.boot.autoconfigure.AutoConfigurations;
import org.springframework.boot.autoconfigure.task.TaskSchedulingAutoConfiguration;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Import;
import org.springframework.kafka.core.KafkaTemplate;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.scheduling.annotation.Scheduled;

class OutboxRelaySchedulingConfigTest {

    private static final CountDownLatch JOB_STARTED = new CountDownLatch(1);
    private static final CountDownLatch JOB_MAY_END = new CountDownLatch(1);

    @Test
    void theRelayKeepsPollingWhileAnotherJobHoldsTheSharedSchedulerThread() {
        new ApplicationContextRunner()
                .withConfiguration(AutoConfigurations.of(TaskSchedulingAutoConfiguration.class))
                .withUserConfiguration(RelayBesideALongJob.class)
                .withPropertyValues("parkio.kafka.relay.poll-interval-ms=20")
                .run(context -> {
                    OutboxEventJpaRepository outbox = context.getBean(OutboxEventJpaRepository.class);
                    try {
                        assertThat(JOB_STARTED.await(10, TimeUnit.SECONDS)).isTrue();
                        clearInvocations(outbox);

                        verify(outbox, timeout(5_000).atLeastOnce()).findUnpublishedBatchForUpdate(anyInt());
                    } finally {
                        JOB_MAY_END.countDown();
                    }
                });
    }

    @Configuration(proxyBeanMethods = false)
    @EnableScheduling
    @Import(OutboxRelaySchedulingConfig.class)
    static class RelayBesideALongJob {

        @Bean
        OutboxEventJpaRepository outbox() {
            return mock(OutboxEventJpaRepository.class);
        }

        @Bean
        @SuppressWarnings("unchecked")
        ModerationOutboxRelay relay(OutboxEventJpaRepository outbox) {
            return new ModerationOutboxRelay(outbox, mock(KafkaTemplate.class), new ObjectMapper(),
                    new SimpleMeterRegistry(), 100, 10_000L, 10, 900_000L);
        }

        /** A job on the default scheduler that reads for a long time, like the spot-notes retention. */
        @Scheduled(fixedDelay = 3_600_000)
        void longJob() throws InterruptedException {
            JOB_STARTED.countDown();
            JOB_MAY_END.await();
        }
    }
}
