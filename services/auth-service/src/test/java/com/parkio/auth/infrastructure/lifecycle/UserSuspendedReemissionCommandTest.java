package com.parkio.auth.infrastructure.lifecycle;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.parkio.auth.application.UserSuspendedReemissionService;
import com.parkio.auth.application.UserSuspendedReemissionService.BatchResult;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.function.Consumer;
import org.junit.jupiter.api.Test;
import org.springframework.boot.web.server.WebServerFactory;
import org.springframework.context.annotation.AnnotationConfigApplicationContext;
import org.springframework.kafka.config.KafkaListenerEndpointRegistry;
import org.springframework.kafka.listener.MessageListenerContainer;
import org.springframework.scheduling.annotation.SchedulingConfiguration;

class UserSuspendedReemissionCommandTest {

    @Test
    void aRunGoesOnUntilABatchComesBackShort() {
        ScriptedService service = new ScriptedService(List.of(
                new BatchResult(2, 2, 0, new UUID(0L, 2L)),
                new BatchResult(2, 1, 1, new UUID(0L, 4L)),
                new BatchResult(1, 1, 0, new UUID(0L, 5L))));

        UserSuspendedReemissionCommand.Report report = new UserSuspendedReemissionCommand(service, false, 2, 10).reemit();

        assertThat(report.batches()).isEqualTo(3);
        assertThat(report.scanned()).isEqualTo(5);
        assertThat(report.emitted()).isEqualTo(4);
        assertThat(report.alreadyEmitted()).isEqualTo(1);
        assertThat(report.complete()).isTrue();
        assertThat(report.failed()).isFalse();
        assertThat(report.exitCode()).isEqualTo(UserSuspendedReemissionLaunch.EXIT_DONE);
        assertThat(service.startedAfter).containsExactly(null, new UUID(0L, 2L), new UUID(0L, 4L));
    }

    @Test
    void aRunStopsAtItsBatchCapAndAtAFailure() {
        ScriptedService capped = new ScriptedService(List.of(
                new BatchResult(2, 2, 0, new UUID(0L, 2L)), new BatchResult(2, 2, 0, new UUID(0L, 4L))));
        UserSuspendedReemissionCommand.Report atCap = new UserSuspendedReemissionCommand(capped, false, 2, 1).reemit();
        assertThat(atCap.batches()).isEqualTo(1);
        assertThat(atCap.complete()).isFalse();
        assertThat(atCap.exitCode()).isEqualTo(UserSuspendedReemissionLaunch.EXIT_INCOMPLETE);

        ScriptedService failing = new ScriptedService(List.of());
        UserSuspendedReemissionCommand.Report failed = new UserSuspendedReemissionCommand(failing, false, 2, 5).reemit();
        assertThat(failed.failed()).isTrue();
        assertThat(failed.complete()).isFalse();
        assertThat(failed.exitCode()).isEqualTo(UserSuspendedReemissionLaunch.EXIT_FAILED);
    }

    /** Each of the three would make the command a second auth-service next to the running one. */
    @Test
    void aContextWithAWebServerAKafkaListenerOrASchedulerIsRefused() {
        KafkaListenerEndpointRegistry listening = mock(KafkaListenerEndpointRegistry.class);
        when(listening.getListenerContainers()).thenReturn(List.of(mock(MessageListenerContainer.class)));

        assertThat(exitCodeWith(context -> { })).isEqualTo(UserSuspendedReemissionLaunch.EXIT_DONE);
        assertThat(exitCodeWith(context ->
                context.registerBean(WebServerFactory.class, () -> mock(WebServerFactory.class))))
                .isEqualTo(UserSuspendedReemissionLaunch.EXIT_REFUSED);
        assertThat(exitCodeWith(context ->
                context.registerBean(KafkaListenerEndpointRegistry.class, () -> listening)))
                .isEqualTo(UserSuspendedReemissionLaunch.EXIT_REFUSED);
        assertThat(exitCodeWith(context -> context.register(SchedulingConfiguration.class)))
                .isEqualTo(UserSuspendedReemissionLaunch.EXIT_REFUSED);
    }

    private static int exitCodeWith(Consumer<AnnotationConfigApplicationContext> beans) {
        try (var context = new AnnotationConfigApplicationContext()) {
            context.registerBean(UserSuspendedReemissionCommand.class, () -> new UserSuspendedReemissionCommand(
                    new ScriptedService(List.of(new BatchResult(1, 1, 0, new UUID(0L, 1L)))), false, 2, 1));
            beans.accept(context);
            context.refresh();
            return UserSuspendedReemissionLaunch.runIn(context).code();
        }
    }

    private static final class ScriptedService extends UserSuspendedReemissionService {
        private final List<BatchResult> batches;
        private final List<UUID> startedAfter = new ArrayList<>();

        ScriptedService(List<BatchResult> batches) {
            super(null, null, null, null);
            this.batches = batches;
        }

        @Override
        public BatchResult reemitBatch(UUID afterId, int batchSize, boolean dryRun) {
            if (startedAfter.size() >= batches.size()) {
                throw new IllegalStateException("synthetic batch failure");
            }
            startedAfter.add(afterId);
            return batches.get(startedAfter.size() - 1);
        }
    }
}
