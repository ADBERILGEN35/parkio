package com.parkio.notification.presentation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import com.parkio.notification.application.NotificationApplicationService;
import com.parkio.notification.application.port.NotificationRepository;
import com.parkio.notification.domain.Notification;
import com.parkio.notification.domain.NotificationChannel;
import com.parkio.notification.domain.NotificationStatus;
import com.parkio.notification.domain.NotificationType;
import java.time.Instant;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * #753: a single mark-read ({@code PATCH /api/v1/notifications/{id}/read}) that loses a race answers 200 with the
 * read notification, never 500. The race is real: just before the mark-read writes the row it has loaded, read-all,
 * or another mark-read, marks the row read in a transaction of its own and commits, so the write is refused as
 * stale. Each test also checks that the competing write ran, that the request read the row again for its retry,
 * and that the handled race logs nothing at ERROR. Full stack: real filters, controller, exception handler, JPA
 * and H2.
 */
@SpringBootTest
@AutoConfigureMockMvc
class NotificationMarkReadRaceHttpTest {

    private static final Instant CREATED_AT = Instant.parse("2026-12-01T09:00:00Z");

    @Autowired
    private MockMvc mockMvc;

    @MockitoSpyBean
    private NotificationRepository notifications;

    @Autowired
    private NotificationApplicationService notificationService;

    @Autowired
    private PlatformTransactionManager transactionManager;

    @Value("${parkio.gateway.internal-secret}")
    private String gatewaySecret;

    private final ListAppender<ILoggingEvent> logged = new ListAppender<>();

    @BeforeEach
    void captureLogs() {
        logged.start();
        rootLogger().addAppender(logged);
    }

    @AfterEach
    void releaseLogs() {
        rootLogger().detachAppender(logged);
    }

    @Test
    void aMarkReadThatLosesToReadAllAnswersTheReadNotification() throws Exception {
        UUID user = UUID.randomUUID();
        UUID sent = store(user);
        AtomicBoolean raced = commitBeforeTheFirstSaveOf(sent, () -> notificationService.markAllMyNotificationsRead(user));

        markRead(user, sent)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.id").value(sent.toString()))
                .andExpect(jsonPath("$.status").value("READ"))
                .andExpect(jsonPath("$.readAt").isNotEmpty());

        assertThat(raced).as("read-all committed between the mark-read's read and its write").isTrue();
        verify(notifications, times(2)).findById(sent); // the first attempt, then the retry
        assertNoErrorLogged();
    }

    @Test
    void aMarkReadThatLosesToAnotherMarkReadAnswersTheReadNotification() throws Exception {
        UUID user = UUID.randomUUID();
        UUID sent = store(user);
        AtomicBoolean raced = commitBeforeTheFirstSaveOf(sent, () -> notificationService.markRead(user, sent));

        markRead(user, sent)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.id").value(sent.toString()))
                .andExpect(jsonPath("$.status").value("READ"))
                .andExpect(jsonPath("$.readAt").isNotEmpty());

        assertThat(raced).as("the other mark-read committed between this one's read and its write").isTrue();
        verify(notifications, times(3)).findById(sent); // the first attempt, the other mark-read, then the retry
        assertNoErrorLogged();
    }

    /**
     * Runs {@code write} in a transaction of its own, and commits it, just before the first save of the row. The
     * flag turns true when it has run.
     */
    private AtomicBoolean commitBeforeTheFirstSaveOf(UUID notificationId, Runnable write) {
        AtomicBoolean raced = new AtomicBoolean();
        TransactionTemplate ownTransaction = new TransactionTemplate(transactionManager);
        ownTransaction.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        doAnswer(invocation -> {
            if (raced.compareAndSet(false, true)) {
                ownTransaction.executeWithoutResult(status -> write.run());
            }
            return invocation.callRealMethod();
        }).when(notifications).save(argThat(notification -> notification != null
                && notification.id().equals(notificationId)));
        return raced;
    }

    private void assertNoErrorLogged() {
        assertThat(logged.list).as("a handled race is no error")
                .noneMatch(event -> event.getLevel().isGreaterOrEqual(Level.ERROR));
    }

    private static Logger rootLogger() {
        return (Logger) LoggerFactory.getLogger(org.slf4j.Logger.ROOT_LOGGER_NAME);
    }

    private ResultActions markRead(UUID user, UUID notificationId) throws Exception {
        return mockMvc.perform(patch("/api/v1/notifications/{id}/read", notificationId)
                .header("X-Gateway-Auth", gatewaySecret)
                .header("X-User-Id", user.toString()));
    }

    private UUID store(UUID user) {
        return notifications.save(new Notification(UUID.randomUUID(), user, NotificationType.SYSTEM,
                NotificationChannel.IN_APP, "Parkio", "Parkio", NotificationStatus.SENT, CREATED_AT, null, null)).id();
    }
}
