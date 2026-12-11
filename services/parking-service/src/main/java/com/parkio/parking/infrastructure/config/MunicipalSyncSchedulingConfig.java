package com.parkio.parking.infrastructure.config;

import org.springframework.boot.task.ThreadPoolTaskSchedulerBuilder;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.scheduling.concurrent.ThreadPoolTaskScheduler;

/**
 * The scheduler of the municipal feed syncs (#615). Every other {@code @Scheduled} job keeps Spring Boot's
 * default {@code taskScheduler} ({@code scheduling-} threads, three in application.yml) unless it names a
 * scheduler of its own, as the outbox relay does.
 * A feed run can hold its thread for minutes: about 87 s with the IZUM bounds when the feed never
 * answers, about 171 s when it stalls mid-body. On the shared thread every other job waited that long.
 *
 * <p>The pool has one thread per municipal sync job, so a stalled feed delays no other feed either.
 * A source still never overlaps itself: each job runs with a fixed delay, which counts from the end of
 * its previous run, and the run lease skips a sync while another one of the same source is running.
 *
 * <p>The occupancy retention job gets a scheduler of its own, with one thread: a run deletes up to
 * {@code max-batches-per-run} batches and can take minutes, which on the shared thread would hold up the
 * outbox relay, spot expiry and the moderation time-out job, and on this pool a feed.
 *
 * <p>The beans are not default candidates. Only the jobs that name them run on them, and Spring Boot
 * still creates its default scheduler, because its bean conditions ignore beans that are not default
 * candidates.
 */
@Configuration(proxyBeanMethods = false)
public class MunicipalSyncSchedulingConfig {

    /** The bean name that the municipal sync jobs pass to {@code @Scheduled(scheduler = ...)}. */
    public static final String MUNICIPAL_SYNC_SCHEDULER = "municipalSyncTaskScheduler";

    /** One thread for each municipal sync job: IZUM, ISPARK, ANPARK, Konya and Kayseri. */
    static final int POOL_SIZE = 5;

    static final String THREAD_NAME_PREFIX = "municipal-sync-";

    /** The bean name that the occupancy retention job passes to {@code @Scheduled(scheduler = ...)}. */
    public static final String MUNICIPAL_RETENTION_SCHEDULER = "municipalRetentionTaskScheduler";

    static final String RETENTION_THREAD_NAME_PREFIX = "municipal-retention-";

    @Bean(name = MUNICIPAL_SYNC_SCHEDULER, defaultCandidate = false)
    public ThreadPoolTaskScheduler municipalSyncTaskScheduler(ThreadPoolTaskSchedulerBuilder builder) {
        return builder.poolSize(POOL_SIZE).threadNamePrefix(THREAD_NAME_PREFIX).build();
    }

    @Bean(name = MUNICIPAL_RETENTION_SCHEDULER, defaultCandidate = false)
    public ThreadPoolTaskScheduler municipalRetentionTaskScheduler(ThreadPoolTaskSchedulerBuilder builder) {
        return builder.poolSize(1).threadNamePrefix(RETENTION_THREAD_NAME_PREFIX).build();
    }
}
