package com.parkio.moderation.infrastructure.persistence;

import com.parkio.moderation.application.port.UserReportRepository;
import com.parkio.moderation.domain.ModerationReason;
import com.parkio.moderation.domain.ModerationTargetType;
import com.parkio.moderation.domain.UserReport;
import com.parkio.moderation.infrastructure.persistence.jpa.UserReportJpaRepository;
import com.parkio.moderation.infrastructure.persistence.mapper.ModerationPersistenceMapper;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.domain.PageRequest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/** Adapts the {@link UserReportRepository} port to Spring Data JPA. */
@Component
public class UserReportRepositoryAdapter implements UserReportRepository {

    private final UserReportJpaRepository jpa;
    private final JdbcTemplate jdbc;

    public UserReportRepositoryAdapter(UserReportJpaRepository jpa, JdbcTemplate jdbc) {
        this.jpa = jpa;
        this.jdbc = jdbc;
    }

    @Override
    public UserReport save(UserReport report) {
        return ModerationPersistenceMapper.toDomain(jpa.save(ModerationPersistenceMapper.toEntity(report)));
    }

    @Override
    public boolean existsByReporterAndTargetAndReason(UUID reporterUserId, ModerationTargetType targetType,
                                                      UUID targetId, ModerationReason reason) {
        return jpa.existsByReporterUserIdAndTargetTypeAndTargetIdAndReason(reporterUserId, targetType, targetId, reason);
    }

    /** A transaction-level advisory lock keyed by the reporter, as {@link CaseTargetLockAdapter} keys targets. */
    @Override
    @Transactional(propagation = Propagation.MANDATORY)
    public void lockReporter(UUID reporterUserId) {
        jdbc.query("SELECT pg_advisory_xact_lock(hashtextextended(?, 0))",
                rs -> null, "moderation-reporter:" + reporterUserId);
    }

    /** Served by {@code idx_user_reports_reporter (reporter_user_id, created_at DESC)}. */
    @Override
    public Optional<Instant> findNthNewestReportTimeSince(UUID reporterUserId, Instant since, int n) {
        List<Instant> found = jdbc.query("""
                SELECT created_at FROM user_reports
                WHERE reporter_user_id = ? AND created_at > ?
                ORDER BY created_at DESC
                LIMIT 1 OFFSET ?
                """, (rs, rowNum) -> rs.getTimestamp("created_at").toInstant(),
                reporterUserId, OffsetDateTime.ofInstant(since, ZoneOffset.UTC), n - 1);
        return found.stream().findFirst();
    }

    @Override
    public boolean existsByReporterAndCaseId(UUID reporterUserId, UUID caseId) {
        return jpa.existsByReporterUserIdAndCaseId(reporterUserId, caseId);
    }

    /** Served by {@code idx_user_reports_reporter (reporter_user_id, created_at DESC)}. */
    @Override
    public List<UserReport> findByReporterUserId(UUID reporterUserId) {
        return jpa.findByReporterUserIdOrderByCreatedAtDesc(
                        reporterUserId, PageRequest.of(0, REPORTS_OF_REPORTER_LIMIT)).stream()
                .map(ModerationPersistenceMapper::toDomain)
                .toList();
    }

    @Override
    public boolean existsByCaseId(UUID caseId) {
        return jpa.existsByCaseId(caseId);
    }

    @Override
    public List<UserReport> findByCaseId(UUID caseId, int page, int size) {
        return jpa.findByCaseIdOrderByCreatedAtDescIdAsc(caseId, PageRequest.of(page, size)).stream()
                .map(ModerationPersistenceMapper::toDomain)
                .toList();
    }

    @Override
    public List<Listed> findRecent(boolean withoutCaseOnly, UUID viewerId, boolean hideAboutViewerAccount,
                                   int page, int size) {
        List<Object> args = new ArrayList<>(List.of(viewerId, viewerId, viewerId));
        if (hideAboutViewerAccount) {
            args.add(viewerId);
        }
        args.add(size);
        args.add((long) page * size);
        return jdbc.query(recentReportsSql(withoutCaseOnly, hideAboutViewerAccount), (rs, rowNum) -> {
            ModerationTargetType targetType = ModerationTargetType.valueOf(rs.getString("target_type"));
            boolean ownerUnknown = targetType != ModerationTargetType.USER
                    && rs.getObject("spot_owner") == null && rs.getObject("photo_spot_owner") == null
                    && rs.getObject("case_owner") == null;
            return new Listed(new UserReport(
                    rs.getObject("id", UUID.class),
                    rs.getObject("reporter_user_id", UUID.class),
                    targetType,
                    rs.getObject("target_id", UUID.class),
                    ModerationReason.valueOf(rs.getString("reason")),
                    rs.getString("description"),
                    rs.getObject("case_id", UUID.class),
                    rs.getTimestamp("created_at").toInstant()), ownerUnknown);
        }, args.toArray());
    }

    /**
     * The staff report list. Parameters: the viewer three times, the viewer again when
     * {@code hideAboutViewerAccount}, then the page size and the offset.
     */
    static String recentReportsSql(boolean withoutCaseOnly, boolean hideAboutViewerAccount) {
        // Each lookup is by primary key (spot_owners, media_spot_links, moderation_cases): one row at most.
        StringBuilder sql = new StringBuilder("""
                SELECT * FROM (
                    SELECT r.id, r.reporter_user_id, r.target_type, r.target_id, r.reason, r.description,
                           r.case_id, r.created_at,
                           (SELECT o.owner_user_id FROM spot_owners o
                            WHERE r.target_type = 'PARKING_SPOT' AND o.parking_spot_id = r.target_id) AS spot_owner,
                           (SELECT o.owner_user_id FROM media_spot_links l
                            JOIN spot_owners o ON o.parking_spot_id = l.parking_spot_id
                            WHERE r.target_type = 'MEDIA' AND l.media_id = r.target_id) AS photo_spot_owner,
                           (SELECT c.owner_user_id FROM moderation_cases c WHERE c.id = r.case_id) AS case_owner
                    FROM user_reports r
                ) x
                WHERE NOT COALESCE(x.spot_owner = ? OR x.photo_spot_owner = ? OR x.case_owner = ?, false)
                """);
        if (hideAboutViewerAccount) {
            sql.append(" AND NOT (x.target_type = 'USER' AND x.target_id = ?)");
        }
        if (withoutCaseOnly) {
            sql.append(" AND x.case_id IS NULL");
        }
        sql.append(" ORDER BY x.created_at DESC, x.id LIMIT ? OFFSET ?");
        return sql.toString();
    }
}
