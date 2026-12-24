package com.parkio.parking.application;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.parking.application.event.UserErasureRequestedEvent;
import com.parkio.parking.testsupport.PostgisTestImages;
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
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

/**
 * An erasure takes the account out of every column that can hold a person, one that a later migration adds
 * included: {@link PersonColumns} finds them by name and fills them. When this is red, the message names the
 * column: {@link AccountErasureHandler} has to reach it, or it is kept here with the reason, which then belongs
 * into priv-001-account-data-erasure.md too.
 */
@Tag("integration")
@SpringBootTest
@Testcontainers(disabledWithoutDocker = true)
class ErasedPersonColumnsPostgresIT {

    @Container
    static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>(PostgisTestImages.dockerImageName());

    @DynamicPropertySource
    static void properties(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        registry.add("spring.datasource.username", POSTGRES::getUsername);
        registry.add("spring.datasource.password", POSTGRES::getPassword);
        registry.add("spring.datasource.driver-class-name", POSTGRES::getDriverClassName);
        registry.add("spring.jpa.hibernate.ddl-auto", () -> "validate");
        registry.add("spring.flyway.enabled", () -> "true");
    }

    /** The registry of car parks: who worked on its records. No text beside it is about a person. */
    private static final List<String> KEPT_IN_THE_REGISTRY = List.of(
            "municipal_facility_aliases.created_by",
            "municipal_facility_conflation_decisions.actor", // the import, never an account
            "municipal_link_candidate_generation_runs.operator_user_id",
            "municipal_link_candidates.reviewed_by",
            "municipal_link_review_audit.reviewer");

    @Autowired private AccountErasureHandler handler;
    @Autowired private DataSource database;

    @Test
    void noColumnKeepsTheErasedAccountWithoutAReason() throws Exception {
        UUID person = UUID.randomUUID();
        PersonColumns.fill(database, person, Map.of(
                "parking_spots.status", "ACTIVE",
                // Two tables hold a pair, and a car park is no pair with itself.
                "municipal_facility_aliases.to_facility_id", UUID.randomUUID().toString(),
                "municipal_facility_conflation_decisions.facility_b_id", UUID.randomUUID().toString()));

        handler.handle(new UserErasureRequestedEvent(UUID.randomUUID(), UUID.randomUUID(), person, Instant.now()));

        assertThat(PersonColumns.holding(database, person)).containsExactlyInAnyOrderElementsOf(
                Stream.of(PersonColumns.KEPT_IN_EVERY_SERVICE, KEPT_IN_THE_REGISTRY).flatMap(List::stream).toList());
    }
}
