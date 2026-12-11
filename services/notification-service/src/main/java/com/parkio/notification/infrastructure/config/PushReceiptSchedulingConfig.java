package com.parkio.notification.infrastructure.config;

import org.springframework.boot.task.ThreadPoolTaskSchedulerBuilder;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.DependsOn;
import org.springframework.scheduling.concurrent.ThreadPoolTaskScheduler;

/**
 * The scheduler of the Expo push receipt job (NOTIF-05). A run asks Expo for up to a batch of receipts in one HTTP
 * call, so a slow Expo stretches it to the read timeout. On the push delivery scheduler the delivery tick waited that
 * long (#641 keeps that scheduler to the delivery worker alone); on Spring Boot's default scheduler the outbox relay
 * and the retention cleanup would.
 *
 * <p>One thread: the job never overlaps itself, because its fixed delay counts from the end of the previous run. Like
 * the push delivery scheduler, the bean is not a default candidate, so only the job that names it runs on it, and it
 * is destroyed, its run interrupted, before the JPA EntityManagerFactory.
 *
 * <p>Unlike the push delivery and Smart Return schedulers, it does not wait for a run at shutdown (review of #987).
 * A run cut short records nothing, as its one write is a single transaction, and the next start asks Expo for those
 * receipts again, which Expo keeps for about a day. A wait would gain nothing and add up to its length to theirs
 * within the stop grace period.
 */
@Configuration(proxyBeanMethods = false)
public class PushReceiptSchedulingConfig {

    /** The bean name that the Expo push receipt job passes to {@code @Scheduled(scheduler = ...)}. */
    public static final String PUSH_RECEIPT_SCHEDULER = "pushReceiptTaskScheduler";

    static final int POOL_SIZE = 1;

    static final String THREAD_NAME_PREFIX = "push-receipt-";

    @Bean(name = PUSH_RECEIPT_SCHEDULER, defaultCandidate = false)
    @DependsOn("entityManagerFactory")
    public ThreadPoolTaskScheduler pushReceiptTaskScheduler(ThreadPoolTaskSchedulerBuilder builder) {
        return builder.poolSize(POOL_SIZE)
                .threadNamePrefix(THREAD_NAME_PREFIX)
                .awaitTermination(false)
                .build();
    }
}
