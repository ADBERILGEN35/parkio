package com.parkio.media.application;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.media.application.event.UserErasureRequestedEvent;
import com.parkio.media.application.port.MediaStoragePort;
import com.parkio.platform.erasure.PersonColumns;
import java.time.Instant;
import java.util.Map;
import java.util.UUID;
import javax.sql.DataSource;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/**
 * An erasure takes the account out of every column that can hold a person, one that a later migration adds
 * included: {@link PersonColumns} finds them by name and fills them. When this is red, the message names the
 * column: {@link AccountErasureHandler} has to reach it, or it is kept here with the reason, which then belongs
 * into priv-001-account-data-erasure.md too. The objects are the subject of {@link MediaAccountErasurePostgresMinioIT}.
 */
@Tag("integration")
@SpringBootTest
@Testcontainers(disabledWithoutDocker = true)
class ErasedPersonColumnsPostgresIT {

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

    /** Lists no object, so every object of the account counts as removed. */
    @MockitoBean private MediaStoragePort storage;

    @Autowired private AccountErasureHandler handler;
    @Autowired private DataSource database;

    @Test
    void noColumnKeepsTheErasedAccountWithoutAReason() throws Exception {
        UUID person = UUID.randomUUID();
        // A row of media_erasure_jobs is an erasure itself, here the one of another account. A write that the store
        // never confirmed would hold the erasure back.
        PersonColumns.fill(database, person, Map.of(
                "media_files.status", "READY",
                "media_object_writes.state", "APPLIED",
                "media_erasure_jobs.auth_user_id", UUID.randomUUID().toString(),
                "media_erasure_jobs.erasure_request_id", UUID.randomUUID().toString()));

        handler.handle(new UserErasureRequestedEvent(UUID.randomUUID(), UUID.randomUUID(), person, Instant.now()));

        assertThat(PersonColumns.holding(database, person))
                .containsExactlyInAnyOrderElementsOf(PersonColumns.KEPT_IN_EVERY_SERVICE);
    }
}
