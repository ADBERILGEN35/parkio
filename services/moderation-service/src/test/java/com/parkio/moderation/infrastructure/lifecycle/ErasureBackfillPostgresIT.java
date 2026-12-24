package com.parkio.moderation.infrastructure.lifecycle;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.moderation.application.AccountErasureHandler;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.lang.ref.Reference;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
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
 * Owner decision D-P7 at rest, on the real schema with synthetic data only. Erasures before D-P7 kept the erased
 * user's report and appeal text and left an erased staff member's id on their decisions and on the appeals they
 * resolved; the first erasure handler also kept the reporter's or appellant's own id on a row that would have
 * collided with a sentinel row. A case copy loaded before an erasure, saved after it without a version check, could
 * also write an erased id back into a case. The rows are written here as those erasures left them. One run deletes
 * the text and puts the sentinel in place of those ids, a second run changes nothing, and the dry run only counts.
 * Everything erasure keeps stays: the decisions and their notes, the appeals' resolutions and their notes, and every
 * row of a user who was not erased.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest
class ErasureBackfillPostgresIT {

    private static final UUID SENTINEL = AccountErasureHandler.ERASED_USER_SENTINEL;
    private static final Instant AT = Instant.parse("2026-11-02T10:00:00Z");
    private static final String REPORT_TEXT = "user_reports.description";
    private static final String APPEAL_NOTE = "appeals.note";
    private static final String REPORTER = "user_reports.reporter_user_id";
    private static final String APPELLANT = "appeals.appeal_user_id";
    private static final String APPEAL_RESOLVER = "appeals.resolver_moderator_id";
    private static final String DECISION_MODERATOR = "moderation_decisions.moderator_id";
    private static final String CASE_TARGET = "moderation_cases.target_id";
    private static final String CASE_OWNER = "moderation_cases.owner_user_id";
    private static final String CASE_ASSIGNEE = "moderation_cases.assigned_moderator_id";
    private static final String SHARER_CASE_OPENER = "sharer_case_links.opened_by";

    @Container
    static final PostgreSQLContainer<?> POSTGRES =
            new PostgreSQLContainer<>(DockerImageName.parse("postgres:16-alpine"))
                    .withDatabaseName("parkio_moderation_erasure_backfill_it")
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

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private ErasureBackfillJob scheduledJob;

    // Erased before D-P7.
    private final UUID erasedReporter = UUID.randomUUID();
    private final UUID erasedAppellant = UUID.randomUUID();
    private final UUID erasedStaff = UUID.randomUUID();
    private final UUID reporterKeptById = UUID.randomUUID();
    private final UUID appellantKeptById = UUID.randomUUID();
    // A case written back with their id after the erasure: about the user and naming them as its owner, and one
    // assigned to an erased staff member.
    private final UUID writtenBackUser = UUID.randomUUID();
    private final UUID writtenBackStaff = UUID.randomUUID();
    // Not erased.
    private final UUID liveUser = UUID.randomUUID();
    private final UUID liveStaff = UUID.randomUUID();

    private UUID reportKeptById;
    private UUID erasedAppellantsAppeal;
    private UUID appealKeptById;
    private UUID appealResolvedByErasedStaff;
    private UUID liveAppeal;
    private UUID decisionOfErasedStaff;
    private UUID decisionOfLiveStaff;
    private UUID caseWrittenBack;
    private UUID caseAssignedWrittenBack;
    private UUID liveCase;
    // Opened from a spot by a staff member whom an image from before the table erased, and by one still here.
    private UUID linkOfErasedStaff;
    private UUID linkOfLiveStaff;

    @BeforeEach
    void seed() {
        jdbc.execute("TRUNCATE appeals, user_reports, moderation_decisions, moderation_cases, erased_user_tombstones "
                + "CASCADE");
        for (UUID erased : List.of(erasedReporter, erasedAppellant, erasedStaff, reporterKeptById,
                appellantKeptById, writtenBackUser, writtenBackStaff)) {
            jdbc.update("INSERT INTO erased_user_tombstones (auth_user_id, erased_at) VALUES (?, ?)", erased,
                    Timestamp.from(AT));
        }
        // The erasure of that time moved the reporter's and the appellant's id to the sentinel and kept the text.
        UUID spot = UUID.randomUUID();
        report(SENTINEL, spot, "what the erased reporter wrote");
        report(SENTINEL, UUID.randomUUID(), "more of it");
        report(SENTINEL, UUID.randomUUID(), "and more");
        report(SENTINEL, UUID.randomUUID(), null);
        // The first handler did not move an id onto a row that collided with a sentinel row: the id stayed.
        reportKeptById = report(reporterKeptById, spot, "kept with the reporter's own id");
        report(liveUser, spot, "a live reporter's words");

        UUID first = accountCase(SENTINEL);
        UUID second = accountCase(liveUser);
        UUID third = accountCase(liveUser);
        erasedAppellantsAppeal = appeal(first, SENTINEL, "the erased appellant's words", liveStaff,
                "accepted after a look");
        appealKeptById = appeal(first, appellantKeptById, "kept with the appellant's own id", liveStaff, "stands");
        appealResolvedByErasedStaff = appeal(second, liveUser, "a live appellant's words", erasedStaff,
                "the erased staff member's resolution note");
        liveAppeal = appeal(third, liveUser, "a live appellant's other words", liveStaff, "stands");
        decisionOfErasedStaff = decision(first, erasedStaff, "the erased staff member's decision note");
        decisionOfLiveStaff = decision(second, liveStaff, "a live staff member's decision note");
        caseWrittenBack = openCase("USER", writtenBackUser, writtenBackUser, liveStaff);
        caseAssignedWrittenBack = openCase("PARKING_SPOT", UUID.randomUUID(), null, writtenBackStaff);
        liveCase = openCase("USER", liveUser, liveUser, liveStaff);
        linkOfErasedStaff = sharerCaseLink(liveCase, erasedStaff);
        linkOfLiveStaff = sharerCaseLink(liveCase, liveStaff);
    }

    @Test
    void oneRunDeletesTheTextAndReplacesTheIdsAnEarlierErasureLeft() {
        Map<UUID, Long> versions = appealVersions();

        Map<String, Long> changed = job(false, 2).run();

        assertThat(changed).containsExactly(Map.entry(REPORT_TEXT, 4L), Map.entry(APPEAL_NOTE, 2L),
                Map.entry(REPORTER, 1L), Map.entry(APPELLANT, 1L), Map.entry(APPEAL_RESOLVER, 1L),
                Map.entry(DECISION_MODERATOR, 1L), Map.entry(CASE_TARGET, 1L), Map.entry(CASE_OWNER, 1L),
                Map.entry(CASE_ASSIGNEE, 1L), Map.entry(SHARER_CASE_OPENER, 1L));
        assertThat(jdbc.queryForList("SELECT description FROM user_reports WHERE description IS NOT NULL",
                String.class)).containsExactly("a live reporter's words");
        assertThat(jdbc.queryForObject("SELECT reporter_user_id FROM user_reports WHERE id = ?", UUID.class,
                reportKeptById)).isEqualTo(SENTINEL);
        assertThat(appeal(erasedAppellantsAppeal)).containsEntry("note", null)
                .containsEntry("appeal_user_id", SENTINEL)
                .containsEntry("resolver_moderator_id", liveStaff)
                .containsEntry("resolution_note", "accepted after a look");
        assertThat(appeal(appealKeptById)).containsEntry("note", null)
                .containsEntry("appeal_user_id", SENTINEL)
                .containsEntry("resolution_note", "stands");
        assertThat(appeal(appealResolvedByErasedStaff)).containsEntry("note", "a live appellant's words")
                .containsEntry("appeal_user_id", liveUser)
                .containsEntry("resolver_moderator_id", SENTINEL)
                .containsEntry("resolution_note", "the erased staff member's resolution note");
        assertThat(appeal(liveAppeal)).containsEntry("note", "a live appellant's other words")
                .containsEntry("resolver_moderator_id", liveStaff);
        assertThat(decision(decisionOfErasedStaff)).containsEntry("moderator_id", SENTINEL)
                .containsEntry("note", "the erased staff member's decision note");
        assertThat(decision(decisionOfLiveStaff)).containsEntry("moderator_id", liveStaff);
        // One new version for each column changed.
        assertThat(caseRow(caseWrittenBack)).containsEntry("target_id", SENTINEL)
                .containsEntry("owner_user_id", SENTINEL)
                .containsEntry("assigned_moderator_id", liveStaff)
                .containsEntry("version", 2L);
        assertThat(caseRow(caseAssignedWrittenBack)).containsEntry("owner_user_id", null)
                .containsEntry("assigned_moderator_id", SENTINEL)
                .containsEntry("version", 1L);
        assertThat(caseRow(liveCase)).containsEntry("target_id", liveUser)
                .containsEntry("owner_user_id", liveUser)
                .containsEntry("assigned_moderator_id", liveStaff)
                .containsEntry("version", 0L);
        assertThat(sharerCaseLink(linkOfErasedStaff)).containsEntry("opened_by", SENTINEL)
                .containsEntry("case_id", liveCase);
        assertThat(sharerCaseLink(linkOfLiveStaff)).containsEntry("opened_by", liveStaff);
        assertThat(jdbc.queryForList("SELECT DISTINCT reporter_user_id FROM user_reports WHERE reporter_user_id IN "
                + "(SELECT auth_user_id FROM erased_user_tombstones)", UUID.class)).isEmpty();
        // A copy of a changed appeal loaded before the run cannot write the old values back.
        Map<UUID, Long> after = appealVersions();
        assertThat(after.get(erasedAppellantsAppeal)).isGreaterThan(versions.get(erasedAppellantsAppeal));
        assertThat(after.get(appealKeptById)).isGreaterThan(versions.get(appealKeptById));
        assertThat(after.get(appealResolvedByErasedStaff)).isGreaterThan(versions.get(appealResolvedByErasedStaff));
        assertThat(after.get(liveAppeal)).isEqualTo(versions.get(liveAppeal));
    }

    @Test
    void aSecondRunChangesNothing() {
        ErasureBackfillJob job = job(false, 500);
        job.run();
        List<Map<String, Object>> afterFirst = snapshot();

        assertThat(job.run()).containsExactly(Map.entry(REPORT_TEXT, 0L), Map.entry(APPEAL_NOTE, 0L),
                Map.entry(REPORTER, 0L), Map.entry(APPELLANT, 0L), Map.entry(APPEAL_RESOLVER, 0L),
                Map.entry(DECISION_MODERATOR, 0L), Map.entry(CASE_TARGET, 0L), Map.entry(CASE_OWNER, 0L),
                Map.entry(CASE_ASSIGNEE, 0L), Map.entry(SHARER_CASE_OPENER, 0L));
        assertThat(snapshot()).isEqualTo(afterFirst);
    }

    @Test
    void theDryRunCountsEachColumnAndChangesNothing() {
        SimpleMeterRegistry registry = new SimpleMeterRegistry();
        List<Map<String, Object>> before = snapshot();

        // Micrometer holds the source of a gauge weakly, so the job must stay reachable until the last gauge is read.
        ErasureBackfillJob job = new ErasureBackfillJob(jdbc, registry, true, true, 500, 50);
        Map<String, Long> counted = job.run();

        assertThat(counted).containsExactly(Map.entry(REPORT_TEXT, 4L), Map.entry(APPEAL_NOTE, 2L),
                Map.entry(REPORTER, 1L), Map.entry(APPELLANT, 1L), Map.entry(APPEAL_RESOLVER, 1L),
                Map.entry(DECISION_MODERATOR, 1L), Map.entry(CASE_TARGET, 1L), Map.entry(CASE_OWNER, 1L),
                Map.entry(CASE_ASSIGNEE, 1L), Map.entry(SHARER_CASE_OPENER, 1L));
        assertThat(snapshot()).isEqualTo(before);
        assertThat(candidates(registry, REPORT_TEXT)).isEqualTo(4.0);
        assertThat(candidates(registry, APPEAL_NOTE)).isEqualTo(2.0);
        assertThat(candidates(registry, DECISION_MODERATOR)).isEqualTo(1.0);
        assertThat(candidates(registry, CASE_TARGET)).isEqualTo(1.0);
        assertThat(candidates(registry, CASE_OWNER)).isEqualTo(1.0);
        assertThat(candidates(registry, CASE_ASSIGNEE)).isEqualTo(1.0);
        assertThat(candidates(registry, SHARER_CASE_OPENER)).isEqualTo(1.0);
        Reference.reachabilityFence(job);
    }

    /** The service runs the job with its shipped settings: on, in dry run. */
    @Test
    void theServiceShipsItInDryRun() {
        List<Map<String, Object>> before = snapshot();

        assertThat(scheduledJob.run()).containsEntry(REPORT_TEXT, 4L).containsEntry(DECISION_MODERATOR, 1L)
                .containsEntry(CASE_ASSIGNEE, 1L);
        assertThat(snapshot()).isEqualTo(before);
    }

    @Test
    void switchedOffItCountsNothingAndChangesNothing() {
        List<Map<String, Object>> before = snapshot();

        assertThat(new ErasureBackfillJob(jdbc, new SimpleMeterRegistry(), false, false, 500, 50).run())
                .containsExactly(Map.entry(REPORT_TEXT, 0L), Map.entry(APPEAL_NOTE, 0L), Map.entry(REPORTER, 0L),
                        Map.entry(APPELLANT, 0L), Map.entry(APPEAL_RESOLVER, 0L), Map.entry(DECISION_MODERATOR, 0L),
                        Map.entry(CASE_TARGET, 0L), Map.entry(CASE_OWNER, 0L), Map.entry(CASE_ASSIGNEE, 0L),
                        Map.entry(SHARER_CASE_OPENER, 0L));
        assertThat(snapshot()).isEqualTo(before);
    }

    /**
     * A run stops after its batch cap, the columns in order, and the next run goes on where it stopped: with one row
     * per batch and three batches, the first run deletes three report descriptions and reaches no other column.
     */
    @Test
    void aRunStopsAtItsBatchCapAndTheNextRunGoesOn() {
        Map<String, Long> first = new ErasureBackfillJob(jdbc, new SimpleMeterRegistry(), true, false, 1, 3).run();

        assertThat(first).containsExactly(Map.entry(REPORT_TEXT, 3L), Map.entry(APPEAL_NOTE, 0L),
                Map.entry(REPORTER, 0L), Map.entry(APPELLANT, 0L), Map.entry(APPEAL_RESOLVER, 0L),
                Map.entry(DECISION_MODERATOR, 0L), Map.entry(CASE_TARGET, 0L), Map.entry(CASE_OWNER, 0L),
                Map.entry(CASE_ASSIGNEE, 0L), Map.entry(SHARER_CASE_OPENER, 0L));
        // The erased reporters' fourth description is left for the next run, beside the live reporter's words.
        assertThat(jdbc.queryForObject("SELECT count(*) FROM user_reports WHERE description IS NOT NULL",
                Long.class)).isEqualTo(2L);

        assertThat(job(false, 500).run()).containsExactly(Map.entry(REPORT_TEXT, 1L), Map.entry(APPEAL_NOTE, 2L),
                Map.entry(REPORTER, 1L), Map.entry(APPELLANT, 1L), Map.entry(APPEAL_RESOLVER, 1L),
                Map.entry(DECISION_MODERATOR, 1L), Map.entry(CASE_TARGET, 1L), Map.entry(CASE_OWNER, 1L),
                Map.entry(CASE_ASSIGNEE, 1L), Map.entry(SHARER_CASE_OPENER, 1L));
    }

    /**
     * No tombstone names the sentinel. If one ever did, the rows already moved to the sentinel would still match no
     * column: the counts stay as without it, a run with one row per batch ends, and the next run changes nothing.
     */
    @Test
    void aTombstoneOfTheSentinelMatchesNoRow() {
        jdbc.update("INSERT INTO erased_user_tombstones (auth_user_id, erased_at) VALUES (?, ?)", SENTINEL,
                Timestamp.from(AT));

        assertThat(job(true, 500).run()).containsExactly(Map.entry(REPORT_TEXT, 4L), Map.entry(APPEAL_NOTE, 2L),
                Map.entry(REPORTER, 1L), Map.entry(APPELLANT, 1L), Map.entry(APPEAL_RESOLVER, 1L),
                Map.entry(DECISION_MODERATOR, 1L), Map.entry(CASE_TARGET, 1L), Map.entry(CASE_OWNER, 1L),
                Map.entry(CASE_ASSIGNEE, 1L), Map.entry(SHARER_CASE_OPENER, 1L));
        assertThat(job(false, 1).run()).containsExactly(Map.entry(REPORT_TEXT, 4L), Map.entry(APPEAL_NOTE, 2L),
                Map.entry(REPORTER, 1L), Map.entry(APPELLANT, 1L), Map.entry(APPEAL_RESOLVER, 1L),
                Map.entry(DECISION_MODERATOR, 1L), Map.entry(CASE_TARGET, 1L), Map.entry(CASE_OWNER, 1L),
                Map.entry(CASE_ASSIGNEE, 1L), Map.entry(SHARER_CASE_OPENER, 1L));
        List<Map<String, Object>> afterFirst = snapshot();
        assertThat(job(false, 1).run()).containsExactly(Map.entry(REPORT_TEXT, 0L), Map.entry(APPEAL_NOTE, 0L),
                Map.entry(REPORTER, 0L), Map.entry(APPELLANT, 0L), Map.entry(APPEAL_RESOLVER, 0L),
                Map.entry(DECISION_MODERATOR, 0L), Map.entry(CASE_TARGET, 0L), Map.entry(CASE_OWNER, 0L),
                Map.entry(CASE_ASSIGNEE, 0L), Map.entry(SHARER_CASE_OPENER, 0L));
        assertThat(snapshot()).isEqualTo(afterFirst);
    }

    private ErasureBackfillJob job(boolean dryRun, int batchSize) {
        return new ErasureBackfillJob(jdbc, new SimpleMeterRegistry(), true, dryRun, batchSize, 50);
    }

    private static double candidates(SimpleMeterRegistry registry, String column) {
        return registry.get(ErasureBackfillJob.DRY_RUN_CANDIDATES).tag("column", column).gauge().value();
    }

    private UUID report(UUID reporter, UUID spot, String description) {
        UUID id = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO user_reports (id, reporter_user_id, target_type, target_id, reason, description, created_at)
                VALUES (?, ?, 'PARKING_SPOT', ?, 'OLD_PHOTO', ?, ?)
                """, id, reporter, spot, description, Timestamp.from(AT));
        return id;
    }

    private UUID accountCase(UUID user) {
        UUID id = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO moderation_cases (id, target_type, target_id, reason, severity, status, report_count,
                                              resolution_action, opened_at, updated_at, resolved_at)
                VALUES (?, 'USER', ?, 'ABUSE_REPORT', 'HIGH', 'RESOLVED', 1, 'SUSPEND_USER', ?, ?, ?)
                """, id, user, Timestamp.from(AT), Timestamp.from(AT), Timestamp.from(AT));
        return id;
    }

    private UUID appeal(UUID caseId, UUID appellant, String note, UUID resolver, String resolutionNote) {
        UUID id = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO appeals (id, appeal_user_id, case_id, note, status, resolver_moderator_id,
                                     resolution_note, created_at, resolved_at)
                VALUES (?, ?, ?, ?, 'ACCEPTED', ?, ?, ?, ?)
                """, id, appellant, caseId, note, resolver, resolutionNote, Timestamp.from(AT), Timestamp.from(AT));
        return id;
    }

    private UUID decision(UUID caseId, UUID moderator, String note) {
        UUID id = UUID.randomUUID();
        jdbc.update("INSERT INTO moderation_decisions (id, case_id, moderator_id, action, note, created_at) "
                + "VALUES (?, ?, ?, 'SUSPEND_USER', ?, ?)", id, caseId, moderator, note, Timestamp.from(AT));
        return id;
    }

    private UUID openCase(String targetType, UUID target, UUID owner, UUID assignee) {
        UUID id = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO moderation_cases (id, target_type, target_id, reason, severity, status, report_count,
                                              owner_user_id, assigned_moderator_id, opened_at, updated_at)
                VALUES (?, ?, ?, 'ABUSE_REPORT', 'HIGH', 'IN_REVIEW', 1, ?, ?, ?, ?)
                """, id, targetType, target, owner, assignee, Timestamp.from(AT), Timestamp.from(AT));
        return id;
    }

    private UUID sharerCaseLink(UUID accountCase, UUID openedBy) {
        UUID id = UUID.randomUUID();
        jdbc.update("INSERT INTO sharer_case_links (id, case_id, parking_spot_id, reason, opened_by, opened_case, "
                + "created_at) VALUES (?, ?, ?, 'ABUSE_REPORT', ?, true, ?)", id, accountCase, UUID.randomUUID(),
                openedBy, Timestamp.from(AT));
        return id;
    }

    private Map<String, Object> sharerCaseLink(UUID id) {
        return jdbc.queryForMap("SELECT * FROM sharer_case_links WHERE id = ?", id);
    }

    private Map<String, Object> caseRow(UUID id) {
        return jdbc.queryForMap("SELECT * FROM moderation_cases WHERE id = ?", id);
    }

    private Map<String, Object> appeal(UUID id) {
        return jdbc.queryForMap("SELECT * FROM appeals WHERE id = ?", id);
    }

    private Map<String, Object> decision(UUID id) {
        return jdbc.queryForMap("SELECT * FROM moderation_decisions WHERE id = ?", id);
    }

    private Map<UUID, Long> appealVersions() {
        Map<UUID, Long> versions = new HashMap<>();
        jdbc.query("SELECT id, version FROM appeals",
                rs -> {
                    versions.put(rs.getObject("id", UUID.class), rs.getLong("version"));
                });
        return versions;
    }

    private List<Map<String, Object>> snapshot() {
        List<Map<String, Object>> rows = new ArrayList<>();
        rows.addAll(jdbc.queryForList("SELECT * FROM user_reports ORDER BY id"));
        rows.addAll(jdbc.queryForList("SELECT * FROM appeals ORDER BY id"));
        rows.addAll(jdbc.queryForList("SELECT * FROM moderation_decisions ORDER BY id"));
        rows.addAll(jdbc.queryForList("SELECT * FROM moderation_cases ORDER BY id"));
        rows.addAll(jdbc.queryForList("SELECT * FROM sharer_case_links ORDER BY id"));
        return rows;
    }
}
