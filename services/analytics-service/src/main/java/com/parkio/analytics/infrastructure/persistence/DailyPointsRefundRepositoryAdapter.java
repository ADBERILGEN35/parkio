package com.parkio.analytics.infrastructure.persistence;

import com.parkio.analytics.application.port.DailyPointsRefundRepository;
import com.parkio.analytics.domain.DailyPointsRefunds;
import java.sql.Date;
import java.sql.Timestamp;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

/** {@link DailyPointsRefundRepository} on {@code daily_points_refunds} (PostgreSQL); one upsert per event. */
@Component
public class DailyPointsRefundRepositoryAdapter implements DailyPointsRefundRepository {

    private final JdbcTemplate jdbc;

    public DailyPointsRefundRepositoryAdapter(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Override
    public void addPenaltyRefund(LocalDate day, long points, Instant now) {
        jdbc.update("""
                INSERT INTO daily_points_refunds (snapshot_date, penalty_refunds, penalty_refund_points, updated_at)
                VALUES (?, 1, ?, ?)
                ON CONFLICT (snapshot_date) DO UPDATE SET
                    penalty_refunds = daily_points_refunds.penalty_refunds + 1,
                    penalty_refund_points = daily_points_refunds.penalty_refund_points + EXCLUDED.penalty_refund_points,
                    updated_at = EXCLUDED.updated_at
                """, Date.valueOf(day), points, Timestamp.from(now));
    }

    @Override
    public void addRewardReversal(LocalDate day, long points, Instant now) {
        jdbc.update("""
                INSERT INTO daily_points_refunds (snapshot_date, reward_reversals, reward_reversal_points, updated_at)
                VALUES (?, 1, ?, ?)
                ON CONFLICT (snapshot_date) DO UPDATE SET
                    reward_reversals = daily_points_refunds.reward_reversals + 1,
                    reward_reversal_points = daily_points_refunds.reward_reversal_points + EXCLUDED.reward_reversal_points,
                    updated_at = EXCLUDED.updated_at
                """, Date.valueOf(day), points, Timestamp.from(now));
    }

    @Override
    public List<DailyPointsRefunds> findBetween(LocalDate from, LocalDate to) {
        return jdbc.query("""
                SELECT snapshot_date, penalty_refunds, penalty_refund_points, reward_reversals, reward_reversal_points
                FROM daily_points_refunds
                WHERE snapshot_date BETWEEN ? AND ?
                ORDER BY snapshot_date
                """, (rs, row) -> new DailyPointsRefunds(
                        rs.getDate("snapshot_date").toLocalDate(),
                        rs.getLong("penalty_refunds"),
                        rs.getLong("penalty_refund_points"),
                        rs.getLong("reward_reversals"),
                        rs.getLong("reward_reversal_points")),
                Date.valueOf(from), Date.valueOf(to));
    }
}
