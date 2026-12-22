package com.parkio.gamification.application;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.parkio.gamification.application.event.ModerationCaseResolvedEvent;
import com.parkio.gamification.application.event.ModerationDecisionReversedEvent;
import com.parkio.gamification.application.event.ParkingSpotClaimUndoneEvent;
import com.parkio.gamification.application.event.ParkingSpotClaimedEvent;
import com.parkio.gamification.application.event.ParkingSpotRejectedByModeratorEvent;
import com.parkio.gamification.application.event.ParkingSpotRejectionAppliedEvent;
import com.parkio.gamification.application.event.UserErasureRequestedEvent;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/**
 * Refunds and the trust ledger on PostgreSQL with the Flyway schema (V20, V21): refund rows, the
 * one-refund-per-row index, the ledger queries, reversals handled before what they reverse,
 * erasure of the new rows, and no contribution snapshot per point change.
 */
@Tag("integration")
@SpringBootTest
@Testcontainers(disabledWithoutDocker = true)
class RefundsAndTrustLedgerPostgresIT {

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

    private static final Instant T0 = Instant.parse("2026-12-10T10:00:00Z");

    @Autowired private GamificationApplicationService service;
    @Autowired private AccountErasureHandler erasure;
    @Autowired private JdbcTemplate jdbc;

    @BeforeEach
    void clean() {
        jdbc.update("DELETE FROM spot_rejection_penalties");
        jdbc.update("DELETE FROM point_transactions");
        jdbc.update("DELETE FROM trust_adjustments");
        jdbc.update("DELETE FROM trust_scores");
        jdbc.update("DELETE FROM user_level_progress");
        jdbc.update("DELETE FROM contribution_snapshots");
        jdbc.update("DELETE FROM appeal_reversals");
        jdbc.update("DELETE FROM claim_undo_marks");
    }

    @Test
    void acceptedSpotAppealWritesOneRefundRowAndOneTrustRefund() {
        UUID owner = UUID.randomUUID();
        UUID spot = UUID.randomUUID();
        UUID caseId = UUID.randomUUID();
        jdbc.update("INSERT INTO user_level_progress (user_id, total_points) VALUES (?, 60)", owner);
        rejectedByModerator(spot, owner);
        assertThat(total(owner)).isEqualTo(35);
        assertThat(trust(owner)).isEqualTo(90);

        service.handleModerationDecisionReversed(reversal(caseId, owner, "PARKING_SPOT", spot, "REJECT"));
        service.handleModerationDecisionReversed(reversal(caseId, owner, "PARKING_SPOT", spot, "REJECT"));

        assertThat(total(owner)).isEqualTo(60);
        assertThat(trust(owner)).isEqualTo(100);
        Map<String, Object> refund = jdbc.queryForMap("""
                SELECT r.source_type, r.direction, r.points, r.related_case_id
                FROM point_transactions r JOIN point_transactions p ON r.reverses_transaction_id = p.id
                WHERE r.user_id = ? AND p.idempotency_key = ?
                """, owner, "spot:" + spot + ":PARKING_REJECTED_OWNER");
        assertThat(refund.get("source_type")).isEqualTo("PENALTY_ILLEGAL_RISK");
        assertThat(refund.get("direction")).isEqualTo("EARNED");
        assertThat(refund.get("points")).isEqualTo(25L);
        assertThat(refund.get("related_case_id")).isEqualTo(caseId);
        assertThat(count("SELECT count(*) FROM point_transactions WHERE user_id = ?", owner)).isEqualTo(2);
        assertThat(jdbc.queryForList("""
                SELECT delta_applied FROM trust_adjustments WHERE user_id = ? ORDER BY created_at, delta_applied
                """, Integer.class, owner)).containsExactlyInAnyOrder(-10, 10);
    }

    @Test
    void aSecondRefundOfTheSameRowIsRefusedByTheSchema() {
        UUID user = UUID.randomUUID();
        UUID penalty = UUID.randomUUID();
        insertRow(UUID.randomUUID(), user, "refund:" + penalty, penalty);

        assertThatThrownBy(() -> insertRow(UUID.randomUUID(), user, "refund-again:" + penalty, penalty))
                .isInstanceOf(DataIntegrityViolationException.class);
    }

    @Test
    void caseDeductionAndTrustPenaltyAreRecordedWithTheCaseAndGivenBack() {
        UUID target = UUID.randomUUID();
        UUID pointsCase = UUID.randomUUID();
        UUID trustCase = UUID.randomUUID();
        jdbc.update("INSERT INTO user_level_progress (user_id, total_points) VALUES (?, 40)", target);
        service.handleModerationCaseResolved(new ModerationCaseResolvedEvent(UUID.randomUUID(), pointsCase, "USER",
                target, "DEDUCT_POINTS", "SPAM_BEHAVIOR", UUID.randomUUID(), T0));
        service.handleModerationCaseResolved(new ModerationCaseResolvedEvent(UUID.randomUUID(), trustCase, "USER",
                target, "REDUCE_TRUST", "ABUSE_REPORT", UUID.randomUUID(), T0));
        assertThat(total(target)).isEqualTo(25);
        assertThat(trust(target)).isEqualTo(85);
        assertThat(count("SELECT count(*) FROM point_transactions WHERE related_case_id = ?", pointsCase)).isOne();
        assertThat(count("SELECT count(*) FROM trust_adjustments WHERE related_case_id = ?", trustCase)).isOne();

        service.handleModerationDecisionReversed(reversal(pointsCase, target, "USER", target, "DEDUCT_POINTS"));
        service.handleModerationDecisionReversed(reversal(trustCase, target, "USER", target, "REDUCE_TRUST"));
        service.handleModerationDecisionReversed(reversal(trustCase, target, "USER", target, "REDUCE_TRUST"));

        assertThat(total(target)).isEqualTo(40);
        assertThat(trust(target)).isEqualTo(100);
    }

    @Test
    void claimUndoneClaimedAgainAndUndoneAgainLeavesTheRightTotals() {
        UUID owner = UUID.randomUUID();
        UUID first = UUID.randomUUID();
        UUID second = UUID.randomUUID();
        UUID spot = UUID.randomUUID();
        jdbc.update("INSERT INTO trust_scores (user_id, score) VALUES (?, 50)", owner);

        service.handleParkingSpotClaimed(new ParkingSpotClaimedEvent(UUID.randomUUID(), spot, owner, first, T0));
        ParkingSpotClaimUndoneEvent firstUndo = undo(spot, owner, first);
        service.handleParkingSpotClaimUndone(firstUndo);
        service.handleParkingSpotClaimed(new ParkingSpotClaimedEvent(UUID.randomUUID(), spot, owner, second,
                T0.plusSeconds(120)));
        assertThat(total(owner)).isEqualTo(30);
        assertThat(total(second)).isEqualTo(10);

        jdbc.update("DELETE FROM inbox_events WHERE id = ?", firstUndo.eventId());
        service.handleParkingSpotClaimUndone(firstUndo);
        assertThat(total(owner)).isEqualTo(30);

        ParkingSpotClaimUndoneEvent secondUndo = undo(spot, owner, second);
        service.handleParkingSpotClaimUndone(secondUndo);
        jdbc.update("DELETE FROM inbox_events WHERE id = ?", secondUndo.eventId());
        service.handleParkingSpotClaimUndone(secondUndo);

        assertThat(total(owner)).isZero();
        assertThat(total(first)).isZero();
        assertThat(total(second)).isZero();
        assertThat(trust(owner)).isEqualTo(50);
        assertThat(count("SELECT count(*) FROM point_transactions WHERE related_spot_id = ? "
                + "AND reverses_transaction_id IS NOT NULL", spot)).isEqualTo(4);
    }

    @Test
    void appliedAfterEndRejectionChargesOnceOnTheRealSchema() {
        UUID owner = UUID.randomUUID();
        UUID spot = UUID.randomUUID();
        jdbc.update("INSERT INTO user_level_progress (user_id, total_points) VALUES (?, 60)", owner);

        service.handleParkingSpotRejectedByModerator(decision(spot, owner));
        service.handleParkingSpotRejectionApplied(new ParkingSpotRejectionAppliedEvent(UUID.randomUUID(), spot,
                owner, "MODERATOR", "MANUAL_MODERATOR_REJECTION", true, T0.plusSeconds(1)));
        service.handleParkingSpotRejectionApplied(new ParkingSpotRejectionAppliedEvent(UUID.randomUUID(), spot,
                owner, "MODERATOR", "MANUAL_MODERATOR_REJECTION", true, T0.plusSeconds(2)));

        assertThat(total(owner)).isEqualTo(35);
        assertThat(trust(owner)).isEqualTo(90);
    }

    @Test
    void aPointChangeWritesNoContributionSnapshot() {
        UUID owner = UUID.randomUUID();

        service.handleParkingSpotClaimed(new ParkingSpotClaimedEvent(UUID.randomUUID(), UUID.randomUUID(), owner,
                UUID.randomUUID(), T0));

        assertThat(total(owner)).isEqualTo(30);
        assertThat(count("SELECT count(*) FROM contribution_snapshots WHERE user_id = ?", owner)).isZero();
        assertThat(count("SELECT count(*) FROM outbox_events WHERE aggregate_id = ? "
                + "AND event_type = 'ContributionScoreUpdated'", owner)).isZero();
    }

    @Test
    void spotAppealHandledBeforeTheRejectionChargesNothingAlsoAfterTheInboxAndRejectionRowsAreGone() {
        UUID owner = UUID.randomUUID();
        UUID spot = UUID.randomUUID();
        jdbc.update("INSERT INTO user_level_progress (user_id, total_points) VALUES (?, 60)", owner);
        ModerationDecisionReversedEvent accepted = reversal(UUID.randomUUID(), owner, "PARKING_SPOT", spot, "REJECT");
        ParkingSpotRejectedByModeratorEvent decided = decision(spot, owner);
        ParkingSpotRejectionAppliedEvent applied = new ParkingSpotRejectionAppliedEvent(UUID.randomUUID(), spot,
                owner, "MODERATOR", "MANUAL_MODERATOR_REJECTION", false, T0.plusSeconds(1));

        service.handleModerationDecisionReversed(accepted);
        service.handleParkingSpotRejectedByModerator(decided);
        service.handleParkingSpotRejectionApplied(applied);
        jdbc.update("DELETE FROM inbox_events");
        jdbc.update("DELETE FROM spot_rejection_penalties");
        service.handleParkingSpotRejectedByModerator(decided);
        service.handleParkingSpotRejectionApplied(applied);
        service.handleModerationDecisionReversed(accepted);

        assertThat(total(owner)).isEqualTo(60);
        assertThat(trust(owner)).isEqualTo(100);
        assertThat(count("SELECT count(*) FROM point_transactions WHERE user_id = ?", owner)).isZero();
        assertThat(count("SELECT count(*) FROM trust_adjustments WHERE user_id = ?", owner)).isZero();
        assertThat(count("SELECT count(*) FROM appeal_reversals WHERE spot_id = ?", spot)).isOne();
    }

    @Test
    void caseAppealsHandledBeforeTheirPenaltiesEndWhereTheOtherOrderEnds() {
        UUID target = UUID.randomUUID();
        UUID pointsCase = UUID.randomUUID();
        UUID trustCase = UUID.randomUUID();
        jdbc.update("INSERT INTO user_level_progress (user_id, total_points) VALUES (?, 40)", target);
        jdbc.update("INSERT INTO trust_scores (user_id, score) VALUES (?, 95)", target);
        ModerationCaseResolvedEvent deduct = new ModerationCaseResolvedEvent(UUID.randomUUID(), pointsCase, "USER",
                target, "DEDUCT_POINTS", "SPAM_BEHAVIOR", UUID.randomUUID(), T0);
        ModerationCaseResolvedEvent reduce = new ModerationCaseResolvedEvent(UUID.randomUUID(), trustCase, "USER",
                target, "REDUCE_TRUST", "ABUSE_REPORT", UUID.randomUUID(), T0);

        service.handleModerationDecisionReversed(reversal(pointsCase, target, "USER", target, "DEDUCT_POINTS"));
        service.handleModerationDecisionReversed(reversal(trustCase, target, "USER", target, "REDUCE_TRUST"));
        assertThat(trust(target)).isEqualTo(95); // nothing was taken yet, so nothing is given
        service.handleModerationCaseResolved(deduct);
        service.handleModerationCaseResolved(reduce);
        jdbc.update("DELETE FROM inbox_events");
        service.handleModerationCaseResolved(deduct);
        service.handleModerationCaseResolved(reduce);
        service.handleModerationDecisionReversed(reversal(trustCase, target, "USER", target, "REDUCE_TRUST"));

        assertThat(total(target)).isEqualTo(40);
        assertThat(trust(target)).isEqualTo(95);
        assertThat(count("SELECT count(*) FROM point_transactions WHERE user_id = ?", target)).isZero();
        assertThat(count("SELECT count(*) FROM trust_adjustments WHERE user_id = ?", target)).isZero();
    }

    @Test
    void casesDecidedBeforeTheLedgerMigrationRanGetTheRuleAmountBackOnce() {
        Instant ledgerStart = jdbc.queryForObject("SELECT started_at FROM trust_ledger_start WHERE id = 1",
                java.sql.Timestamp.class).toInstant();
        UUID target = UUID.randomUUID();
        jdbc.update("INSERT INTO user_level_progress (user_id, total_points) VALUES (?, 10)", target);
        jdbc.update("INSERT INTO trust_scores (user_id, score) VALUES (?, 60)", target);
        UUID pointsCase = UUID.randomUUID();
        UUID trustCase = UUID.randomUUID();
        Instant decided = ledgerStart.minusSeconds(86_400);

        for (int round = 0; round < 2; round++) {
            service.handleModerationDecisionReversed(new ModerationDecisionReversedEvent(UUID.randomUUID(),
                    UUID.randomUUID(), pointsCase, target, "USER", target, "DEDUCT_POINTS", T0, "SPAM_BEHAVIOR",
                    decided));
            service.handleModerationDecisionReversed(new ModerationDecisionReversedEvent(UUID.randomUUID(),
                    UUID.randomUUID(), trustCase, target, "USER", target, "REDUCE_TRUST", T0, "ABUSE_REPORT",
                    decided));
            jdbc.update("DELETE FROM inbox_events");
        }

        assertThat(total(target)).isEqualTo(25); // SPAM rule: 15
        assertThat(trust(target)).isEqualTo(75); // REDUCE_TRUST rule: 15
        assertThat(count("SELECT count(*) FROM point_transactions WHERE related_case_id = ?", pointsCase)).isOne();
    }

    @Test
    void aRejectionBeforePublicationChargesNothingAndItsAppealLeavesNoMark() {
        UUID owner = UUID.randomUUID();
        UUID spot = UUID.randomUUID();
        UUID caseId = UUID.randomUUID();
        jdbc.update("INSERT INTO user_level_progress (user_id, total_points) VALUES (?, 60)", owner);
        service.handleParkingSpotRejectionApplied(new ParkingSpotRejectionAppliedEvent(UUID.randomUUID(), spot,
                owner, "MODERATOR", "MANUAL_MODERATOR_REJECTION", false, T0.plusSeconds(1), false));
        service.handleParkingSpotRejectedByModerator(decision(spot, owner));
        service.handleParkingSpotRejectionApplied(new ParkingSpotRejectionAppliedEvent(UUID.randomUUID(), spot,
                owner, "MODERATOR", "MANUAL_MODERATOR_REJECTION", false, T0.plusSeconds(2), true));
        service.handleModerationDecisionReversed(reversal(caseId, owner, "PARKING_SPOT", spot, "REJECT"));

        assertThat(total(owner)).isEqualTo(60);
        assertThat(trust(owner)).isEqualTo(100);
        assertThat(count("SELECT count(*) FROM point_transactions WHERE user_id = ?", owner)).isZero();
        assertThat(count("SELECT count(*) FROM appeal_reversals WHERE case_id = ?", caseId)).isZero();
    }

    @Test
    void claimUndoHandledBeforeTheClaimLeavesNoRewardAlsoAfterTheInboxIsGone() {
        UUID owner = UUID.randomUUID();
        UUID claimer = UUID.randomUUID();
        UUID spot = UUID.randomUUID();
        jdbc.update("INSERT INTO trust_scores (user_id, score) VALUES (?, 50)", owner);
        ParkingSpotClaimUndoneEvent undone = undo(spot, owner, claimer);
        ParkingSpotClaimedEvent claimed = new ParkingSpotClaimedEvent(UUID.randomUUID(), spot, owner, claimer,
                T0.plusMillis(3));

        service.handleParkingSpotClaimUndone(undone);
        service.handleParkingSpotClaimed(claimed);
        jdbc.update("DELETE FROM inbox_events");
        service.handleParkingSpotClaimed(claimed);
        service.handleParkingSpotClaimUndone(undone);

        assertThat(total(owner)).isZero();
        assertThat(total(claimer)).isZero();
        assertThat(trust(owner)).isEqualTo(50);
        assertThat(count("SELECT count(*) FROM point_transactions WHERE related_spot_id = ?", spot)).isZero();
        assertThat(count("SELECT count(*) FROM claim_undo_marks WHERE consumed_by_event_id = ?", claimed.eventId()))
                .isOne();

        // The same driver claiming the spot again later earns as usual.
        service.handleParkingSpotClaimed(new ParkingSpotClaimedEvent(UUID.randomUUID(), spot, owner, claimer,
                T0.plusSeconds(600)));
        assertThat(total(owner)).isEqualTo(30);
        assertThat(total(claimer)).isEqualTo(10);
    }

    @Test
    void erasureLeavesNoTraceOfTheUserInAnyTable() {
        UUID user = UUID.randomUUID();
        UUID spot = UUID.randomUUID();
        UUID caseId = UUID.randomUUID();
        jdbc.update("INSERT INTO user_level_progress (user_id, total_points) VALUES (?, 60)", user);
        jdbc.update("INSERT INTO contribution_snapshots (id, user_id, score, captured_at) VALUES (?, ?, 60, now())",
                UUID.randomUUID(), user);
        service.handleParkingSpotClaimed(new ParkingSpotClaimedEvent(UUID.randomUUID(), UUID.randomUUID(), user,
                UUID.randomUUID(), T0));
        rejectedByModerator(spot, user);
        service.handleModerationDecisionReversed(reversal(caseId, user, "PARKING_SPOT", spot, "REJECT"));
        service.handleModerationCaseResolved(new ModerationCaseResolvedEvent(UUID.randomUUID(), UUID.randomUUID(),
                "USER", user, "REDUCE_TRUST", "ABUSE_REPORT", UUID.randomUUID(), T0));
        assertThat(count("SELECT count(*) FROM trust_adjustments WHERE user_id = ?", user)).isEqualTo(4);
        // Pending undo marks naming the user as claimer and as owner.
        service.handleParkingSpotClaimUndone(undo(UUID.randomUUID(), UUID.randomUUID(), user));
        service.handleParkingSpotClaimUndone(undo(UUID.randomUUID(), user, UUID.randomUUID()));
        assertThat(count("SELECT count(*) FROM appeal_reversals WHERE user_id = ?", user)).isOne();
        assertThat(count("SELECT count(*) FROM claim_undo_marks WHERE claimer_user_id = ? OR owner_user_id = ?",
                user, user)).isEqualTo(2);

        erasure.handle(new UserErasureRequestedEvent(UUID.randomUUID(), UUID.randomUUID(), user, T0));

        assertThat(residue(user)).isEmpty();
    }

    /**
     * Every uuid/text column of every table that holds the user id after erasure. The tombstone,
     * the outbox (published events, purged by retention) and Flyway's history are excluded.
     */
    private List<String> residue(UUID user) {
        List<String> hits = new ArrayList<>();
        for (Map<String, Object> column : jdbc.queryForList("""
                SELECT table_name, column_name FROM information_schema.columns
                WHERE table_schema = current_schema()
                  AND data_type IN ('uuid', 'text', 'character varying', 'json', 'jsonb')
                  AND table_name NOT IN ('erased_user_tombstones', 'outbox_events', 'flyway_schema_history')
                """)) {
            String table = (String) column.get("table_name");
            String name = (String) column.get("column_name");
            Long rows = jdbc.queryForObject("SELECT count(*) FROM \"" + table + "\" WHERE strpos(\"" + name
                    + "\"::text, ?) > 0", Long.class, user.toString());
            if (rows != null && rows > 0) {
                hits.add(table + "." + name + "=" + rows);
            }
        }
        return hits;
    }

    private void insertRow(UUID id, UUID user, String key, UUID reverses) {
        jdbc.update("""
                INSERT INTO point_transactions (id, user_id, idempotency_key, source_type, direction, points,
                                                reverses_transaction_id)
                VALUES (?, ?, ?, 'PENALTY_ILLEGAL_RISK', 'EARNED', 25, ?)
                """, id, user, key, reverses);
    }

    /** A moderator's rejection that parking-service applied. */
    private void rejectedByModerator(UUID spot, UUID owner) {
        service.handleParkingSpotRejectedByModerator(decision(spot, owner));
        service.handleParkingSpotRejectionApplied(new ParkingSpotRejectionAppliedEvent(UUID.randomUUID(), spot,
                owner, "MODERATOR", "MANUAL_MODERATOR_REJECTION", null, T0.plusSeconds(1)));
    }

    private static ParkingSpotRejectedByModeratorEvent decision(UUID spot, UUID owner) {
        return new ParkingSpotRejectedByModeratorEvent(UUID.randomUUID(), spot, owner, UUID.randomUUID(),
                UUID.randomUUID(), "FAKE_PHOTO", T0);
    }

    private static ModerationDecisionReversedEvent reversal(UUID caseId, UUID user, String targetType,
                                                            UUID targetId, String action) {
        return new ModerationDecisionReversedEvent(UUID.randomUUID(), UUID.randomUUID(), caseId, user, targetType,
                targetId, action, T0.plusSeconds(3600));
    }

    private static ParkingSpotClaimUndoneEvent undo(UUID spot, UUID owner, UUID claimer) {
        return new ParkingSpotClaimUndoneEvent(UUID.randomUUID(), spot, owner, claimer, T0, T0.plusSeconds(60));
    }

    private long total(UUID user) {
        List<Long> totals = jdbc.queryForList("SELECT total_points FROM user_level_progress WHERE user_id = ?",
                Long.class, user);
        return totals.isEmpty() ? 0 : totals.get(0);
    }

    private int trust(UUID user) {
        List<Integer> scores = jdbc.queryForList("SELECT score FROM trust_scores WHERE user_id = ?",
                Integer.class, user);
        return scores.isEmpty() ? 100 : scores.get(0);
    }

    private long count(String sql, Object... args) {
        return jdbc.queryForObject(sql, Long.class, args);
    }
}
