package com.parkio.moderation.presentation;

import static java.util.concurrent.TimeUnit.SECONDS;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.tuple;
import static org.hamcrest.Matchers.hasSize;
import static org.hamcrest.Matchers.nullValue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.parkio.moderation.application.AccountErasureHandler;
import com.parkio.moderation.application.event.UserErasureRequestedEvent;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.stream.Stream;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/**
 * PG-18: from a case or a review about a spot an administrator opens a case about the account that shared it,
 * through the real controller, services and schema (Flyway, Hibernate validate), with synthetic ids only.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest
class SharerCasePostgresIT {

    private static final Instant EARLIER = Instant.parse("2026-12-10T09:00:00Z");

    @Container
    static final PostgreSQLContainer<?> POSTGRES =
            new PostgreSQLContainer<>(DockerImageName.parse("postgres:16-alpine"))
                    .withDatabaseName("parkio_moderation_sharer_case_it")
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
    }

    @Autowired
    private ModerationController controller;

    @Autowired
    private GlobalExceptionHandler exceptionHandler;

    @Autowired
    private AccountErasureHandler erasure;

    @Autowired
    private JdbcTemplate jdbc;

    private MockMvc mockMvc;
    private final UUID admin = UUID.randomUUID();
    private final UUID sharer = UUID.randomUUID();
    private final UUID spot = UUID.randomUUID();

    @BeforeEach
    void setUp() {
        mockMvc = MockMvcBuilders.standaloneSetup(controller).setControllerAdvice(exceptionHandler).build();
    }

    @Test
    void anAdminOpensACaseAboutTheSharerFromTheCaseAboutTheSpot() throws Exception {
        for (String role : List.of("ADMIN", "SUPER_ADMIN")) {
            UUID owner = UUID.randomUUID();
            UUID sharedSpot = sharedBy(owner);
            // Decided or not: the photo is no less abusive once the spot is off the map.
            UUID spotCase = insertCase("PARKING_SPOT", sharedSpot, "ADMIN".equals(role) ? "OPEN" : "EXPIRED");
            Map<String, Object> before = caseRow(spotCase);
            mockMvc.perform(get("/api/v1/moderation/cases/" + spotCase).headers(staff(admin, role)))
                    .andExpect(status().isOk())
                    .andExpect(result -> assertThat(result.getResponse().getContentAsString())
                            .doesNotContain(owner.toString()));

            ResultActions opened = openFromCase(admin, role, spotCase, "ABUSE_REPORT")
                    .andExpect(status().isCreated())
                    .andExpect(jsonPath("$.targetType").value("USER"))
                    .andExpect(jsonPath("$.targetId").value(owner.toString()))
                    .andExpect(jsonPath("$.reason").value("ABUSE_REPORT"))
                    .andExpect(jsonPath("$.severity").value("HIGH"))
                    .andExpect(jsonPath("$.status").value("OPEN"))
                    // Nobody reported the account: staff read no report behind this case.
                    .andExpect(jsonPath("$.reportCount").value(0));

            UUID accountCase = idIn(opened);
            assertThat(links(accountCase)).singleElement().satisfies(link -> {
                assertThat(link.get("origin_case_id")).isEqualTo(spotCase);
                assertThat(link.get("parking_spot_id")).isEqualTo(sharedSpot);
                assertThat(link.get("reason")).isEqualTo("ABUSE_REPORT");
                assertThat(link.get("opened_by")).isEqualTo(admin);
                assertThat(link.get("opened_case")).isEqualTo(true);
                assertThat(link.get("created_at")).isNotNull();
            });
            // The owner on a spot's case is who a rejection charges, so the case about the spot stays as it was.
            assertThat(caseRow(spotCase)).isEqualTo(before);
            assertThat(eventsAbout(accountCase)).containsExactly("ModerationCaseOpened");
        }
    }

    @Test
    void anAdminOpensACaseAboutTheSharerFromTheReviewQueue() throws Exception {
        sharedBy(sharer, spot);

        UUID accountCase = idIn(openFromReview(admin, "ADMIN", spot, "FAKE_PHOTO")
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.targetId").value(sharer.toString())));

        assertThat(links(accountCase)).singleElement().satisfies(link -> {
            assertThat(link.get("origin_case_id")).isNull();
            assertThat(link.get("parking_spot_id")).isEqualTo(spot);
        });
        // The spot itself still waits for its decision, and got no case of its own.
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM moderation_cases WHERE target_id = ?", Long.class, spot))
                .isZero();
    }

    @Test
    void theLinkNamesTheOpenCaseOfASpotThatWaitsInTheReviewQueue() throws Exception {
        sharedBy(sharer, spot);
        UUID spotCase = insertCase("PARKING_SPOT", spot, "OPEN");

        UUID accountCase = idIn(openFromReview(admin, "ADMIN", spot, "ABUSE_REPORT").andExpect(status().isCreated()));

        assertThat(links(accountCase)).singleElement()
                .satisfies(link -> assertThat(link.get("origin_case_id")).isEqualTo(spotCase));
    }

    @Test
    void aCaseAboutAPhotoReachesTheSharerOfItsSpot() throws Exception {
        sharedBy(sharer, spot);
        UUID photo = UUID.randomUUID();
        jdbc.update("INSERT INTO media_spot_links (media_id, parking_spot_id) VALUES (?, ?)", photo, spot);
        UUID photoCase = insertCase("MEDIA", photo, "IN_REVIEW");

        openFromCase(admin, "ADMIN", photoCase, "ABUSE_REPORT")
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.targetId").value(sharer.toString()));

        openFromCase(admin, "ADMIN", insertCase("MEDIA", UUID.randomUUID(), "OPEN"), "ABUSE_REPORT")
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("SPOT_OWNER_UNKNOWN"));
    }

    @Test
    void theActionsForAccountsAreUsableOnTheNewCase() throws Exception {
        sharedBy(sharer, spot);
        for (String action : List.of("SUSPEND_USER", "RESTORE_USER", "DEDUCT_POINTS", "REDUCE_TRUST")) {
            UUID accountCase = idIn(openFromReview(admin, "ADMIN", spot, "ABUSE_REPORT")
                    .andExpect(status().isCreated()));

            mockMvc.perform(post("/api/v1/moderation/cases/" + accountCase + "/resolve")
                            .headers(staff(admin, "ADMIN"))
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"action\":\"" + action + "\"}"))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.resolutionAction").value(action));

            assertThat(jdbc.queryForMap("SELECT moderator_id, action FROM moderation_decisions WHERE case_id = ?",
                    accountCase)).containsEntry("moderator_id", admin).containsEntry("action", action);
        }
        assertThat(jdbc.queryForList("SELECT action FROM user_violations WHERE user_id = ?", String.class, sharer))
                .contains("SUSPEND_USER", "DEDUCT_POINTS", "REDUCE_TRUST");
    }

    @Test
    void everybodyBelowAdminIsRefusedAndNothingIsWritten() throws Exception {
        sharedBy(sharer, spot);
        UUID spotCase = insertCase("PARKING_SPOT", spot, "OPEN");
        UUID linked = idIn(openFromReview(admin, "ADMIN", spot, "ABUSE_REPORT").andExpect(status().isCreated()));
        long cases = count("moderation_cases");
        long links = count("sharer_case_links");

        for (String role : List.of("USER", "MODERATOR", "")) {
            UUID caller = UUID.randomUUID();
            for (ResultActions refused : List.of(
                    openFromCase(caller, role, spotCase, "ABUSE_REPORT"),
                    openFromReview(caller, role, spot, "ABUSE_REPORT"),
                    readLinks(caller, role, linked))) {
                refused.andExpect(status().isForbidden())
                        .andExpect(jsonPath("$.code").value("FORBIDDEN"))
                        .andExpect(result -> assertThat(result.getResponse().getContentAsString())
                                .doesNotContain(sharer.toString()));
            }
        }
        mockMvc.perform(post("/api/v1/moderation/cases/" + spotCase + "/sharer-cases")
                        .header("X-User-Roles", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"reason\":\"ABUSE_REPORT\"}"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("MISSING_USER_ID"));

        assertThat(count("moderation_cases")).isEqualTo(cases);
        assertThat(count("sharer_case_links")).isEqualTo(links);
    }

    @Test
    void whatCannotBeOpenedSaysWhyAndWritesNothing() throws Exception {
        long cases;
        sharedBy(admin, spot);
        UUID ownSpotCase = insertCase("PARKING_SPOT", spot, "OPEN");
        UUID nobodysSpotCase = insertCase("PARKING_SPOT", UUID.randomUUID(), "OPEN");
        UUID accountCase = insertCase("USER", UUID.randomUUID(), "OPEN");
        UUID othersSpot = sharedBy(UUID.randomUUID());
        cases = count("moderation_cases");
        long links = count("sharer_case_links");

        // Not even a super admin opens a case about themselves this way.
        for (String role : List.of("ADMIN", "SUPER_ADMIN")) {
            openFromCase(admin, role, ownSpotCase, "ABUSE_REPORT")
                    .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("OWN_SPOT_DECISION"));
            openFromReview(admin, role, spot, "ABUSE_REPORT")
                    .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("OWN_SPOT_DECISION"));
        }
        openFromCase(admin, "ADMIN", nobodysSpotCase, "ABUSE_REPORT")
                .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("SPOT_OWNER_UNKNOWN"));
        openFromReview(admin, "ADMIN", UUID.randomUUID(), "ABUSE_REPORT")
                .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("SPOT_OWNER_UNKNOWN"));
        openFromCase(admin, "ADMIN", UUID.randomUUID(), "ABUSE_REPORT")
                .andExpect(status().isNotFound()).andExpect(jsonPath("$.code").value("CASE_NOT_FOUND"));
        openFromCase(admin, "ADMIN", accountCase, "ABUSE_REPORT")
                .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("INVALID_CASE_STATE"));
        openFromReview(admin, "ADMIN", othersSpot, "AI_UNCERTAIN")
                .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("FORBIDDEN"));
        mockMvc.perform(post("/api/v1/moderation/spot-reviews/" + othersSpot + "/sharer-cases")
                        .headers(staff(admin, "ADMIN")).contentType(MediaType.APPLICATION_JSON).content("{}"))
                .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("VALIDATION_FAILED"));

        assertThat(count("moderation_cases")).isEqualTo(cases);
        assertThat(count("sharer_case_links")).isEqualTo(links);
    }

    @Test
    void anOpenCaseAboutTheAccountIsUsedAgainAndEveryStepLeavesARow() throws Exception {
        sharedBy(sharer, spot);
        UUID reported = insertCase("USER", sharer, "IN_REVIEW");
        UUID second = UUID.randomUUID();

        assertThat(idIn(openFromReview(admin, "ADMIN", spot, "ABUSE_REPORT")
                .andExpect(status().isOk())
                // What the reporters said stays: neither the reason nor the count is this step's to change.
                .andExpect(jsonPath("$.reason").value("SPAM_BEHAVIOR"))
                .andExpect(jsonPath("$.reportCount").value(1)))).isEqualTo(reported);
        assertThat(idIn(openFromReview(second, "ADMIN", spot, "FAKE_PHOTO").andExpect(status().isOk())))
                .isEqualTo(reported);

        // Why each administrator took the step stands beside the case's own reason.
        assertThat(links(reported)).extracting(link -> link.get("opened_by"), link -> link.get("reason"),
                        link -> link.get("opened_case"))
                .containsExactly(tuple(admin, "ABUSE_REPORT", false), tuple(second, "FAKE_PHOTO", false));
        assertThat(eventsAbout(reported)).isEmpty();
    }

    @Test
    void twoAdminsAtTheSameMomentOpenOneCase() throws Exception {
        for (int round = 0; round < 8; round++) {
            UUID owner = UUID.randomUUID();
            UUID sharedSpot = sharedBy(owner);
            UUID spotCase = insertCase("PARKING_SPOT", sharedSpot, "OPEN");
            CyclicBarrier together = new CyclicBarrier(2);
            ExecutorService pool = Executors.newFixedThreadPool(2);
            try {
                List<Future<MvcResult>> answers = Stream.of(UUID.randomUUID(), UUID.randomUUID())
                        .map(caller -> pool.submit(() -> {
                            together.await(10, SECONDS);
                            return openFromCase(caller, "ADMIN", spotCase, "ABUSE_REPORT").andReturn();
                        }))
                        .toList();

                assertThat(List.of(answers.get(0).get(30, SECONDS).getResponse().getStatus(),
                        answers.get(1).get(30, SECONDS).getResponse().getStatus())).containsExactlyInAnyOrder(201, 200);
            } finally {
                pool.shutdownNow();
            }
            List<UUID> accountCases = jdbc.queryForList("SELECT id FROM moderation_cases WHERE target_id = ?",
                    UUID.class, owner);
            assertThat(accountCases).hasSize(1);
            assertThat(links(accountCases.getFirst())).extracting(link -> link.get("opened_case"))
                    .containsExactlyInAnyOrder(true, false);
        }
    }

    @Test
    void adminsReadTheLinkFromBothCases() throws Exception {
        sharedBy(sharer, spot);
        UUID spotCase = insertCase("PARKING_SPOT", spot, "OPEN");
        UUID accountCase = idIn(openFromCase(admin, "ADMIN", spotCase, "ABUSE_REPORT").andExpect(status().isCreated()));
        openFromCase(UUID.randomUUID(), "ADMIN", spotCase, "ABUSE_REPORT").andExpect(status().isOk());

        for (UUID side : List.of(accountCase, spotCase)) {
            readLinks(UUID.randomUUID(), "SUPER_ADMIN", side)
                    .andExpect(status().isOk())
                    // The second administrator's step is recorded, but it is the same link.
                    .andExpect(jsonPath("$", hasSize(1)))
                    .andExpect(jsonPath("$[0].caseId").value(accountCase.toString()))
                    .andExpect(jsonPath("$[0].originCaseId").value(spotCase.toString()))
                    .andExpect(jsonPath("$[0].parkingSpotId").value(spot.toString()))
                    .andExpect(jsonPath("$[0].reason").value("ABUSE_REPORT"))
                    .andExpect(jsonPath("$[0].openedBy").value(admin.toString()))
                    .andExpect(jsonPath("$[0].openedAt").exists())
                    .andExpect(jsonPath("$[0].targetId").doesNotExist());
        }
        readLinks(admin, "ADMIN", insertCase("USER", UUID.randomUUID(), "OPEN"))
                .andExpect(status().isOk()).andExpect(jsonPath("$", hasSize(0)));
        readLinks(admin, "ADMIN", UUID.randomUUID())
                .andExpect(status().isNotFound()).andExpect(jsonPath("$.code").value("CASE_NOT_FOUND"));
    }

    /** As with the reports behind a case: who opened it is not for the administrator it is about. */
    @Test
    void anAdminDoesNotReadWhoOpenedACaseAboutThem() throws Exception {
        UUID colleague = UUID.randomUUID();
        sharedBy(colleague, spot);
        UUID spotCase = insertCase("PARKING_SPOT", spot, "OPEN");
        UUID accountCase = idIn(openFromCase(admin, "ADMIN", spotCase, "ABUSE_REPORT").andExpect(status().isCreated()));

        for (UUID side : List.of(accountCase, spotCase)) {
            readLinks(colleague, "ADMIN", side)
                    .andExpect(status().isForbidden())
                    .andExpect(jsonPath("$.code").value("OWN_CASE_DECISION"));
            // The only staff account can still handle everything, as elsewhere.
            readLinks(colleague, "SUPER_ADMIN", side)
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$", hasSize(1)));
        }
    }

    @Test
    void aSpotCaseOpenedLaterStillShowsTheLinkMadeFromTheReviewQueue() throws Exception {
        sharedBy(sharer, spot);
        UUID accountCase = idIn(openFromReview(admin, "ADMIN", spot, "ABUSE_REPORT").andExpect(status().isCreated()));

        readLinks(admin, "ADMIN", insertCase("PARKING_SPOT", spot, "RESOLVED"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$", hasSize(1)))
                .andExpect(jsonPath("$[0].caseId").value(accountCase.toString()))
                .andExpect(jsonPath("$[0].originCaseId").value(nullValue()));
    }

    /** Every case about the sharer that a spot led to, the newest first: an earlier one may be decided already. */
    @Test
    void aSpotShowsEachCaseItLedTo() throws Exception {
        sharedBy(sharer, spot);
        UUID spotCase = insertCase("PARKING_SPOT", spot, "OPEN");
        UUID first = idIn(openFromCase(admin, "ADMIN", spotCase, "ABUSE_REPORT").andExpect(status().isCreated()));
        jdbc.update("UPDATE moderation_cases SET status = 'RESOLVED', resolution_action = 'DEDUCT_POINTS' WHERE id = ?",
                first);
        UUID second = idIn(openFromCase(admin, "ADMIN", spotCase, "FAKE_PHOTO").andExpect(status().isCreated()));

        readLinks(admin, "ADMIN", spotCase)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$", hasSize(2)))
                .andExpect(jsonPath("$[0].caseId").value(second.toString()))
                .andExpect(jsonPath("$[1].caseId").value(first.toString()));
    }

    @Test
    void erasingTheSharerOrTheAdminLeavesNoIdOfTheirs() throws Exception {
        sharedBy(sharer, spot);
        UUID spotCase = insertCase("PARKING_SPOT", spot, "RESOLVED");
        UUID accountCase = idIn(openFromCase(admin, "ADMIN", spotCase, "ABUSE_REPORT").andExpect(status().isCreated()));

        erase(sharer);

        assertThat(caseRow(accountCase).get("target_id")).isEqualTo(AccountErasureHandler.ERASED_USER_SENTINEL);
        assertThat(links(accountCase)).singleElement()
                .satisfies(link -> assertThat(link.values()).doesNotContain(sharer));
        openFromCase(UUID.randomUUID(), "ADMIN", spotCase, "ABUSE_REPORT")
                .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("SPOT_OWNER_UNKNOWN"));

        erase(admin);

        assertThat(links(accountCase)).singleElement().satisfies(link -> assertThat(link.get("opened_by"))
                .isEqualTo(AccountErasureHandler.ERASED_USER_SENTINEL));
        // An erasure by the image before this table leaves the id stored; no answer shows it.
        jdbc.update("UPDATE sharer_case_links SET opened_by = ? WHERE case_id = ?", admin, accountCase);
        readLinks(UUID.randomUUID(), "ADMIN", accountCase)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].openedBy").value(AccountErasureHandler.ERASED_USER_SENTINEL.toString()));
        openFromReview(admin, "ADMIN", sharedBy(UUID.randomUUID()), "ABUSE_REPORT")
                .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("FORBIDDEN"));
    }

    private void erase(UUID user) {
        erasure.handle(new UserErasureRequestedEvent(UUID.randomUUID(), UUID.randomUUID(), user, EARLIER));
    }

    private ResultActions openFromCase(UUID caller, String roles, UUID caseId, String reason) throws Exception {
        return open("/api/v1/moderation/cases/" + caseId + "/sharer-cases", caller, roles, reason);
    }

    private ResultActions openFromReview(UUID caller, String roles, UUID spotId, String reason) throws Exception {
        return open("/api/v1/moderation/spot-reviews/" + spotId + "/sharer-cases", caller, roles, reason);
    }

    private ResultActions open(String path, UUID caller, String roles, String reason) throws Exception {
        return mockMvc.perform(post(path)
                .headers(staff(caller, roles))
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"reason\":\"" + reason + "\"}"));
    }

    private ResultActions readLinks(UUID caller, String roles, UUID caseId) throws Exception {
        return mockMvc.perform(get("/api/v1/moderation/cases/" + caseId + "/sharer-cases")
                .headers(staff(caller, roles)));
    }

    private static org.springframework.http.HttpHeaders staff(UUID caller, String roles) {
        org.springframework.http.HttpHeaders headers = new org.springframework.http.HttpHeaders();
        headers.set("X-User-Id", caller.toString());
        headers.set("X-User-Roles", roles);
        return headers;
    }

    private static UUID idIn(ResultActions answer) throws Exception {
        return UUID.fromString(com.jayway.jsonpath.JsonPath.read(
                answer.andReturn().getResponse().getContentAsString(), "$.id"));
    }

    private UUID sharedBy(UUID owner) {
        UUID sharedSpot = UUID.randomUUID();
        sharedBy(owner, sharedSpot);
        return sharedSpot;
    }

    private void sharedBy(UUID owner, UUID sharedSpot) {
        jdbc.update("INSERT INTO spot_owners (parking_spot_id, owner_user_id, created_at) VALUES (?, ?, ?)",
                sharedSpot, owner, Timestamp.from(EARLIER));
    }

    private UUID insertCase(String targetType, UUID targetId, String status) {
        UUID id = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO moderation_cases (id, target_type, target_id, reason, severity, status, report_count,
                                              opened_at, updated_at)
                VALUES (?, ?, ?, 'SPAM_BEHAVIOR', 'MEDIUM', ?, 1, ?, ?)
                """, id, targetType, targetId, status, Timestamp.from(EARLIER), Timestamp.from(EARLIER));
        return id;
    }

    private Map<String, Object> caseRow(UUID caseId) {
        return jdbc.queryForMap("SELECT * FROM moderation_cases WHERE id = ?", caseId);
    }

    private List<Map<String, Object>> links(UUID accountCase) {
        return jdbc.queryForList("SELECT * FROM sharer_case_links WHERE case_id = ? ORDER BY created_at", accountCase);
    }

    private List<String> eventsAbout(UUID accountCase) {
        return jdbc.queryForList("SELECT event_type FROM outbox_events WHERE aggregate_id = ?", String.class,
                accountCase);
    }

    private long count(String table) {
        Long rows = jdbc.queryForObject("SELECT COUNT(*) FROM " + table, Long.class);
        return rows == null ? 0 : rows;
    }
}
