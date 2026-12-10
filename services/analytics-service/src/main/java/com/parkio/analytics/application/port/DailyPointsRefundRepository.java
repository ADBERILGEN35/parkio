package com.parkio.analytics.application.port;

import com.parkio.analytics.domain.DailyPointsRefunds;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;

/** Daily counts of points given back (penalty refunds) and taken back (reward reversals). */
public interface DailyPointsRefundRepository {

    /** Adds one penalty refund of {@code points} to {@code day}. */
    void addPenaltyRefund(LocalDate day, long points, Instant now);

    /** Adds one reward reversal of {@code points} to {@code day}. */
    void addRewardReversal(LocalDate day, long points, Instant now);

    /** Days from {@code from} to {@code to}, both inclusive, oldest first; days without refunds are absent. */
    List<DailyPointsRefunds> findBetween(LocalDate from, LocalDate to);
}
