package com.parkio.parking.infrastructure.persistence;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.parking.application.calibration.DueCalibrationWindow;
import com.parkio.parking.application.port.CalibrationReportPort;
import com.parkio.parking.calibration.CalibrationCohortKey;
import com.parkio.parking.calibration.CalibrationEngineType;
import com.parkio.parking.calibration.CalibrationReport;
import com.parkio.parking.calibration.CalibrationWindow;
import com.parkio.parking.infrastructure.persistence.calibration.CalibrationPersistenceMapper;
import com.parkio.parking.infrastructure.persistence.jpa.CalibrationReportJpaRepository;
import java.sql.Timestamp;
import java.time.Duration;
import java.time.Instant;
import java.util.Optional;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

@Component
public class CalibrationReportRepositoryAdapter implements CalibrationReportPort {

    /**
     * The cohorts are listed by jumping from one key to the next in the (cohort_key, predicted_at, id) index,
     * and each day of a cohort is one probe of it and one of the report's unique key, so the rows of the days
     * already reported are not read. A day is 24 hours, not "1 day", which would follow the session's time zone.
     */
    private static final String FIND_DUE_WINDOW = """
            WITH RECURSIVE cohorts AS (
                (SELECT cohort_key FROM calibration_observation ORDER BY cohort_key LIMIT 1)
                UNION ALL
                SELECT (SELECT o.cohort_key FROM calibration_observation o
                        WHERE o.cohort_key > c.cohort_key ORDER BY o.cohort_key LIMIT 1)
                FROM cohorts c WHERE c.cohort_key IS NOT NULL
            )
            SELECT c.cohort_key, d.window_start
            FROM cohorts c
            CROSS JOIN generate_series(?::timestamptz, ?::timestamptz, INTERVAL '24 hours') AS d(window_start)
            WHERE split_part(c.cohort_key, '|', 1) = ?
              AND EXISTS (SELECT 1 FROM calibration_observation o
                          WHERE o.cohort_key = c.cohort_key
                            AND o.predicted_at >= d.window_start
                            AND o.predicted_at < d.window_start + INTERVAL '24 hours')
              AND NOT EXISTS (SELECT 1 FROM calibration_report r
                              WHERE r.engine_type = ?
                                AND r.window_end = d.window_start + INTERVAL '24 hours'
                                AND r.cohort_key = c.cohort_key
                                AND r.calibration_policy_version = ?)
              AND NOT EXISTS (SELECT 1 FROM calibration_observation late
                              WHERE late.cohort_key = c.cohort_key
                                AND late.predicted_at >= d.window_start
                                AND late.predicted_at < d.window_start + INTERVAL '24 hours'
                                AND late.created_at >= ?)
            ORDER BY d.window_start, c.cohort_key
            LIMIT 1
            """;

    private final CalibrationReportJpaRepository jpa;
    private final CalibrationPersistenceMapper mapper;
    private final JdbcTemplate jdbc;

    public CalibrationReportRepositoryAdapter(
            CalibrationReportJpaRepository jpa,
            ObjectMapper objectMapper,
            JdbcTemplate jdbc) {
        this.jpa = jpa;
        this.mapper = new CalibrationPersistenceMapper(objectMapper);
        this.jdbc = jdbc;
    }

    @Override
    public boolean append(CalibrationReport report) {
        Instant createdAt = report.generatedAt();
        var entity = mapper.toEntity(report, createdAt);
        int inserted = jdbc.update(
                """
                INSERT INTO calibration_report (
                    id,
                    report_id,
                    engine_type,
                    baseline_policy_version,
                    candidate_policy_version,
                    calibration_policy_version,
                    window_start,
                    window_end,
                    cohort_key,
                    observation_count,
                    labeled_count,
                    report_status,
                    source_watermark,
                    generated_at,
                    created_at,
                    report_payload_json
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT DO NOTHING
                """,
                entity.getId(),
                entity.getReportId(),
                entity.getEngineType(),
                entity.getBaselinePolicyVersion(),
                entity.getCandidatePolicyVersion(),
                entity.getCalibrationPolicyVersion(),
                Timestamp.from(entity.getWindowStart()),
                Timestamp.from(entity.getWindowEnd()),
                entity.getCohortKey(),
                entity.getObservationCount(),
                entity.getLabeledCount(),
                entity.getReportStatus(),
                Timestamp.from(entity.getSourceWatermark()),
                Timestamp.from(entity.getGeneratedAt()),
                Timestamp.from(entity.getCreatedAt()),
                entity.getReportPayloadJson());
        return inserted == 1;
    }

    @Override
    public Optional<CalibrationReport> findByReportId(UUID reportId) {
        return jpa.findByReportId(reportId).map(mapper::toReportDomain);
    }

    @Override
    public Optional<CalibrationReport> findLatestByEngineAndPolicy(
            CalibrationEngineType engineType, String policyVersion) {
        return jpa.findFirstByEngineTypeAndBaselinePolicyVersionOrderByGeneratedAtDescIdDesc(
                        engineType.name(), policyVersion)
                .map(mapper::toReportDomain);
    }

    @Override
    public Optional<DueCalibrationWindow> findDueWindow(
            CalibrationEngineType engineType,
            String calibrationPolicyVersion,
            Instant firstDay,
            Instant lastDay,
            Instant settledBefore) {
        return jdbc.query(
                        FIND_DUE_WINDOW,
                        (rs, row) -> {
                            Instant start = rs.getTimestamp("window_start").toInstant();
                            return new DueCalibrationWindow(
                                    CalibrationCohortKey.parse(rs.getString("cohort_key")),
                                    new CalibrationWindow(start, start.plus(Duration.ofDays(1))));
                        },
                        Timestamp.from(firstDay),
                        Timestamp.from(lastDay),
                        engineType.name(),
                        engineType.name(),
                        calibrationPolicyVersion,
                        Timestamp.from(settledBefore))
                .stream()
                .findFirst();
    }
}
