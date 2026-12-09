package com.parkio.moderation.infrastructure.persistence;

import com.parkio.moderation.application.port.UserReportRepository;
import com.parkio.moderation.domain.ModerationReason;
import com.parkio.moderation.domain.ModerationTargetType;
import com.parkio.moderation.domain.UserReport;
import com.parkio.moderation.infrastructure.persistence.jpa.UserReportJpaRepository;
import com.parkio.moderation.infrastructure.persistence.mapper.ModerationPersistenceMapper;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.springframework.data.domain.PageRequest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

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

    @Override
    public boolean existsByReporterAndCaseId(UUID reporterUserId, UUID caseId) {
        return jpa.existsByReporterUserIdAndCaseId(reporterUserId, caseId);
    }

    @Override
    public List<UserReport> findByReporterUserId(UUID reporterUserId) {
        return jpa.findByReporterUserIdOrderByCreatedAtDesc(reporterUserId).stream()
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
    public List<UserReport> findRecent(boolean withoutCaseOnly, UUID viewerId, boolean hideAboutViewerAccount,
                                       int page, int size) {
        StringBuilder sql = new StringBuilder("""
                SELECT r.id, r.reporter_user_id, r.target_type, r.target_id, r.reason, r.description,
                       r.case_id, r.created_at
                FROM user_reports r
                WHERE NOT (r.target_type = 'PARKING_SPOT' AND EXISTS (
                          SELECT 1 FROM spot_owners o
                          WHERE o.parking_spot_id = r.target_id AND o.owner_user_id = ?))
                  AND NOT EXISTS (
                          SELECT 1 FROM moderation_cases c WHERE c.id = r.case_id AND c.owner_user_id = ?)
                """);
        List<Object> args = new ArrayList<>(List.of(viewerId, viewerId));
        if (hideAboutViewerAccount) {
            sql.append(" AND NOT (r.target_type = 'USER' AND r.target_id = ?)");
            args.add(viewerId);
        }
        if (withoutCaseOnly) {
            sql.append(" AND r.case_id IS NULL");
        }
        sql.append(" ORDER BY r.created_at DESC, r.id LIMIT ? OFFSET ?");
        args.add(size);
        args.add((long) page * size);
        return jdbc.query(sql.toString(), (rs, rowNum) -> new UserReport(
                rs.getObject("id", UUID.class),
                rs.getObject("reporter_user_id", UUID.class),
                ModerationTargetType.valueOf(rs.getString("target_type")),
                rs.getObject("target_id", UUID.class),
                ModerationReason.valueOf(rs.getString("reason")),
                rs.getString("description"),
                rs.getObject("case_id", UUID.class),
                rs.getTimestamp("created_at").toInstant()), args.toArray());
    }
}
