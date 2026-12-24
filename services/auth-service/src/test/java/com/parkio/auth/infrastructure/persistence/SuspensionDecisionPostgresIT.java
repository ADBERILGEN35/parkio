package com.parkio.auth.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.auth.application.AuthApplicationService;
import com.parkio.auth.application.admin.AdminApplicationService;
import com.parkio.auth.application.event.UserRestoredEvent;
import com.parkio.auth.application.event.UserSuspendedEvent;
import com.parkio.auth.application.port.AuthUserRepository;
import com.parkio.auth.domain.AuthUser;
import com.parkio.auth.domain.AuthUserStatus;
import com.parkio.auth.domain.Role;
import com.parkio.auth.domain.RoleName;
import com.parkio.auth.infrastructure.persistence.jpa.RoleJpaRepository;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.Set;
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

/** The decision behind a suspension, kept in {@code auth_users.suspension_case_id}, and the restorations it lets through. */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest
class SuspensionDecisionPostgresIT {

    @Container
    static final PostgreSQLContainer<?> POSTGRES =
            new PostgreSQLContainer<>(DockerImageName.parse("postgres:16-alpine"))
                    .withDatabaseName("parkio_auth_suspension_decision_it")
                    .withUsername("parkio")
                    .withPassword("parkio");

    @DynamicPropertySource
    static void configureDatabase(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        registry.add("spring.datasource.username", POSTGRES::getUsername);
        registry.add("spring.datasource.password", POSTGRES::getPassword);
        registry.add("spring.datasource.driver-class-name", POSTGRES::getDriverClassName);
        registry.add("spring.jpa.hibernate.ddl-auto", () -> "validate");
        registry.add("spring.flyway.enabled", () -> "true");
        registry.add("spring.kafka.listener.auto-startup", () -> "false");
        registry.add("parkio.kafka.provision-topics", () -> "false");
        registry.add("parkio.kafka.relay.enabled", () -> "false");
        registry.add("parkio.lifecycle.retention.outbox-enabled", () -> "false");
        registry.add("parkio.lifecycle.retention.inbox-enabled", () -> "false");
        registry.add("management.tracing.export.enabled", () -> "false");
    }

    @Autowired private AdminApplicationService admin;
    @Autowired private AuthApplicationService auth;
    @Autowired private AuthUserRepository users;
    @Autowired private RoleJpaRepository roles;
    @Autowired private JdbcTemplate jdbc;
    @Autowired private ObjectMapper objectMapper;

    @Test
    void anAdminSuspensionKeepsItsDecisionAndOnlyARestorationOfItLiftsIt() {
        UUID actor = seed(RoleName.ADMIN);
        UUID userId = seed(RoleName.USER);

        admin.suspendUser(actor, Set.of("ADMIN"), userId, "synthetic reason");

        UUID kept = keptDecision(userId);
        assertThat(kept).isNotNull().isNotEqualTo(new UUID(0L, 0L));
        String published = jdbc.queryForObject("SELECT payload FROM outbox_events WHERE aggregate_id = ? "
                + "AND event_type = 'UserSuspended'", String.class, userId);
        assertThat(published).contains(kept.toString()).contains("ADMIN_PANEL");

        Instant later = Instant.now().plus(1, ChronoUnit.MINUTES);
        auth.handleUserRestored(new UserRestoredEvent(UUID.randomUUID(), UUID.randomUUID(), userId,
                UUID.randomUUID(), later));
        assertThat(users.findById(userId).orElseThrow().status()).isEqualTo(AuthUserStatus.SUSPENDED);
        assertThat(keptDecision(userId)).isEqualTo(kept);

        auth.handleUserRestored(new UserRestoredEvent(UUID.randomUUID(), kept, userId, UUID.randomUUID(),
                later.plusSeconds(1)));
        assertThat(users.findById(userId).orElseThrow().status()).isEqualTo(AuthUserStatus.ACTIVE);
        assertThat(keptDecision(userId)).isNull();
    }

    @Test
    void aModerationSuspensionKeepsItsCaseAndAPanelRestorationLiftsIt() {
        UUID actor = seed(RoleName.ADMIN);
        UUID userId = seed(RoleName.USER);
        UUID caseId = UUID.randomUUID();

        auth.handleUserSuspended(new UserSuspendedEvent(UUID.randomUUID(), caseId, userId, UUID.randomUUID(),
                Instant.now().minusSeconds(60), null));
        assertThat(keptDecision(userId)).isEqualTo(caseId);

        admin.reactivateUser(actor, Set.of("ADMIN"), userId, "synthetic reason");

        assertThat(users.findById(userId).orElseThrow().status()).isEqualTo(AuthUserStatus.ACTIVE);
        assertThat(keptDecision(userId)).isNull();
    }

    /** The services that do not know the role have applied it; the outbox row takes it back for them. */
    @Test
    void aRefusedDecisionAboutASuperAdminIsTakenBackThroughTheOutbox() throws Exception {
        UUID admin = seed(RoleName.ADMIN);
        UUID superAdmin = seed(RoleName.SUPER_ADMIN);
        UserSuspendedEvent refused = new UserSuspendedEvent(UUID.randomUUID(), UUID.randomUUID(), superAdmin,
                admin, Instant.now().minusSeconds(30), null, "ABUSE_REPORT");

        auth.handleUserSuspended(refused);
        auth.handleUserSuspended(refused);

        assertThat(users.findById(superAdmin).orElseThrow().status()).isEqualTo(AuthUserStatus.ACTIVE);
        assertThat(jdbc.queryForList("SELECT event_type FROM outbox_events WHERE aggregate_id = ?",
                String.class, superAdmin)).containsExactly("UserRestored");
        UserRestoredEvent correction = objectMapper.readValue(jdbc.queryForObject(
                "SELECT payload FROM outbox_events WHERE aggregate_id = ?", String.class, superAdmin),
                UserRestoredEvent.class);
        assertThat(correction.userId()).isEqualTo(superAdmin);
        assertThat(correction.caseId()).isEqualTo(UserRestoredEvent.NO_CASE);
        assertThat(correction.moderatorId()).isNull();
        assertThat(correction.occurredAt()).isAfter(refused.occurredAt());
        assertThat(jdbc.queryForObject("SELECT count(*) FROM inbox_events WHERE id = ?",
                Long.class, correction.eventId())).isOne();
    }

    private UUID keptDecision(UUID userId) {
        return jdbc.queryForObject("SELECT suspension_case_id FROM auth_users WHERE id = ?", UUID.class, userId);
    }

    private UUID seed(RoleName roleName) {
        Role role = roles.findByName(roleName).map(entity -> new Role(entity.getId(), entity.getName())).orElseThrow();
        AuthUser user = new AuthUser(UUID.randomUUID(), roleName.name().toLowerCase() + "-" + UUID.randomUUID()
                + "@example.test", "synthetic-password-hash", AuthUserStatus.ACTIVE, null, Set.of(role),
                Instant.now().minusSeconds(3600), null);
        users.save(user);
        return user.id();
    }
}
