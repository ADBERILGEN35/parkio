package com.parkio.user.domain;

import static org.assertj.core.api.Assertions.assertThat;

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
        preference.completeReturnCheck(true, Instant.parse("2026-11-29T15:16:00Z"));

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
                SmartReturnTodayStatus.NOT_BY_CAR, null, null, null, null, null, null, 3L);

        assertThat(legacy.rollOverToday(DAY_30)).isTrue();
        assertThat(legacy.smartReturnTodayStatus()).isEqualTo(SmartReturnTodayStatus.UNKNOWN);

        UserPreference neverAnswered = UserPreference.createDefault(UUID.fromString("00000000-0000-4000-8000-0000000717b2"));
        assertThat(neverAnswered.rollOverToday(DAY_30)).isFalse();
        assertThat(neverAnswered.smartReturnTodayStatus()).isEqualTo(SmartReturnTodayStatus.UNKNOWN);
    }

    private static UserPreference smartReturnOn() {
        UserPreference preference = UserPreference.createDefault(UUID.fromString("00000000-0000-4000-8000-0000000717b0"));
        preference.updateSmartReturnSettings(true, 38.4237, 27.1428, "Konak", LocalTime.of(18, 30), 15);
        return preference;
    }
}
