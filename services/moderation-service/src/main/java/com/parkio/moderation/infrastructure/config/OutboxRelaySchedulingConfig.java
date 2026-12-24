package com.parkio.moderation.infrastructure.config;

import org.springframework.boot.task.ThreadPoolTaskSchedulerBuilder;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.scheduling.concurrent.ThreadPoolTaskScheduler;

/**
 * The scheduler of the outbox relay. Every other {@code @Scheduled} job shares Spring Boot's default
 * scheduler, which has one thread here. The spot-notes retention and the erasure backfill read whole tables
 * on it several times a day, also in their dry runs; an approval, a rejection or a suspension decided
 * meanwhile must not wait for them.
 *
 * <p>The bean is not a default candidate. Only the relay, which names it, runs on it, and Spring Boot still
 * creates its default scheduler, because its bean conditions ignore beans that are not default candidates.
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
