package com.parkio.auth.infrastructure.lifecycle;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.parkio.auth.application.AccountErasureApplicationService.OperatorDeletion;
import com.parkio.auth.application.admin.OperatorAccountDeletionService;
import com.parkio.auth.infrastructure.lifecycle.OperatorAccountDeletionCommand.Outcome;
import com.parkio.auth.infrastructure.lifecycle.OperatorAccountDeletionCommand.Report;
import java.util.List;
import java.util.UUID;
import java.util.function.Consumer;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.boot.web.server.WebServerFactory;
import org.springframework.context.annotation.AnnotationConfigApplicationContext;
import org.springframework.dao.OptimisticLockingFailureException;
import org.springframework.kafka.config.KafkaListenerEndpointRegistry;
import org.springframework.kafka.listener.MessageListenerContainer;
import org.springframework.scheduling.annotation.SchedulingConfiguration;

class OperatorAccountDeletionCommandTest {

    /** Not REFUSED: whether a deletion exists is unknown, and running it again answers that. */
    @Test
    void anUnexpectedFailureIsReportedWithItsOwnExitCode() {
        OperatorAccountDeletionService failing = new OperatorAccountDeletionService(null, null) {
            @Override
            public OperatorDeletion delete(UUID userId, String storedEmail, boolean dryRun) {
                throw new OptimisticLockingFailureException("synthetic");
            }
        };

        Report report = new OperatorAccountDeletionCommand(failing, UUID.randomUUID().toString(), "a@example.test", "false")
                .run();

        assertThat(report).isEqualTo(new Report(Outcome.FAILED, null, null, "OptimisticLockingFailureException"));
        assertThat(report.exitCode()).isEqualTo(OperatorAccountDeletionLaunch.EXIT_FAILED);
    }

    /** Spring would read "no", "off" and "0" as false: a typo must not delete an account. */
    @ParameterizedTest
    @ValueSource(strings = {"no", "off", "0", "FALSE", "false ", "ture", ""})
    void onlyTheExactWordFalseDeletes(String dryRun) {
        OperatorAccountDeletionService untouched = mock(OperatorAccountDeletionService.class);

        Report report = new OperatorAccountDeletionCommand(
                untouched, UUID.randomUUID().toString(), "a@example.test", dryRun).run();

        assertThat(report).isEqualTo(new Report(Outcome.REFUSED, null, null, "DRY_RUN_INVALID"));
        verifyNoInteractions(untouched);
    }

    /** An erased account's deletion must not be taken for the one of the person who asks now. */
    @Test
    void aFinishedDeletionSaysThatTheAddressWasNotCompared() {
        OperatorAccountDeletionService service = mock(OperatorAccountDeletionService.class);
        UUID account = UUID.randomUUID();
        UUID request = UUID.randomUUID();
        when(service.delete(account, "a@example.test", true))
                .thenReturn(new OperatorDeletion(request, "COMPLETE", false));

        assertThat(new OperatorAccountDeletionCommand(service, account.toString(), "a@example.test", "true").run())
                .isEqualTo(new Report(Outcome.ALREADY_REQUESTED, request, "COMPLETE", "ACCOUNT_EMAIL_NOT_COMPARED"));
    }

    /** Each of the three would make the command a second auth-service next to the running one. */
    @Test
    void aContextWithAWebServerAKafkaListenerOrASchedulerIsRefused() {
        KafkaListenerEndpointRegistry listening = mock(KafkaListenerEndpointRegistry.class);
        when(listening.getListenerContainers()).thenReturn(List.of(mock(MessageListenerContainer.class)));

        assertThat(servesSomething(context -> { })).isFalse();
        assertThat(servesSomething(context ->
                context.registerBean(WebServerFactory.class, () -> mock(WebServerFactory.class)))).isTrue();
        assertThat(servesSomething(context ->
                context.registerBean(KafkaListenerEndpointRegistry.class, () -> listening))).isTrue();
        assertThat(servesSomething(context -> context.register(SchedulingConfiguration.class))).isTrue();
    }

    private static boolean servesSomething(Consumer<AnnotationConfigApplicationContext> beans) {
        try (var context = new AnnotationConfigApplicationContext()) {
            beans.accept(context);
            context.refresh();
            return OperatorAccountDeletionLaunch.servesSomething(context);
        }
    }
}
