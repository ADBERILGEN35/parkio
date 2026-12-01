package com.parkio.notification.infrastructure.persistence;

import static java.util.concurrent.TimeUnit.MILLISECONDS;
import static java.util.concurrent.TimeUnit.SECONDS;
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
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/**
 * #771: the mark-read race of #753 on PostgreSQL, with the Flyway schema, through the HTTP API. A single mark-read
 * ({@code PATCH /api/v1/notifications/{id}/read}) that loses to read-all, or to another mark-read, answers 200 with
 * the read notification, never 500, and logs nothing at ERROR. {@code NotificationMarkReadRaceHttpTest} runs the
 * first two races on H2.
 *
 * <p>Two orders are covered. Either the competing write commits before the mark-read writes the row it has loaded,
 * and the mark-read's versioned UPDATE then matches no row. Or the competing write still holds the row when that
 * UPDATE runs: PostgreSQL makes the UPDATE wait, then checks its WHERE clause again against the row the competing
 * write committed (READ COMMITTED), and it matches no row either. Either way the retry finds the row READ and writes
 * nothing, so the row keeps the version the competing write gave it.
 */
@Tag("integration")
@SpringBootTest
@AutoConfigureMockMvc
@Testcontainers(disabledWithoutDocker = true)
@Timeout(60)
class NotificationMarkReadRacePostgresIT {

    private static final Instant CREATED_AT = Instant.parse("2026-12-01T09:00:00Z");

    @Container
    static final PostgreSQLContainer<?> POSTGRES =
            new PostgreSQLContainer<>(DockerImageName.parse("postgres:16-alpine"));

    @DynamicPropertySource
    static void properties(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        registry.add("spring.datasource.username", POSTGRES::getUsername);
        registry.add("spring.datasource.password", POSTGRES::getPassword);
        registry.add("spring.datasource.driver-class-name", POSTGRES::getDriverClassName);
        registry.add("spring.jpa.hibernate.ddl-auto", () -> "validate");
        registry.add("spring.flyway.enabled", () -> "true");
    }

    @Autowired private MockMvc mockMvc;
    @MockitoSpyBean private NotificationRepository notifications;
    @Autowired private NotificationApplicationService notificationService;
    @Autowired private PlatformTransactionManager transactionManager;
    @Autowired private JdbcTemplate jdbc;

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

        expectTheReadNotification(markRead(user, sent), sent);

        assertThat(raced).as("read-all committed between the mark-read's read and its write").isTrue();
        verify(notifications, times(2)).findById(sent); // the first attempt, then the retry
        assertThat(row(sent)).isEqualTo("READ, version 1");
        assertNoErrorLogged();
    }

    @Test
    void aMarkReadThatLosesToAnotherMarkReadAnswersTheReadNotification() throws Exception {
        UUID user = UUID.randomUUID();
        UUID sent = store(user);
        AtomicBoolean raced = commitBeforeTheFirstSaveOf(sent, () -> notificationService.markRead(user, sent));

        expectTheReadNotification(markRead(user, sent), sent);

        assertThat(raced).as("the other mark-read committed between this one's read and its write").isTrue();
        verify(notifications, times(3)).findById(sent); // the first attempt, the other mark-read, then the retry
        assertThat(row(sent)).isEqualTo("READ, version 1");
        assertNoErrorLogged();
    }

    /**
     * Read-all has updated the row and not committed yet when the mark-read's UPDATE runs. That UPDATE waits for
     * read-all's row lock; read-all commits once it sees it waiting, and PostgreSQL then finds that the row no longer
     * has the version the mark-read loaded.
     */
    @Test
    void aMarkReadWhoseUpdateWaitsForAnUncommittedReadAllAnswersTheReadNotification() throws Exception {
        UUID user = UUID.randomUUID();
        UUID sent = store(user);
        CountDownLatch rowLocked = new CountDownLatch(1);
        ExecutorService readAll = Executors.newSingleThreadExecutor();
        try {
            Future<Boolean> sawTheMarkReadWait = readAll.submit(() ->
                    new TransactionTemplate(transactionManager).execute(status -> {
                        assertThat(notificationService.markAllMyNotificationsRead(user)).isEqualTo(1);
                        rowLocked.countDown();
                        return awaitAnotherTransactionWaitingForALock();
                    }));
            awaitTheRowLocked(rowLocked, sawTheMarkReadWait);

            expectTheReadNotification(markRead(user, sent), sent);

            assertThat(sawTheMarkReadWait.get(30, SECONDS))
                    .as("the mark-read's UPDATE waited for read-all's row lock")
                    .isTrue();
        } finally {
            readAll.shutdownNow();
        }
        verify(notifications, times(2)).findById(sent); // the first attempt, then the retry
        assertThat(row(sent)).isEqualTo("READ, version 1");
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

    /** Waits until read-all holds the row; if read-all ends first, its own failure is thrown. */
    private static void awaitTheRowLocked(CountDownLatch rowLocked, Future<?> readAll) throws Exception {
        long deadline = System.nanoTime() + SECONDS.toNanos(30);
        while (!rowLocked.await(20, MILLISECONDS)) {
            if (readAll.isDone()) {
                readAll.get();
                throw new AssertionError("read-all ended without updating the row");
            }
            if (System.nanoTime() > deadline) {
                throw new AssertionError("read-all did not update the row within 30 s");
            }
        }
    }

    /**
     * Polls, for up to 30 s, until another transaction waits for a lock. {@code pg_locks} is read afresh on each
     * call, also inside a transaction.
     */
    private boolean awaitAnotherTransactionWaitingForALock() {
        long deadline = System.nanoTime() + SECONDS.toNanos(30);
        while (System.nanoTime() < deadline) {
            Integer waiting = jdbc.queryForObject(
                    "SELECT count(*) FROM pg_locks WHERE NOT granted AND pid <> pg_backend_pid()", Integer.class);
            if (waiting != null && waiting > 0) {
                return true;
            }
            jdbc.execute("SELECT pg_sleep(0.02)");
        }
        return false;
    }

    private static void expectTheReadNotification(ResultActions response, UUID notificationId) throws Exception {
        response.andExpect(status().isOk())
                .andExpect(jsonPath("$.id").value(notificationId.toString()))
                .andExpect(jsonPath("$.status").value("READ"))
                .andExpect(jsonPath("$.readAt").isNotEmpty());
    }

    private String row(UUID notificationId) {
        return jdbc.queryForObject("SELECT status || ', version ' || version FROM notifications WHERE id = ?",
                String.class, notificationId);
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
