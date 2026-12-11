package com.parkio.parking.infrastructure.config;

import org.springframework.boot.task.ThreadPoolTaskSchedulerBuilder;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.scheduling.concurrent.ThreadPoolTaskScheduler;

/**
 * The scheduler of the outbox relay. Jobs that name no scheduler share Spring Boot's default one
 * ({@code spring.task.scheduling.pool.size} threads, three in application.yml): while they all run or
 * wait for a lock, no other job on it starts. The photo check of a new spot and every notification
 * begin with a relayed event, so the relay does not wait behind those jobs.
 *
 * <p>The bean is not a default candidate, for the reason {@link MunicipalSyncSchedulingConfig} gives.
 */
@Configuration(proxyBeanMethods = false)
public class OutboxRelaySchedulingConfig {

    /** The bean name that the relay passes to {@code @Scheduled(scheduler = ...)}. */
    public static final String OUTBOX_RELAY_SCHEDULER = "outboxRelayTaskScheduler";

    @Bean(name = OUTBOX_RELAY_SCHEDULER, defaultCandidate = false)
    public ThreadPoolTaskScheduler outboxRelayTaskScheduler(ThreadPoolTaskSchedulerBuilder builder) {
        return builder.poolSize(1).threadNamePrefix("outbox-relay-").build();
    }
}
