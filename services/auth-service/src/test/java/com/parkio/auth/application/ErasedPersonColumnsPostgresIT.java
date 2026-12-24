package com.parkio.auth.application;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.auth.domain.event.UserErasureAcknowledgedEvent;
import com.parkio.platform.erasure.PersonColumns;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.stream.Stream;
import javax.sql.DataSource;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/**
 * auth-service keeps the id of an erased account, so that no restored backup brings the account back, and nothing
 * that says who it was. {@link PersonColumns} finds the columns that can hold a person by name and fills them, one
 * that a later migration adds included. When this is red, the message names the column: the erasure has to reach
 * it, or it is kept here with the reason, which then belongs into priv-001-account-data-erasure.md too.
 */
@Tag("integration")
@SpringBootTest
@Testcontainers(disabledWithoutDocker = true)
class ErasedPersonColumnsPostgresIT {

    private static final List<String> KEPT_ID = List.of(
            "auth_users.id",
            "auth_users.email", // erased-<id>@invalid.localhost
            "auth_user_roles.user_id",
            "erasure_requests.auth_user_id",
            "erasure_restore_acks.auth_user_id",
            "erasure_restore_attempt_users.auth_user_id",
            "refresh_tokens.user_id", // ended with the request
            "password_reset_tokens.user_id",
            "registration_invites.reserved_by_user_id", // the invitation that let the account in
            "registration_invites.created_by", // the name of an operator, not an account
            "admin_audit_events.actor_user_id"); // what an administrator did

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
        registry.add("parkio.privacy.account-erasure.enabled", () -> "true");
    }

    @MockitoBean private LoginFailureTracker loginFailures;

    @Autowired private AccountErasureApplicationService erasure;
    @Autowired private DataSource database;
    @Autowired private JdbcTemplate jdbc;

    @Test
    void theErasedAccountKeepsItsIdAndNothingElse() throws Exception {
        UUID account = UUID.randomUUID();
        UUID name = UUID.randomUUID();
        String address = name + "@example.invalid";
        String role = jdbc.queryForObject("SELECT id FROM roles WHERE name = 'USER'", String.class);
        PersonColumns.fill(database, account, Map.of(
                "auth_users.id", account.toString(),
                "auth_users.email", address,
                "auth_users.status", "ACTIVE",
                "auth_user_roles.role_id", role,
                "erasure_requests.auth_user_id", UUID.randomUUID().toString())); // another account's erasure

        UUID request = erasure.requestDeletionByOperator(account, address, false).requestId();
        for (String service : AccountErasureApplicationService.DEFAULT_PARTICIPANTS) {
            erasure.handleAcknowledgement(new UserErasureAcknowledgedEvent(
                    UUID.randomUUID(), request, account, service, "SUCCESS", Instant.now()));
        }

        assertThat(jdbc.queryForObject("SELECT status FROM auth_users WHERE id = ?", String.class, account))
                .isEqualTo("ERASED");
        assertThat(PersonColumns.holding(database, name)).isEmpty();
        assertThat(PersonColumns.holding(database, account)).containsExactlyInAnyOrderElementsOf(
                Stream.of(PersonColumns.KEPT_IN_EVERY_SERVICE, KEPT_ID).flatMap(List::stream).toList());
    }
}
