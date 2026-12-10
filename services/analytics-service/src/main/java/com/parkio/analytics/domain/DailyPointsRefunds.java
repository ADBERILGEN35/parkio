package com.parkio.analytics.domain;

import java.time.LocalDate;

/**
 * Points given back on one UTC day: refunds of a penalty and reversals of a reward, each as a number of
 * events and a sum of points. Kept apart from the earned points so a refund never counts as earned.
 */
public record DailyPointsRefunds(
        LocalDate date,
        long penaltyRefunds,
        long penaltyRefundPoints,
        long rewardReversals,
        long rewardReversalPoints) {
}
