package com.parkio.user.domain;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.ZoneId;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/**
 * #787: a return check's completion applies only to the claim it was made for. Istanbul is UTC+3: the plan
 * was given at 07:30 on 1 December for 18:30, and its check is claimed at 18:15.
 */
class UserPreferenceReturnCheckCompletionTest {

    private static final ZoneId ISTANBUL = ZoneId.of("Europe/Istanbul");
    private static final Instant CLAIMED_AT = Instant.parse("2026-12-01T15:15:00Z");
    private static final Instant CLAIM_EXPIRES_AT = CLAIMED_AT.plusSeconds(300);
    /** 18:16, while the check is still running. */
    private static final Instant WHILE_THE_CHECK_RUNS = Instant.parse("2026-12-01T15:16:00Z");
    private static final Instant CHECK_DONE_AT = Instant.parse("2026-12-01T15:16:30Z");

    @Test
    void aCompletionWithThePlansCurrentClaimApplies() {
        UserPreference preference = claimedPlan();

        assertThat(preference.completeReturnCheck(CLAIMED_AT, true, CHECK_DONE_AT)).isTrue();

        assertThat(preference.smartReturnTodayStatus()).isEqualTo(SmartReturnTodayStatus.LEFT_BY_CAR);
        assertThat(preference.todayReturnCheckClaimedAt()).isNull();
        assertThat(preference.todayReturnCheckClaimExpiresAt()).isNull();
        assertThat(preference.todayReturnCheckCompletedAt()).isEqualTo(CHECK_DONE_AT);
        assertThat(preference.todayNotificationSentAt()).isEqualTo(CHECK_DONE_AT);
    }

    @Test
    void aCompletionAfterAnEditIsIgnored() {
        UserPreference preference = claimedPlan();
        Instant movedTo = Instant.parse("2026-12-01T16:30:00Z");
        preference.editReturnTime(movedTo, WHILE_THE_CHECK_RUNS, ISTANBUL);

        assertThat(preference.completeReturnCheck(CLAIMED_AT, true, CHECK_DONE_AT)).isFalse();

        assertWaitsForItsOwnCheck(preference, movedTo);
    }

    @Test
    void aCompletionAfterANewAnswerIsIgnored() {
        UserPreference leftAgain = claimedPlan();
        Instant newReturn = Instant.parse("2026-12-01T17:00:00Z");
        leftAgain.answerLeftByCar(newReturn, WHILE_THE_CHECK_RUNS, ISTANBUL);
        assertThat(leftAgain.completeReturnCheck(CLAIMED_AT, true, CHECK_DONE_AT)).isFalse();
        assertWaitsForItsOwnCheck(leftAgain, newReturn);

        UserPreference notByCar = claimedPlan();
        notByCar.answerNotByCar(WHILE_THE_CHECK_RUNS, ISTANBUL);
        assertThat(notByCar.completeReturnCheck(CLAIMED_AT, true, CHECK_DONE_AT)).isFalse();
        assertThat(notByCar.smartReturnTodayStatus()).isEqualTo(SmartReturnTodayStatus.NOT_BY_CAR);
        assertThat(notByCar.todayReturnCheckCompletedAt()).isNull();
        assertThat(notByCar.todayNotificationSentAt()).isNull();
    }

    @Test
    void aCompletionOfAnEarlierClaimIsIgnoredOnceThePlanIsClaimedAgain() {
        UserPreference preference = claimedPlan();
        // The first claim expired, and at 18:20:01 the check is claimed again.
        Instant claimedAgainAt = CLAIM_EXPIRES_AT.plusSeconds(1);
        preference.claimReturnCheck(claimedAgainAt, claimedAgainAt.plusSeconds(300));

        assertThat(preference.completeReturnCheck(CLAIMED_AT, true, claimedAgainAt.plusSeconds(5))).isFalse();
        assertThat(preference.smartReturnTodayStatus()).isEqualTo(SmartReturnTodayStatus.RETURN_CHECK_IN_PROGRESS);
        assertThat(preference.todayReturnCheckClaimedAt()).isEqualTo(claimedAgainAt);
        assertThat(preference.todayReturnCheckCompletedAt()).isNull();
        assertThat(preference.todayNotificationSentAt()).isNull();

        // The newer claim's own completion applies.
        assertThat(preference.completeReturnCheck(claimedAgainAt, false, claimedAgainAt.plusSeconds(10))).isTrue();
        assertThat(preference.todayReturnCheckCompletedAt()).isEqualTo(claimedAgainAt.plusSeconds(10));
        assertThat(preference.todayNotificationSentAt()).isNull();
    }

    @Test
    void aSlowChecksCompletionAppliesWhileNoOneHasClaimedThePlanAgain() {
        UserPreference preference = claimedPlan();
        Instant afterTheClaimExpired = CLAIM_EXPIRES_AT.plusSeconds(60);

        assertThat(preference.completeReturnCheck(CLAIMED_AT, true, afterTheClaimExpired)).isTrue();

        assertThat(preference.todayReturnCheckCompletedAt()).isEqualTo(afterTheClaimExpired);
        assertThat(preference.todayNotificationSentAt()).isEqualTo(afterTheClaimExpired);
    }

    @Test
    void aCompletionWithoutItsClaimAppliesAsBefore() {
        // From a notification-service that does not send the claim back.
        UserPreference preference = claimedPlan();

        assertThat(preference.completeReturnCheck(null, false, CHECK_DONE_AT)).isTrue();

        assertThat(preference.smartReturnTodayStatus()).isEqualTo(SmartReturnTodayStatus.LEFT_BY_CAR);
        assertThat(preference.todayReturnCheckClaimedAt()).isNull();
        assertThat(preference.todayReturnCheckCompletedAt()).isEqualTo(CHECK_DONE_AT);
        assertThat(preference.todayNotificationSentAt()).isNull();
    }

    @Test
    void theClaimIsKeptToTheMicrosecondAsPostgreSqlStoresIt() {
        UserPreference preference = plan();
        Instant claimedAt = Instant.parse("2026-12-01T15:15:00.123456789Z");
        preference.claimReturnCheck(claimedAt, claimedAt.plusSeconds(300));

        Instant stored = Instant.parse("2026-12-01T15:15:00.123456Z");
        assertThat(preference.todayReturnCheckClaimedAt()).isEqualTo(stored);
        assertThat(preference.completeReturnCheck(stored, true, CHECK_DONE_AT)).isTrue();
        assertThat(preference.todayReturnCheckCompletedAt()).isEqualTo(CHECK_DONE_AT);
    }

    @Test
    void anOvernightPlanEditedWhileItsCheckRunsKeepsItsReturnDayAnsweredUntilItsOwnCheckCompletes() {
        // Given at 22:00 on the 1st for 09:00 on the 2nd. Its check is claimed at 08:45 on the 2nd.
        UserPreference preference = smartReturnOn();
        preference.answerLeftByCar(Instant.parse("2026-12-02T06:00:00Z"), Instant.parse("2026-12-01T19:00:00Z"),
                ISTANBUL);
        Instant claimedAt = Instant.parse("2026-12-02T05:45:00Z");
        preference.claimReturnCheck(claimedAt, claimedAt.plusSeconds(300));

        // At 08:46, while the check runs, the return moves to 10:00. Then the check completes.
        preference.editReturnTime(Instant.parse("2026-12-02T07:00:00Z"), Instant.parse("2026-12-02T05:46:00Z"),
                ISTANBUL);
        assertThat(preference.completeReturnCheck(claimedAt, true, Instant.parse("2026-12-02T05:46:30Z"))).isFalse();

        // The moved plan is still on its way back, so the 2nd stays answered and nobody asks.
        LocalDate secondOfDecember = LocalDate.of(2026, 12, 2);
        assertThat(preference.answersFor(secondOfDecember)).isTrue();
        assertThat(preference.rollOverToday(secondOfDecember)).isFalse();
        assertThat(preference.todayNotificationSentAt()).isNull();

        // Its own check completes at 09:45, and then the 2nd opens.
        Instant ownClaim = Instant.parse("2026-12-02T06:45:00Z");
        preference.claimReturnCheck(ownClaim, ownClaim.plusSeconds(300));
        assertThat(preference.completeReturnCheck(ownClaim, false, Instant.parse("2026-12-02T06:45:30Z"))).isTrue();
        assertThat(preference.answersFor(secondOfDecember)).isFalse();
    }

    @Test
    void aCompletionCarryingAClaimForAPlanWithNoCurrentClaimIsIgnored() {
        // The plan's day ended before its check completed, and on the 2nd the row rolled over to UNKNOWN.
        // Before #792 this completion threw IllegalStateException.
        UserPreference preference = claimedPlan();
        assertThat(preference.rollOverToday(LocalDate.of(2026, 12, 2))).isTrue();

        assertThat(preference.completeReturnCheck(CLAIMED_AT, true, Instant.parse("2026-12-02T05:00:00Z"))).isFalse();

        assertThat(preference.smartReturnTodayStatus()).isEqualTo(SmartReturnTodayStatus.UNKNOWN);
        assertThat(preference.todayExpectedReturnAt()).isNull();
        assertThat(preference.todayReturnCheckClaimedAt()).isNull();
        assertThat(preference.todayReturnCheckClaimExpiresAt()).isNull();
        assertThat(preference.todayReturnCheckCompletedAt()).isNull();
        assertThat(preference.todayNotificationSentAt()).isNull();
        assertThat(preference.smartReturnTodayDate()).isNull();
        assertThat(preference.smartReturnAnsweredDate()).isNull();
    }

    /** Not completed, not claimed: the plan's own check runs when it is due. */
    private static void assertWaitsForItsOwnCheck(UserPreference preference, Instant expectedReturnAt) {
        assertThat(preference.smartReturnTodayStatus()).isEqualTo(SmartReturnTodayStatus.LEFT_BY_CAR);
        assertThat(preference.todayExpectedReturnAt()).isEqualTo(expectedReturnAt);
        assertThat(preference.todayReturnCheckClaimedAt()).isNull();
        assertThat(preference.todayReturnCheckClaimExpiresAt()).isNull();
        assertThat(preference.todayReturnCheckCompletedAt()).isNull();
        assertThat(preference.todayNotificationSentAt()).isNull();
    }

    private static UserPreference claimedPlan() {
        UserPreference preference = plan();
        preference.claimReturnCheck(CLAIMED_AT, CLAIM_EXPIRES_AT);
        return preference;
    }

    private static UserPreference plan() {
        UserPreference preference = smartReturnOn();
        preference.answerLeftByCar(Instant.parse("2026-12-01T15:30:00Z"), Instant.parse("2026-12-01T04:30:00Z"),
                ISTANBUL);
        return preference;
    }

    private static UserPreference smartReturnOn() {
        UserPreference preference =
                UserPreference.createDefault(UUID.fromString("00000000-0000-4000-8000-0000000787b0"));
        preference.updateSmartReturnSettings(true, 38.4237, 27.1428, "Konak", LocalTime.of(18, 30), 15);
        return preference;
    }
}
