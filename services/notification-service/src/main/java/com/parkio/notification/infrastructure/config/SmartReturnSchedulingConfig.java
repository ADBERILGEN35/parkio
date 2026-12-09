package com.parkio.notification.infrastructure.config;

import java.time.Duration;
import org.springframework.boot.task.ThreadPoolTaskSchedulerBuilder;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.DependsOn;
import org.springframework.scheduling.concurrent.ThreadPoolTaskScheduler;

/**
 * The scheduler of the Smart Return jobs. Each of their runs makes HTTP calls to user-service and parking-service, one
 * after another, so a slow peer stretches a run to many times the read timeout. On Spring Boot's default scheduler,
 * which the outbox relay and the retention cleanup use, every other job waited that long: no notification events and
 * no erasure acknowledgements left the service.
 *
 * <p>One thread: the morning prompts and the return checks may wait for each other, but never for the relay or the
 * relay for them. Like the push delivery scheduler, the bean is not a default candidate, so only the jobs that name
 * it run on it, and it is destroyed before the JPA EntityManagerFactory, so a run interrupted at shutdown can still
 * commit.
 */
@Configuration(proxyBeanMethods = false)
public class SmartReturnSchedulingConfig {

    /** The bean name that the Smart Return jobs pass to {@code @Scheduled(scheduler = ...)}. */
    public static final String SMART_RETURN_SCHEDULER = "smartReturnTaskScheduler";

    static final int POOL_SIZE = 1;

    static final String THREAD_NAME_PREFIX = "smart-return-";

    static final Duration SHUTDOWN_COMMIT_WAIT = Duration.ofSeconds(5);

    @Bean(name = SMART_RETURN_SCHEDULER, defaultCandidate = false)
    @DependsOn("entityManagerFactory")
    public ThreadPoolTaskScheduler smartReturnTaskScheduler(ThreadPoolTaskSchedulerBuilder builder) {
        return builder.poolSize(POOL_SIZE)
                .threadNamePrefix(THREAD_NAME_PREFIX)
                .awaitTermination(false)
                .awaitTerminationPeriod(SHUTDOWN_COMMIT_WAIT)
                .build();
    }
}
