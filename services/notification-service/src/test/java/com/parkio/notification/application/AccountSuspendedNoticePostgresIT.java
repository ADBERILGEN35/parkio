package com.parkio.notification.application;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.parkio.notification.application.event.AppealResolvedEvent;
import com.parkio.notification.application.event.ModerationCaseResolvedEvent;
import com.parkio.notification.application.event.ModerationDecisionReversedEvent;
import com.parkio.notification.application.event.UserRestoredEvent;
import com.parkio.notification.application.event.UserSuspendedEvent;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/**
 * D-B8 on PostgreSQL, through the real mapping: the account's status is told once per change. A suspension already
 * told is not told again by a re-emission (review of #988), while a suspension after a restoration, told by the admin
 * panel or by an accepted appeal, is. A moderator's restore, which since #993 (D-A5) sends {@code UserRestored}
 * without a case beside its decision, is one notice in either order, and also when both are handled at once.
 */
@Tag("integration")
@SpringBootTest
@Testcontainers(disabledWithoutDocker = true)
class AccountSuspendedNoticePostgresIT {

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

    @Autowired private NotificationApplicationService service;
    @Autowired private JdbcTemplate jdbc;
    @Autowired private PlatformTransactionManager transactions;

    @Test
    void aReemittedSuspensionIsNotToldAgainButOneAfterARestorationIs() {
        UUID user = UUID.randomUUID();
        Instant suspendedAt = Instant.now().minusSeconds(600);

        service.handleUserSuspended(adminSuspension(user, suspendedAt));
        service.handleUserSuspended(new UserSuspendedEvent(UUID.randomUUID(), UserSuspendedEvent.NO_CASE, user, null,
                Instant.EPOCH, null));
        service.handleUserSuspended(new UserSuspendedEvent(UserSuspendedEvent.reemissionEventId(user, suspendedAt),
                UserSuspendedEvent.NO_CASE, user, null, suspendedAt, null));
        assertThat(messageKeysOf(user)).containsExactly("accountSuspended");

        service.handleUserRestored(new UserRestoredEvent(UUID.randomUUID(), UserSuspendedEvent.NO_CASE, user,
                UUID.randomUUID(), Instant.now(), null));
        service.handleUserSuspended(adminSuspension(user, Instant.now()));

        assertThat(messageKeysOf(user)).containsExactly("accountSuspended", "accountRestored", "accountSuspended");
    }

    @Test
    void aSuspensionAfterAnAppealThatRestoredTheAccountIsTold() {
        UUID user = UUID.randomUUID();
        UUID appeal = UUID.randomUUID();

        UUID caseId = UUID.randomUUID();

        service.handleUserSuspended(adminSuspension(user, Instant.now().minusSeconds(600)));
        service.handleModerationDecisionReversed(suspensionReversed(appeal, caseId, user));
        // C3 amendment ("Appeal outcome"): moderation-service says the appeal restored the account.
        service.handleAppealResolved(new AppealResolvedEvent(UUID.randomUUID(), appeal, caseId, user, true,
                Instant.now(), true));
        service.handleUserSuspended(adminSuspension(user, Instant.now()));

        assertThat(messageKeysOf(user)).containsExactly("accountSuspended", "appealAccepted", "accountSuspended");
    }

    /**
     * An accepted appeal that lifted nothing (D-A5: a newer suspension stands) is no account-status notice on
     * PostgreSQL either: its {@code accountRestored} is {@code "false"}, so the moderator's later restore is told.
     */
    @Test
    void anAppealThatLiftedNothingLeavesTheNewerSuspensionToBeRestored() {
        UUID user = UUID.randomUUID();
        UUID appeal = UUID.randomUUID();
        UUID olderCase = UUID.randomUUID();

        service.handleUserSuspended(adminSuspension(user, Instant.now().minusSeconds(900)));
        service.handleModerationCaseResolved(new ModerationCaseResolvedEvent(UUID.randomUUID(), UUID.randomUUID(),
                "USER", user, "SUSPEND_USER", UUID.randomUUID(), Instant.now(), true));
        service.handleAppealResolved(new AppealResolvedEvent(UUID.randomUUID(), appeal, olderCase, user, true,
                Instant.now(), false));
        service.handleModerationDecisionReversed(suspensionReversed(appeal, olderCase, user));
        service.handleModerationCaseResolved(restoreDecision(user));
        service.handleUserRestored(moderatorsRestore(user));

        assertThat(messageKeysOf(user)).containsExactly("accountSuspended", "accountSuspended",
                "appealAcceptedNotRestored", "accountRestored");
    }

    private static ModerationDecisionReversedEvent suspensionReversed(UUID appeal, UUID caseId, UUID user) {
        return new ModerationDecisionReversedEvent(ModerationDecisionReversedEvent.eventIdFor(appeal), appeal,
                caseId, user, "USER", user, ModerationDecisionReversedEvent.ACTION_SUSPEND_USER, Instant.now());
    }

    @Test
    void aModeratorsRestoreIsOneNoticeInEitherOrder() {
        UUID decisionFirst = UUID.randomUUID();
        UUID restoredFirst = UUID.randomUUID();
        service.handleUserSuspended(adminSuspension(decisionFirst, Instant.now().minusSeconds(600)));
        service.handleUserSuspended(adminSuspension(restoredFirst, Instant.now().minusSeconds(600)));

        service.handleModerationCaseResolved(restoreDecision(decisionFirst));
        service.handleUserRestored(moderatorsRestore(decisionFirst));
        service.handleUserRestored(moderatorsRestore(restoredFirst));
        service.handleModerationCaseResolved(restoreDecision(restoredFirst));

        assertThat(messageKeysOf(decisionFirst)).as("the decision first")
                .containsExactly("accountSuspended", "accountRestored");
        assertThat(messageKeysOf(restoredFirst)).as("UserRestored first")
                .containsExactly("accountSuspended", "accountRestored");
    }

    /**
     * The decision and {@code UserRestored} come on different partitions, so two consumer threads can handle them at
     * once: the second waits for the first's commit on the change's inbox key and tells nothing.
     */
    @Test
    void aModeratorsRestoreHandledTwiceAtOnceIsOneNotice() throws Exception {
        UUID user = UUID.randomUUID();
        service.handleUserSuspended(adminSuspension(user, Instant.now().minusSeconds(600)));
        ExecutorService otherConsumer = Executors.newSingleThreadExecutor();
        try {
            Future<?> restored = new TransactionTemplate(transactions).execute(status -> {
                service.handleModerationCaseResolved(restoreDecision(user));
                // Written, not committed: the other thread reads the suspension as the newest status.
                Future<?> concurrent = otherConsumer.submit(() -> service.handleUserRestored(moderatorsRestore(user)));
                assertThatThrownBy(() -> concurrent.get(1, TimeUnit.SECONDS)).as("waits for this commit")
                        .isInstanceOf(TimeoutException.class);
                return concurrent;
            });
            restored.get(30, TimeUnit.SECONDS);
        } finally {
            otherConsumer.shutdownNow();
        }

        assertThat(messageKeysOf(user)).containsExactly("accountSuspended", "accountRestored");
    }

    /**
     * Review of #987, defence in depth: the retention keeps a user's newest account-status notice, but the inbox can
     * keep every key it ever claimed (its own retention off). Were all of a user's status notices gone, deleted here
     * by hand, the next change must still be told: a change with no status notice before it claims a key that names
     * its own event.
     */
    @Test
    void aChangeAfterEveryStatusNoticeWentIsTold() {
        UUID user = UUID.randomUUID();
        service.handleUserSuspended(adminSuspension(user, Instant.now().minusSeconds(600)));
        jdbc.update("DELETE FROM notifications WHERE user_id = ?", user);

        service.handleUserSuspended(adminSuspension(user, Instant.now()));

        assertThat(messageKeysOf(user)).containsExactly("accountSuspended");
    }

    /**
     * The same change told twice at once with no status notice before it, a moderator's restore decision and its
     * {@code UserRestored}: still one notice. The user's status changes wait for each other, so the second reads the
     * first's notice.
     */
    @Test
    void aFirstChangeHandledTwiceAtOnceIsOneNotice() throws Exception {
        UUID user = UUID.randomUUID();
        ExecutorService otherConsumer = Executors.newSingleThreadExecutor();
        try {
            Future<?> restored = new TransactionTemplate(transactions).execute(status -> {
                service.handleModerationCaseResolved(restoreDecision(user));
                Future<?> concurrent = otherConsumer.submit(() -> service.handleUserRestored(moderatorsRestore(user)));
                assertThatThrownBy(() -> concurrent.get(1, TimeUnit.SECONDS)).as("waits for this commit")
                        .isInstanceOf(TimeoutException.class);
                return concurrent;
            });
            restored.get(30, TimeUnit.SECONDS);
        } finally {
            otherConsumer.shutdownNow();
        }

        assertThat(messageKeysOf(user)).containsExactly("accountRestored");
    }

    private static ModerationCaseResolvedEvent restoreDecision(UUID user) {
        return new ModerationCaseResolvedEvent(UUID.randomUUID(), UUID.randomUUID(), "USER", user, "RESTORE_USER",
                UUID.randomUUID(), Instant.now(), false);
    }

    /** A moderator's restore as moderation-service sends it since #993 (D-A5): no case, no origin. */
    private static UserRestoredEvent moderatorsRestore(UUID user) {
        return new UserRestoredEvent(UUID.randomUUID(), UserSuspendedEvent.NO_CASE, user, UUID.randomUUID(),
                Instant.now(), null);
    }

    private static UserSuspendedEvent adminSuspension(UUID user, Instant at) {
        return new UserSuspendedEvent(UUID.randomUUID(), UUID.randomUUID(), user, UUID.randomUUID(), at,
                UserSuspendedEvent.ORIGIN_ADMIN_PANEL);
    }

    private List<String> messageKeysOf(UUID user) {
        return jdbc.queryForList("SELECT metadata::json ->> 'messageKey' FROM notifications WHERE user_id = ?"
                + " ORDER BY created_at, id", String.class, user);
    }
}
