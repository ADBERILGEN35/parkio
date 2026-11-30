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

        assertThat(cases.findResolvedTargetingUser(user))
                .extracting(ModerationCase::id)
                .containsExactly(newer.id(), older.id());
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

        List<ModerationCase> found = cases.findResolvedTargetingUser(user);

        assertThat(ModerationCaseRepository.CASES_ABOUT_USER_LIMIT).isEqualTo(50);
        assertThat(found).hasSize(ModerationCaseRepository.CASES_ABOUT_USER_LIMIT);
        assertThat(found.get(0).id()).isEqualTo(saved.get(saved.size() - 1).id());
        assertThat(found).extracting(ModerationCase::id).doesNotContain(saved.get(0).id());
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
