package com.parkio.auth.domain;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Instant;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/** D-A5: the decision behind a suspension, and which restore may lift it. */
class AuthUserSuspensionDecisionTest {

    private static final Instant NOW = Instant.parse("2026-12-10T12:00:00Z");
    private static final UUID NO_CASE = new UUID(0L, 0L);
    private static final UUID CASE_A = UUID.fromString("00000000-0000-4000-8000-00000000000a");
    private static final UUID CASE_B = UUID.fromString("00000000-0000-4000-8000-00000000000b");

    @Test
    void aSuspensionKeepsTheDecisionBehindItAndARestoreForgetsIt() {
        AuthUser user = activeUser();

        assertThat(user.suspend(NOW, CASE_A)).isTrue();
        assertThat(user.suspensionCaseId()).isEqualTo(CASE_A);

        assertThat(user.restore(NOW.plusSeconds(60))).isTrue();
        assertThat(user.suspensionCaseId()).isNull();
    }

    @Test
    void aSuspensionThatNamesNoDecisionKeepsNone() {
        AuthUser user = activeUser();

        user.suspend(NOW, NO_CASE);
        assertThat(user.suspensionCaseId()).isNull();

        user.suspend(NOW.plusSeconds(1), null);
        assertThat(user.suspensionCaseId()).isNull();
    }

    @Test
    void onlyARestoreOfTheDecisionOrOfNoneLiftsTheSuspension() {
        AuthUser user = activeUser();
        user.suspend(NOW, CASE_A);

        assertThat(user.suspensionLiftableBy(CASE_A)).isTrue();
        assertThat(user.suspensionLiftableBy(NO_CASE)).isTrue();
        assertThat(user.suspensionLiftableBy(null)).isTrue();
        assertThat(user.suspensionLiftableBy(CASE_B)).isFalse();
    }

    @Test
    void aSuspensionWhoseDecisionIsNotKnownIsLiftedByAnyRestore() {
        AuthUser user = new AuthUser(UUID.randomUUID(), "user@example.com", "hash", AuthUserStatus.SUSPENDED, NOW,
                Set.of(), NOW, null);

        assertThat(user.suspensionLiftableBy(CASE_B)).isTrue();
    }

    @Test
    void aLaterSuspensionReplacesTheDecisionAndAStaleOneDoesNot() {
        AuthUser user = activeUser();
        user.suspend(NOW, CASE_A);

        assertThat(user.suspend(NOW.plusSeconds(60), CASE_B)).isTrue();
        assertThat(user.suspensionCaseId()).isEqualTo(CASE_B);

        assertThat(user.suspend(NOW.minusSeconds(60), CASE_A)).isFalse();
        assertThat(user.suspensionCaseId()).isEqualTo(CASE_B);
    }

    @Test
    void erasureForgetsTheDecision() {
        AuthUser user = activeUser();
        user.suspend(NOW, CASE_A);

        user.beginErasure(NOW.plusSeconds(60));
        user.finishErasure("erased-" + user.id() + "@invalid.localhost", "replaced-hash", NOW.plusSeconds(120));

        assertThat(user.suspensionCaseId()).isNull();
    }

    private static AuthUser activeUser() {
        return new AuthUser(UUID.randomUUID(), "user@example.com", "hash", AuthUserStatus.ACTIVE, null, Set.of(),
                NOW.minusSeconds(3600), null);
    }
}
