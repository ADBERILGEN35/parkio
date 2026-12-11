package com.parkio.parking.infrastructure.persistence.jpa;

import com.parkio.parking.infrastructure.persistence.entity.TrustLedgerEntity;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface TrustLedgerJpaRepository extends JpaRepository<TrustLedgerEntity, UUID> {

    Optional<TrustLedgerEntity> findByEvaluationId(UUID evaluationId);

    List<TrustLedgerEntity> findBySubjectTypeAndSubjectIdOrderByEvaluatedAtAscIdAsc(String subjectType, UUID subjectId);

    /** The version's rows in canonical order: idx_trust_ledger_subject_domain_version_evaluated (V52). */
    List<TrustLedgerEntity> findBySubjectTypeAndSubjectIdAndTrustDomainAndTrustPolicyVersionOrderByEvaluatedAtAscIdAsc(
            String subjectType, UUID subjectId, String trustDomain, String trustPolicyVersion);

    /** One spot's rows of the version in order: idx_trust_ledger_subject_domain_version_group (V52). */
    List<TrustLedgerEntity>
            findBySubjectTypeAndSubjectIdAndTrustDomainAndTrustPolicyVersionAndSourceEvidenceGroupIdOrderByEvaluatedAtAscIdAsc(
                    String subjectType, UUID subjectId, String trustDomain, String trustPolicyVersion, UUID sourceEvidenceGroupId);

    /** Served by idx_trust_ledger_subject_domain_version_evaluated (V52): one index entry; reads no JSON. */
    @Query("""
            SELECT max(entry.evaluatedAt) FROM TrustLedgerEntity entry
            WHERE entry.subjectType = :subjectType
              AND entry.subjectId = :subjectId
              AND entry.trustDomain = :trustDomain
              AND entry.trustPolicyVersion = :trustPolicyVersion
            """)
    Optional<Instant> findLatestEvaluatedAt(
            @Param("subjectType") String subjectType,
            @Param("subjectId") UUID subjectId,
            @Param("trustDomain") String trustDomain,
            @Param("trustPolicyVersion") String trustPolicyVersion);
}

