package com.parkio.analytics.presentation.dto;

import com.parkio.analytics.domain.DailyPointsRefunds;
import java.time.LocalDate;

/** Points given back (penalty refunds) and taken back (reward reversals) on one UTC day. */
public record DailyPointsRefundsResponse(
        LocalDate date,
        long penaltyRefunds,
        long penaltyRefundPoints,
        long rewardReversals,
        long rewardReversalPoints) {

    public static DailyPointsRefundsResponse from(DailyPointsRefunds d) {
        return new DailyPointsRefundsResponse(d.date(), d.penaltyRefunds(), d.penaltyRefundPoints(),
                d.rewardReversals(), d.rewardReversalPoints());
    }
}
