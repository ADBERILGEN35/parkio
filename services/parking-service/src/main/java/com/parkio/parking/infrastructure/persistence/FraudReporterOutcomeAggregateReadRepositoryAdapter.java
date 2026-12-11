package com.parkio.parking.infrastructure.persistence;

import com.parkio.parking.application.fraud.FraudReporterOutcomeAggregate;
import com.parkio.parking.application.port.FraudReporterOutcomeAggregateReadPort;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Component;

@Component
public class FraudReporterOutcomeAggregateReadRepositoryAdapter implements FraudReporterOutcomeAggregateReadPort {

    private final NamedParameterJdbcTemplate jdbc;

    public FraudReporterOutcomeAggregateReadRepositoryAdapter(NamedParameterJdbcTemplate jdbc) {
        this.jdbc = Objects.requireNonNull(jdbc, "jdbc");
    }

    @Override
    public FraudReporterOutcomeAggregate aggregateReporterContributions(
            UUID reporterUserId,
            Instant windowEndInclusive,
            Instant windowStartInclusive,
            UUID watermarkOutcomeRecordId) {
        MapSqlParameterSource params = new MapSqlParameterSource()
                .addValue("reporterUserId", reporterUserId)
                .addValue("windowStart", Timestamp.from(windowStartInclusive))
                .addValue("windowEnd", Timestamp.from(windowEndInclusive))
                .addValue("watermarkOutcomeRecordId", watermarkOutcomeRecordId);

        // fraud-aggregation-v2 (owner decision D-C3, PKTRUST-05): a spot counts once, by its latest
        // outcome in the window; a publication (UNKNOWN) is no evidence, and a lone FILLED report
        // (LIKELY_INCORRECT / COMMUNITY_FILLED_REPORTS: "the spot got taken") is neutral, so neither
        // counts as an eligible contribution. Counting rows let the verification row and the expiry
        // row of one taken spot count twice as "likely incorrect".
        Map<String, Object> counts = jdbc.queryForMap(
                """
                SELECT
                    COUNT(*) FILTER (
                        WHERE latest.classification <> 'UNKNOWN'
                          AND NOT (latest.classification = 'LIKELY_INCORRECT'
                                   AND latest.primary_reason = 'COMMUNITY_FILLED_REPORTS')
                    ) AS eligible_contribution_count,
                    COUNT(*) FILTER (
                        WHERE latest.classification = 'CONFIRMED_INCORRECT'
                          AND latest.primary_reason IN ('NEGATIVE_VERIFICATION', 'MODERATOR_REJECTION', 'AI_REJECTION', 'REVIEW_FAILED')
                    ) AS direct_confirmed_incorrect_count,
                    COUNT(*) FILTER (
                        WHERE latest.classification = 'LIKELY_INCORRECT'
                          AND latest.primary_reason <> 'COMMUNITY_FILLED_REPORTS'
                    ) AS likely_incorrect_count,
                    COUNT(*) FILTER (WHERE latest.classification IN ('CONFIRMED_CORRECT', 'LIKELY_CORRECT')) AS confirmed_correct_count,
                    COUNT(*) FILTER (WHERE latest.classification = 'UNKNOWN') AS unknown_count,
                    COUNT(*) FILTER (WHERE latest.classification = 'EXPIRED_WITHOUT_EVIDENCE') AS expired_without_evidence_count
                FROM (
                    SELECT DISTINCT ON (oh.parking_spot_id) oh.classification, oh.primary_reason
                    FROM outcome_history oh
                    JOIN parking_spots ps ON ps.id = oh.parking_spot_id
                    WHERE ps.owner_user_id = :reporterUserId
                      AND oh.evaluated_at >= :windowStart
                      AND oh.evaluated_at <= :windowEnd
                    ORDER BY oh.parking_spot_id, oh.evaluated_at DESC, oh.id DESC
                ) latest
                """,
                params);

        Instant watermarkEvaluatedAt = jdbc.queryForObject(
                """
                SELECT evaluated_at
                FROM outcome_history
                WHERE id = :watermarkOutcomeRecordId
                """,
                params,
                Instant.class);

        return new FraudReporterOutcomeAggregate(
                reporterUserId,
                windowStartInclusive,
                windowEndInclusive,
                watermarkOutcomeRecordId,
                watermarkEvaluatedAt,
                intValue(counts.get("eligible_contribution_count")),
                intValue(counts.get("direct_confirmed_incorrect_count")),
                intValue(counts.get("likely_incorrect_count")),
                intValue(counts.get("confirmed_correct_count")),
                intValue(counts.get("unknown_count")),
                intValue(counts.get("expired_without_evidence_count")));
    }

    private static int intValue(Object value) {
        if (value instanceof Number number) {
            return number.intValue();
        }
        return 0;
    }
}
