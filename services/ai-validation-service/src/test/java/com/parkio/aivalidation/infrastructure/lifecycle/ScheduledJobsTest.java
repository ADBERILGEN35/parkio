package com.parkio.aivalidation.infrastructure.lifecycle;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.AnnotatedBeanDefinition;
import org.springframework.beans.factory.config.BeanDefinition;
import org.springframework.context.annotation.ClassPathScanningCandidateComponentProvider;
import org.springframework.core.type.AnnotationMetadata;
import org.springframework.core.type.MethodMetadata;
import org.springframework.core.type.classreading.MetadataReader;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.util.ClassUtils;

/**
 * Every {@code @Scheduled} method in ai-validation-service. No scheduler pool size is
 * configured, so they all share Spring's single scheduler thread with the outbox relay:
 * while another job runs, no result is published. The photo re-check sweep
 * ({@code VisionRevalidationJob}) was removed in #815, partly for that reason. Add a job
 * to this list only on purpose.
 */
class ScheduledJobsTest {

    @Test
    void onlyTheOutboxRelayAndRetentionCleanupAreScheduled() {
        ClassPathScanningCandidateComponentProvider scanner = new ClassPathScanningCandidateComponentProvider(false) {
            /** Whatever its conditions: a job that is off by default still runs once switched on. */
            @Override
            protected boolean isCandidateComponent(MetadataReader reader) {
                return reader.getAnnotationMetadata().hasAnnotatedMethods(Scheduled.class.getName());
            }
        };

        List<String> scheduled = new ArrayList<>();
        for (BeanDefinition candidate : scanner.findCandidateComponents("com.parkio.aivalidation")) {
            AnnotationMetadata type = ((AnnotatedBeanDefinition) candidate).getMetadata();
            for (MethodMetadata method : type.getAnnotatedMethods(Scheduled.class.getName())) {
                scheduled.add(ClassUtils.getShortName(type.getClassName()) + "#" + method.getMethodName());
            }
        }

        assertThat(scheduled).containsExactlyInAnyOrder(
                "AiValidationOutboxRelay#publishPending",
                "RetentionCleanupJob#scheduledCleanup");
    }
}
