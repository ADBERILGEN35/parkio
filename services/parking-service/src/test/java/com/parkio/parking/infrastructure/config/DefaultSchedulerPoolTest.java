package com.parkio.parking.infrastructure.config;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.boot.autoconfigure.AutoConfigurations;
import org.springframework.boot.autoconfigure.task.TaskSchedulingAutoConfiguration;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.env.MapPropertySource;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.scheduling.concurrent.ThreadPoolTaskScheduler;

/**
 * The jobs that name no scheduler of their own (spot expiry, moderation time-out, the outcome and trust
 * jobs, the retention clean-ups) share Spring Boot's default scheduler. With application.yml it has
 * three threads, so one slow or blocked job no longer holds up all the others; the relay and the
 * municipal schedulers stay separate and do not replace it.
 */
class DefaultSchedulerPoolTest {

    private final ApplicationContextRunner runner = new ApplicationContextRunner()
            .withConfiguration(AutoConfigurations.of(TaskSchedulingAutoConfiguration.class))
            .withUserConfiguration(Scheduling.class, OutboxRelaySchedulingConfig.class,
                    MunicipalSyncSchedulingConfig.class)
            .withInitializer(context -> MainApplicationYaml.propertySources()
                    .forEach(context.getEnvironment().getPropertySources()::addLast));

    @Test
    void theDefaultSchedulerHasThreeThreadsBesideTheNamedOnes() {
        runner.run(context -> {
            assertThat(context).hasNotFailed();
            ThreadPoolTaskScheduler scheduler = context.getBean("taskScheduler", ThreadPoolTaskScheduler.class);
            assertThat(corePoolSize(scheduler)).isEqualTo(3);
            assertThat(scheduler.getThreadNamePrefix()).isEqualTo("scheduling-");
            assertThat(corePoolSize(context.getBean(OutboxRelaySchedulingConfig.OUTBOX_RELAY_SCHEDULER,
                    ThreadPoolTaskScheduler.class))).isEqualTo(1);
        });
    }

    @Test
    void theOperatorCanSetThePoolSize() {
        runner.withInitializer(context -> context.getEnvironment().getPropertySources().addFirst(
                        new MapPropertySource("environment", Map.of("PARKIO_PARKING_SCHEDULING_POOL_SIZE", "5"))))
                .run(context -> assertThat(corePoolSize(context.getBean("taskScheduler", ThreadPoolTaskScheduler.class)))
                        .isEqualTo(5));
    }

    /** The configured size; getPoolSize() counts only the threads started so far. */
    private static int corePoolSize(ThreadPoolTaskScheduler scheduler) {
        return scheduler.getScheduledThreadPoolExecutor().getCorePoolSize();
    }

    @Configuration(proxyBeanMethods = false)
    @EnableScheduling
    static class Scheduling {
    }
}
