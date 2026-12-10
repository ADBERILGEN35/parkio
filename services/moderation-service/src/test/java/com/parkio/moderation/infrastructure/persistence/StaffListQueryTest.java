package com.parkio.moderation.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.moderation.application.port.AppealRepository;
import com.parkio.moderation.application.port.ModerationCaseRepository;
import com.parkio.moderation.domain.Appeal;
import com.parkio.moderation.domain.AppealStatus;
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
 * The staff lists against the test database (H2, schema from the entities): work that still waits
 * stays in the default view however many newer items were closed since.
 */
@SpringBootTest
class StaffListQueryTest {

    private static final Instant LONG_AGO = Instant.parse("2020-01-01T00:00:00Z");
    private static final Instant RECENT = Instant.parse("2026-06-08T12:00:00Z");

    @Autowired
    private ModerationCaseRepository cases;

    @Autowired
    private AppealRepository appeals;

    @Test
    void anOldOpenCaseStaysInTheDefaultListBehindManyNewerClosedOnes() {
        ModerationCase oldOpen = cases.save(caseOpenedAt(LONG_AGO, ModerationStatus.OPEN, null));
        ModerationCase oldInReview = cases.save(caseOpenedAt(LONG_AGO.plusSeconds(1), ModerationStatus.IN_REVIEW,
                null));
        for (int i = 0; i < ModerationCaseRepository.STAFF_LIST_DEFAULT_SIZE + 1; i++) {
            cases.save(caseOpenedAt(RECENT.plusSeconds(i), ModerationStatus.REJECTED, ModerationAction.APPROVE));
        }

        assertThat(cases.findRecent(0, ModerationCaseRepository.STAFF_LIST_DEFAULT_SIZE))
                .hasSize(ModerationCaseRepository.STAFF_LIST_DEFAULT_SIZE)
                .extracting(ModerationCase::id)
                .contains(oldOpen.id(), oldInReview.id());
        // A closed list is bounded and pages on, newest first.
        assertThat(cases.findByStatus(ModerationStatus.REJECTED, 0, 200)).hasSize(200)
                .first().extracting(ModerationCase::openedAt)
                .isEqualTo(RECENT.plusSeconds(ModerationCaseRepository.STAFF_LIST_DEFAULT_SIZE));
        assertThat(cases.findByStatus(ModerationStatus.REJECTED, 1, 200)).isNotEmpty();
    }

    @Test
    void anOldOpenAppealStaysInTheListBehindManyNewerResolvedOnes() {
        Appeal oldOpen = appeals.save(Appeal.create(UUID.randomUUID(), UUID.randomUUID(), "old", LONG_AGO));
        for (int i = 0; i < ModerationCaseRepository.STAFF_LIST_DEFAULT_SIZE + 1; i++) {
            Appeal resolved = Appeal.create(UUID.randomUUID(), UUID.randomUUID(), null, RECENT.plusSeconds(i));
            resolved.resolve(false, UUID.randomUUID(), null, RECENT.plusSeconds(i));
            appeals.save(resolved);
        }

        assertThat(appeals.findRecent(0, ModerationCaseRepository.STAFF_LIST_DEFAULT_SIZE))
                .hasSize(ModerationCaseRepository.STAFF_LIST_DEFAULT_SIZE)
                .extracting(Appeal::id)
                .contains(oldOpen.id());
    }

    /** The database is shared with the other tests, so these appeals are newer than any of theirs. */
    @Test
    void appealsWithOneStatusComeNewestFirstAndPageOn() {
        Instant later = Instant.parse("2030-01-01T00:00:00Z");
        Appeal olderOpen = appeals.save(Appeal.create(UUID.randomUUID(), UUID.randomUUID(), "old", later));
        Appeal newerOpen = appeals.save(Appeal.create(UUID.randomUUID(), UUID.randomUUID(), "new",
                later.plusSeconds(60)));
        List<UUID> rejectedNewestFirst = new ArrayList<>();
        for (int i = 0; i < 3; i++) {
            Appeal resolved = Appeal.create(UUID.randomUUID(), UUID.randomUUID(), null, later.plusSeconds(i));
            resolved.resolve(false, UUID.randomUUID(), null, later.plusSeconds(i));
            rejectedNewestFirst.add(0, appeals.save(resolved).id());
        }

        assertThat(appeals.findByStatus(AppealStatus.OPEN, 0, 2)).extracting(Appeal::id)
                .containsExactly(newerOpen.id(), olderOpen.id());
        assertThat(appeals.findByStatus(AppealStatus.REJECTED, 0, 2)).extracting(Appeal::id)
                .containsExactly(rejectedNewestFirst.get(0), rejectedNewestFirst.get(1));
        assertThat(appeals.findByStatus(AppealStatus.REJECTED, 1, 2)).extracting(Appeal::id)
                .startsWith(rejectedNewestFirst.get(2));
    }

    private static ModerationCase caseOpenedAt(Instant openedAt, ModerationStatus status, ModerationAction action) {
        return new ModerationCase(UUID.randomUUID(), ModerationTargetType.PARKING_SPOT, UUID.randomUUID(), null,
                ModerationReason.ILLEGAL_OR_RISKY, ModerationSeverity.CRITICAL, status, null, 1, action, null,
                openedAt, openedAt, action == null ? null : openedAt, null);
    }
}
