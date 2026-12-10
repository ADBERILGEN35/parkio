package com.parkio.moderation.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.moderation.application.port.AppealRepository;
import com.parkio.moderation.application.port.ModerationCaseRepository;
import com.parkio.moderation.domain.Appeal;
import com.parkio.moderation.domain.ModerationAction;
import com.parkio.moderation.domain.ModerationCase;
import com.parkio.moderation.domain.ModerationReason;
import com.parkio.moderation.domain.ModerationSeverity;
import com.parkio.moderation.domain.ModerationStatus;
import com.parkio.moderation.domain.ModerationTargetType;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;

/**
 * #667: the queries behind {@code GET /cases/me}, against the test database (H2, schema
 * from the entities): only the RESOLVED cases that targeted the user, newest decision first,
 * and every appeal the user filed.
 */
@SpringBootTest
class CasesAboutUserQueryTest {

    private static final Instant DECIDED = Instant.parse("2026-06-08T12:00:00Z");

    @Autowired
    private ModerationCaseRepository cases;

    @Autowired
    private AppealRepository appeals;

    @Test
    void findsOnlyTheResolvedCasesThatTargetedTheUserNewestFirst() {
        UUID user = UUID.randomUUID();
        ModerationCase older = cases.save(caseAbout(ModerationTargetType.USER, user, ModerationStatus.RESOLVED,
                ModerationAction.DEDUCT_POINTS, DECIDED));
        ModerationCase newer = cases.save(caseAbout(ModerationTargetType.USER, user, ModerationStatus.RESOLVED,
                ModerationAction.REDUCE_TRUST, DECIDED.plusSeconds(60)));
        cases.save(caseAbout(ModerationTargetType.USER, user, ModerationStatus.REJECTED,
                ModerationAction.APPROVE, DECIDED));
        cases.save(caseAbout(ModerationTargetType.USER, user, ModerationStatus.OPEN, null, null));
        cases.save(caseAbout(ModerationTargetType.USER, UUID.randomUUID(), ModerationStatus.RESOLVED,
                ModerationAction.REDUCE_TRUST, DECIDED));
        // A case whose target id happens to equal the user's id but targets a spot is not about them.
        cases.save(caseAbout(ModerationTargetType.PARKING_SPOT, user, ModerationStatus.RESOLVED,
                ModerationAction.REJECT, DECIDED));

        assertThat(cases.findDecisionsAbout(user))
                .extracting(ModerationCase::id)
                .containsExactly(newer.id(), older.id());
    }

    /** The rejections of the user's own spots are decisions about them too; nothing else about a spot is. */
    @Test
    void findsTheRejectionsOfSpotsTheUserOwns() {
        UUID owner = UUID.randomUUID();
        ModerationCase rejected = cases.save(spotCase(owner, ModerationStatus.RESOLVED, ModerationAction.REJECT,
                DECIDED.plusSeconds(120)));
        ModerationCase markedRisky = cases.save(spotCase(owner, ModerationStatus.RESOLVED,
                ModerationAction.MARK_RISKY, DECIDED.plusSeconds(60)));
        ModerationCase account = cases.save(caseAbout(ModerationTargetType.USER, owner, ModerationStatus.RESOLVED,
                ModerationAction.SUSPEND_USER, DECIDED));
        cases.save(spotCase(owner, ModerationStatus.REJECTED, ModerationAction.APPROVE, DECIDED.plusSeconds(180)));
        cases.save(spotCase(owner, ModerationStatus.OPEN, null, null));
        cases.save(spotCase(UUID.randomUUID(), ModerationStatus.RESOLVED, ModerationAction.REJECT, DECIDED));
        cases.save(spotCase(null, ModerationStatus.RESOLVED, ModerationAction.REJECT, DECIDED));

        assertThat(cases.findDecisionsAbout(owner))
                .extracting(ModerationCase::id)
                .containsExactly(rejected.id(), markedRisky.id(), account.id());
    }

    /** The owner a moderator's rejection names is written onto a case that had none. */
    @Test
    void theOwnerRecordedOnARejectionIsStored() {
        UUID owner = UUID.randomUUID();
        ModerationCase open = cases.save(spotCase(null, ModerationStatus.OPEN, null, null));
        ModerationCase loaded = cases.findById(open.id()).orElseThrow();
        loaded.recordOwner(owner);
        loaded.resolve(ModerationAction.REJECT, null, DECIDED);
        cases.save(loaded);

        assertThat(cases.findById(open.id()).orElseThrow().ownerUserId()).isEqualTo(owner);
    }

    private static ModerationCase spotCase(UUID owner, ModerationStatus status, ModerationAction action,
                                           Instant resolvedAt) {
        return new ModerationCase(UUID.randomUUID(), ModerationTargetType.PARKING_SPOT, UUID.randomUUID(), owner,
                ModerationReason.ILLEGAL_OR_RISKY, ModerationSeverity.CRITICAL, status, null, 1, action, null,
                DECIDED.minusSeconds(3600), resolvedAt == null ? DECIDED : resolvedAt, resolvedAt, null);
    }

    /** The list is bounded: the newest {@value ModerationCaseRepository#CASES_ABOUT_USER_LIMIT} decisions. */
    @Test
    void returnsAtMostTheNewestFiftyDecisions() {
        UUID user = UUID.randomUUID();
        List<ModerationCase> saved = new ArrayList<>();
        for (int i = 0; i <= ModerationCaseRepository.CASES_ABOUT_USER_LIMIT; i++) {
            saved.add(cases.save(caseAbout(ModerationTargetType.USER, user, ModerationStatus.RESOLVED,
                    ModerationAction.DEDUCT_POINTS, DECIDED.plusSeconds(i))));
        }

        List<ModerationCase> found = cases.findDecisionsAbout(user);

        assertThat(ModerationCaseRepository.CASES_ABOUT_USER_LIMIT).isEqualTo(50);
        assertThat(found).hasSize(ModerationCaseRepository.CASES_ABOUT_USER_LIMIT);
        assertThat(found.get(0).id()).isEqualTo(saved.get(saved.size() - 1).id());
        assertThat(found).extracting(ModerationCase::id).doesNotContain(saved.get(0).id());
    }

    /**
     * D-A5: the account's latest decision on its status is the RESOLVED {@code SUSPEND_USER} or
     * {@code RESTORE_USER} case about the account decided last; nothing else about the account counts.
     */
    @Test
    void findsTheAccountsLatestSuspensionOrRestore() {
        UUID user = UUID.randomUUID();
        cases.save(caseAbout(ModerationTargetType.USER, user, ModerationStatus.RESOLVED,
                ModerationAction.SUSPEND_USER, DECIDED));
        ModerationCase restore = cases.save(caseAbout(ModerationTargetType.USER, user, ModerationStatus.RESOLVED,
                ModerationAction.RESTORE_USER, DECIDED.plusSeconds(60)));
        // Decided later, but none of these is a decision on the account's status.
        cases.save(caseAbout(ModerationTargetType.USER, user, ModerationStatus.RESOLVED,
                ModerationAction.DEDUCT_POINTS, DECIDED.plusSeconds(120)));
        cases.save(caseAbout(ModerationTargetType.USER, user, ModerationStatus.OPEN, null, null));
        cases.save(caseAbout(ModerationTargetType.PARKING_SPOT, user, ModerationStatus.RESOLVED,
                ModerationAction.SUSPEND_USER, DECIDED.plusSeconds(180)));
        cases.save(caseAbout(ModerationTargetType.USER, UUID.randomUUID(), ModerationStatus.RESOLVED,
                ModerationAction.SUSPEND_USER, DECIDED.plusSeconds(240)));

        assertThat(cases.findLatestAccountStatusDecision(user)).map(ModerationCase::id).contains(restore.id());

        ModerationCase suspension = cases.save(caseAbout(ModerationTargetType.USER, user, ModerationStatus.RESOLVED,
                ModerationAction.SUSPEND_USER, DECIDED.plusSeconds(90)));

        assertThat(cases.findLatestAccountStatusDecision(user)).map(ModerationCase::id).contains(suspension.id());
        assertThat(cases.findLatestAccountStatusDecision(UUID.randomUUID())).isEmpty();
    }

    @Test
    void findsOnlyTheUsersAppealsOnTheGivenCases() {
        UUID user = UUID.randomUUID();
        UUID listedCase = UUID.randomUUID();
        Appeal appeal = appeals.save(Appeal.create(user, listedCase, "please reconsider", DECIDED));
        appeals.save(Appeal.create(user, UUID.randomUUID(), "a case not listed", DECIDED));
        appeals.save(Appeal.create(UUID.randomUUID(), listedCase, "someone else", DECIDED));

        assertThat(appeals.findByAppealUserIdAndCaseIdIn(user, List.of(listedCase)))
                .extracting(Appeal::id)
                .containsExactly(appeal.id());
    }

    private static ModerationCase caseAbout(ModerationTargetType targetType, UUID targetId, ModerationStatus status,
                                            ModerationAction action, Instant resolvedAt) {
        return new ModerationCase(UUID.randomUUID(), targetType, targetId, null, ModerationReason.ABUSE_REPORT,
                ModerationSeverity.HIGH, status, null, 1, action, null, DECIDED.minusSeconds(3600),
                resolvedAt == null ? DECIDED : resolvedAt, resolvedAt, null);
    }
}
