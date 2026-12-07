package com.parkio.user.domain;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.ZoneId;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/**
 * #717: each answer and plan carries the local day it belongs to, and one from an earlier day counts as
 * not answered. Istanbul is UTC+3: 2026-11-29T21:00:00Z is local midnight between the 29th and the 30th.
 */
class UserPreferenceTodayDateTest {

    private static final ZoneId ISTANBUL = ZoneId.of("Europe/Istanbul");
    private static final LocalDate DAY_29 = LocalDate.of(2026, 11, 29);
    private static final LocalDate DAY_30 = LocalDate.of(2026, 11, 30);

    @Test
    void aPlanIsDatedByTheLocalDayOfItsReturn() {
        UserPreference preference = smartReturnOn();

        // At 23:50 on the 29th, a return at 00:30 on the 30th.
        preference.answerLeftByCar(Instant.parse("2026-11-29T21:30:00Z"), Instant.parse("2026-11-29T20:50:00Z"),
                ISTANBUL);
        assertThat(preference.smartReturnTodayDate()).isEqualTo(DAY_30);

        // Moved to 23:59:59 on the 29th.
        preference.editReturnTime(Instant.parse("2026-11-29T20:59:59Z"), Instant.parse("2026-11-29T20:51:00Z"),
                ISTANBUL);
        assertThat(preference.smartReturnTodayDate()).isEqualTo(DAY_29);
    }

    @Test
    void otherAnswersAreDatedByTheLocalDayTheyAreGivenOn() {
        UserPreference preference = smartReturnOn();

        preference.answerNotByCar(Instant.parse("2026-11-29T20:59:59Z"), ISTANBUL);
        assertThat(preference.smartReturnTodayDate()).isEqualTo(DAY_29);

        preference.cancelToday(Instant.parse("2026-11-29T21:00:00Z"), ISTANBUL);
        assertThat(preference.smartReturnTodayDate()).isEqualTo(DAY_30);
    }

    @Test
    void onlyAnAnswerOfAnEarlierDayRollsOver() {
        UserPreference preference = smartReturnOn();
        preference.answerLeftByCar(Instant.parse("2026-11-29T15:30:00Z"), Instant.parse("2026-11-29T13:00:00Z"),
                ISTANBUL);
        preference.claimReturnCheck(Instant.parse("2026-11-29T15:15:00Z"), Instant.parse("2026-11-29T15:20:00Z"));
        preference.completeReturnCheck(Instant.parse("2026-11-29T15:15:00Z"), true,
                Instant.parse("2026-11-29T15:16:00Z"));

        assertThat(preference.rollOverToday(DAY_29)).isFalse();
        assertThat(preference.smartReturnTodayStatus()).isEqualTo(SmartReturnTodayStatus.LEFT_BY_CAR);
        assertThat(preference.todayNotificationSentAt()).isEqualTo(Instant.parse("2026-11-29T15:16:00Z"));

        assertThat(preference.rollOverToday(DAY_30)).isTrue();
        assertThat(preference.smartReturnTodayStatus()).isEqualTo(SmartReturnTodayStatus.UNKNOWN);
        assertThat(preference.todayExpectedReturnAt()).isNull();
        assertThat(preference.todayReturnCheckClaimedAt()).isNull();
        assertThat(preference.todayReturnCheckClaimExpiresAt()).isNull();
        assertThat(preference.todayReturnCheckCompletedAt()).isNull();
        assertThat(preference.todayNotificationSentAt()).isNull();
        assertThat(preference.smartReturnTodayDate()).isNull();
        assertThat(preference.smartReturnEnabled()).isTrue();
        assertThat(preference.homeLabel()).isEqualTo("Konak");
        assertThat(preference.defaultReturnTime()).isEqualTo(LocalTime.of(18, 30));
        assertThat(preference.rollOverToday(DAY_30)).isFalse();
    }

    @Test
    void anAnswerWithoutADayIsFromBeforeTheDayWasStoredAndCountsAsNotAnswered() {
        // "Not by car" saved before V23, which leaves it without a day.
        UserPreference legacy = new UserPreference(UUID.fromString("00000000-0000-4000-8000-0000000717c1"),
                UUID.fromString("00000000-0000-4000-8000-0000000717b1"), UserPreference.DEFAULT_RADIUS_METERS, true,
                PreferredLocale.DEFAULT, true, 38.4237, 27.1428, "Konak", LocalTime.of(18, 30), 15, DAY_29,
                SmartReturnTodayStatus.NOT_BY_CAR, null, null, null, null, null, null, null, 3L);

        assertThat(legacy.rollOverToday(DAY_30)).isTrue();
        assertThat(legacy.smartReturnTodayStatus()).isEqualTo(SmartReturnTodayStatus.UNKNOWN);

        UserPreference neverAnswered = UserPreference.createDefault(UUID.fromString("00000000-0000-4000-8000-0000000717b2"));
        assertThat(neverAnswered.rollOverToday(DAY_30)).isFalse();
        assertThat(neverAnswered.smartReturnTodayStatus()).isEqualTo(SmartReturnTodayStatus.UNKNOWN);
    }

    // --- #770: a plan back after midnight answers the day it was given; its return day opens once checked ---

    private static final LocalDate DAY_1 = LocalDate.of(2026, 12, 1);
    private static final LocalDate DAY_2 = LocalDate.of(2026, 12, 2);
    private static final LocalDate DAY_3 = LocalDate.of(2026, 12, 3);

    @Test
    void eachAnswerRecordsTheLocalDayItWasGivenOn() {
        UserPreference preference = smartReturnOn();

        // At 07:30 on the 1st, a return at 00:30 on the 2nd: the plan is the 2nd's, the answer the 1st's.
        preference.answerLeftByCar(Instant.parse("2026-12-01T21:30:00Z"), Instant.parse("2026-12-01T04:30:00Z"),
                ISTANBUL);
        assertThat(preference.smartReturnTodayDate()).isEqualTo(DAY_2);
        assertThat(preference.smartReturnAnsweredDate()).isEqualTo(DAY_1);

        preference.answerNotByCar(Instant.parse("2026-12-01T21:00:00Z"), ISTANBUL);
        assertThat(preference.smartReturnAnsweredDate()).isEqualTo(DAY_2);

        preference.cancelToday(Instant.parse("2026-12-01T20:59:59Z"), ISTANBUL);
        assertThat(preference.smartReturnAnsweredDate()).isEqualTo(DAY_1);
    }

    @Test
    void anOvernightPlanStaysOnTheDayItWasGivenAndWhileItsCheckHasNotCompleted() {
        UserPreference preference = overnightPlanBackAt("2026-12-01T21:30:00Z");

        assertThat(preference.rollOverToday(DAY_1)).isFalse();
        assertThat(preference.rollOverToday(DAY_2)).isFalse();
        assertThat(preference.smartReturnTodayStatus()).isEqualTo(SmartReturnTodayStatus.LEFT_BY_CAR);

        // Claimed, not yet completed: still a trip in progress.
        preference.claimReturnCheck(Instant.parse("2026-12-01T21:15:00Z"), Instant.parse("2026-12-01T21:20:00Z"));
        assertThat(preference.rollOverToday(DAY_2)).isFalse();
        assertThat(preference.smartReturnTodayStatus()).isEqualTo(SmartReturnTodayStatus.RETURN_CHECK_IN_PROGRESS);
    }

    @Test
    void theReturnDayOfAnEarlierDaysPlanOpensOnceItsCheckCompletes() {
        UserPreference preference = overnightPlanBackAt("2026-12-01T21:30:00Z");
        preference.claimReturnCheck(Instant.parse("2026-12-01T21:15:00Z"), Instant.parse("2026-12-01T21:20:00Z"));
        preference.completeReturnCheck(Instant.parse("2026-12-01T21:15:00Z"), true,
                Instant.parse("2026-12-01T21:16:00Z"));

        assertThat(preference.rollOverToday(DAY_2)).isTrue();
        assertThat(preference.smartReturnTodayStatus()).isEqualTo(SmartReturnTodayStatus.UNKNOWN);
        assertThat(preference.todayExpectedReturnAt()).isNull();
        assertThat(preference.todayReturnCheckCompletedAt()).isNull();
        assertThat(preference.todayNotificationSentAt()).isNull();
        assertThat(preference.smartReturnTodayDate()).isNull();
        assertThat(preference.smartReturnAnsweredDate()).isNull();
    }

    @Test
    void aPlanCheckedOnTheDayItWasGivenStaysAnswerForThatDay() {
        UserPreference preference = smartReturnOn();
        preference.answerLeftByCar(Instant.parse("2026-12-01T15:30:00Z"), Instant.parse("2026-12-01T04:30:00Z"),
                ISTANBUL);
        preference.claimReturnCheck(Instant.parse("2026-12-01T15:15:00Z"), Instant.parse("2026-12-01T15:20:00Z"));
        preference.completeReturnCheck(Instant.parse("2026-12-01T15:15:00Z"), false,
                Instant.parse("2026-12-01T15:16:00Z"));

        assertThat(preference.rollOverToday(DAY_1)).isFalse();
        assertThat(preference.smartReturnTodayStatus()).isEqualTo(SmartReturnTodayStatus.LEFT_BY_CAR);
        assertThat(preference.rollOverToday(DAY_2)).isTrue();
    }

    @Test
    void aTripOfSeveralDaysStaysUntilItsReturnDayButAPlanWhoseDayHasPassedDoesNot() {
        // Given on the 1st, back at 18:00 on the 3rd: the 2nd is neither day, and the trip is on.
        UserPreference trip = overnightPlanBackAt("2026-12-03T15:00:00Z");
        assertThat(trip.rollOverToday(DAY_2)).isFalse();
        assertThat(trip.rollOverToday(DAY_3)).isFalse();

        // Its check never completed (a scheduler outage): the day after its return day still opens.
        assertThat(trip.rollOverToday(DAY_3.plusDays(1))).isTrue();
        assertThat(trip.smartReturnTodayStatus()).isEqualTo(SmartReturnTodayStatus.UNKNOWN);
    }

    @Test
    void anAnswerSavedWithoutItsDayCountsForTheDayItIsDatedBy() {
        // Saved before V24, or by an older instance during a deploy: no answer day, so the stored day is used.
        UserPreference notByCar = new UserPreference(UUID.fromString("00000000-0000-4000-8000-0000000770c1"),
                UUID.fromString("00000000-0000-4000-8000-0000000770b1"), UserPreference.DEFAULT_RADIUS_METERS, true,
                PreferredLocale.DEFAULT, true, 38.4237, 27.1428, "Konak", LocalTime.of(18, 30), 15, DAY_1,
                SmartReturnTodayStatus.NOT_BY_CAR, null, null, null, null, null, DAY_1, null, 3L);

        assertThat(notByCar.rollOverToday(DAY_1)).isFalse();
        assertThat(notByCar.rollOverToday(DAY_2)).isTrue();
    }

    // --- #780: an edit keeps the plan's answer day; a return at most 7 days ahead ---

    @Test
    void movingThePlansReturnTimeKeepsTheDayThePlanWasGivenOn() {
        // Given at 22:00 on the 1st for 01:30 on the 2nd; moved at 00:40 on the 2nd to 02:30.
        UserPreference preference = smartReturnOn();
        preference.answerLeftByCar(Instant.parse("2026-12-01T22:30:00Z"), Instant.parse("2026-12-01T19:00:00Z"),
                ISTANBUL);
        preference.editReturnTime(Instant.parse("2026-12-01T23:30:00Z"), Instant.parse("2026-12-01T21:40:00Z"),
                ISTANBUL);
        assertThat(preference.smartReturnAnsweredDate()).isEqualTo(DAY_1);
        assertThat(preference.smartReturnTodayDate()).isEqualTo(DAY_2);

        // Its check runs at 02:15 on the 2nd and completes: the 2nd opens, as it would without the edit.
        preference.claimReturnCheck(Instant.parse("2026-12-01T23:15:00Z"), Instant.parse("2026-12-01T23:20:00Z"));
        preference.completeReturnCheck(Instant.parse("2026-12-01T23:15:00Z"), false,
                Instant.parse("2026-12-01T23:16:00Z"));
        assertThat(preference.answersFor(DAY_2)).isFalse();
        assertThat(preference.rollOverToday(DAY_2)).isTrue();
    }

    @Test
    void aReturnTimeSetWithoutAPlanOnItsWayIsANewAnswer() {
        UserPreference preference = smartReturnOn();
        preference.answerNotByCar(Instant.parse("2026-11-30T05:00:00Z"), ISTANBUL);

        // On the 1st, a return time with no plan on its way back answers the 1st.
        preference.editReturnTime(Instant.parse("2026-12-01T15:30:00Z"), Instant.parse("2026-12-01T04:30:00Z"),
                ISTANBUL);

        assertThat(preference.smartReturnTodayStatus()).isEqualTo(SmartReturnTodayStatus.LEFT_BY_CAR);
        assertThat(preference.smartReturnAnsweredDate()).isEqualTo(DAY_1);
    }

    @Test
    void aReturnAtMostSevenDaysAheadIsAccepted() {
        Instant now = Instant.parse("2026-12-01T04:30:00Z");
        UserPreference preference = smartReturnOn();

        preference.answerLeftByCar(now.plus(Duration.ofDays(7)), now, ISTANBUL);
        assertThat(preference.todayExpectedReturnAt()).isEqualTo(Instant.parse("2026-12-08T04:30:00Z"));

        assertThatThrownBy(() -> preference.answerLeftByCar(now.plus(Duration.ofDays(7)).plusSeconds(1), now, ISTANBUL))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessage("expectedReturnAt must be at most 7 days ahead");
        assertThatThrownBy(() -> preference.editReturnTime(now.plus(Duration.ofDays(8)), now, ISTANBUL))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessage("expectedReturnAt must be at most 7 days ahead");
        assertThat(preference.todayExpectedReturnAt()).isEqualTo(Instant.parse("2026-12-08T04:30:00Z"));
    }

    private static UserPreference overnightPlanBackAt(String expectedReturnAt) {
        UserPreference preference = smartReturnOn();
        // Given at 07:30 on the 1st.
        preference.answerLeftByCar(Instant.parse(expectedReturnAt), Instant.parse("2026-12-01T04:30:00Z"), ISTANBUL);
        return preference;
    }

    private static UserPreference smartReturnOn() {
        UserPreference preference = UserPreference.createDefault(UUID.fromString("00000000-0000-4000-8000-0000000717b0"));
        preference.updateSmartReturnSettings(true, 38.4237, 27.1428, "Konak", LocalTime.of(18, 30), 15);
        return preference;
    }
}
