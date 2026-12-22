package com.parkio.auth.infrastructure.persistence.jpa;

import com.parkio.auth.domain.admin.AdminAuditAction;
import com.parkio.auth.domain.admin.AdminAuditResult;
import com.parkio.auth.infrastructure.persistence.entity.AdminAuditEventEntity;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.JpaSpecificationExecutor;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface AdminAuditEventJpaRepository
        extends JpaRepository<AdminAuditEventEntity, UUID>, JpaSpecificationExecutor<AdminAuditEventEntity> {

    List<AdminAuditEventEntity> findByTargetResourceTypeAndTargetResourceIdOrderByOccurredAtDesc(
            String targetResourceType, UUID targetResourceId, org.springframework.data.domain.Pageable pageable);

    /** Rows about the account or by it whose details contain this text (no LIKE wildcards in it). */
    @Query("""
            select event
              from AdminAuditEventEntity event
             where event.metadataJson like concat('%', :metadataPart, '%')
               and (event.actorUserId = :accountId
                    or (event.targetResourceType = :targetResourceType and event.targetResourceId = :accountId))
            """)
    List<AdminAuditEventEntity> findOfAccountWithMetadata(
            @Param("accountId") UUID accountId,
            @Param("targetResourceType") String targetResourceType,
            @Param("metadataPart") String metadataPart);
}
