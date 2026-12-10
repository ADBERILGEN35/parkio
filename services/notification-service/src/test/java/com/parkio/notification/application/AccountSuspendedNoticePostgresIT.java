package com.parkio.notification.application;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.notification.application.event.ModerationDecisionReversedEvent;
import com.parkio.notification.application.event.UserRestoredEvent;
import com.parkio.notification.application.event.UserSuspendedEvent;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/**
 * Review of #988 (D-B8) on PostgreSQL, through the real mapping: a suspension already told is not told again by a
 * re-emission, while a suspension after a restoration, told by the admin panel or by an accepted appeal, is.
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

        service.handleUserSuspended(adminSuspension(user, Instant.now().minusSeconds(600)));
        service.handleModerationDecisionReversed(new ModerationDecisionReversedEvent(
                ModerationDecisionReversedEvent.eventIdFor(appeal), appeal, UUID.randomUUID(), user, "USER", user,
                ModerationDecisionReversedEvent.ACTION_SUSPEND_USER, Instant.now()));
        service.handleUserSuspended(adminSuspension(user, Instant.now()));

        assertThat(messageKeysOf(user)).containsExactly("accountSuspended", "appealAccepted", "accountSuspended");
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
