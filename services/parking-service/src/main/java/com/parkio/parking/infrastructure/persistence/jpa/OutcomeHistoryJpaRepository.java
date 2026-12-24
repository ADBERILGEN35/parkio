package com.parkio.parking.infrastructure.persistence.jpa;

import com.parkio.parking.infrastructure.persistence.entity.OutcomeHistoryEntity;
import java.time.Instant;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface OutcomeHistoryJpaRepository extends JpaRepository<OutcomeHistoryEntity, UUID> {

    Optional<OutcomeHistoryEntity> findTopByParkingSpotIdOrderByEvaluatedAtDescIdDesc(UUID parkingSpotId);

    Optional<OutcomeHistoryEntity> findTopByParkingSpotIdAndEvaluatedAtLessThanEqualOrderByEvaluatedAtDescIdDesc(
            UUID parkingSpotId,
            Instant cutoffInclusive);

    Optional<OutcomeHistoryEntity> findByEvaluationId(UUID evaluationId);

    List<OutcomeHistoryEntity> findByParkingSpotIdOrderByEvaluatedAtAscIdAsc(UUID parkingSpotId);

    /*
     * Claim queries for the shadow jobs (trust, reward, fraud). A job holds its claim open while each
     * row is appended to a ledger in a new transaction, so the lock must leave two things free:
     *  - NO KEY: the ledger's foreign key check on the claimed outcome_history row. FOR UPDATE blocks
     *    it, and the job then waits for itself; PostgreSQL cannot detect that.
     *  - OF oh: the parking_spots rows, which users update while a batch runs.
     * A second instance still skips claimed rows.
     *
     * An outcome whose runs keep failing writes no ledger row, so each job counts its failed runs
     * per outcome ({@code *_shadow_outcome_attempts}) and leaves it out until its next attempt
     * (PKDB-12); otherwise a few of them would take every place of every batch.
     *
     * No claim hands out an outcome of a spot whose owner was erased: erasure moves the spot to the
     * shared erased-user id ({@code erasedOwner}) and deletes the owner's shadow rows (owner
     * decision D-C1), so one synthetic reporter must not collect everyone's outcomes again.
     *
     * Each claim starts at {@code evaluatedFrom}, the start of the period outcomes are kept for. The
     * reward and fraud claims (both jobs are off by default) read the outcomes that already have their
     * ledger row again at every tick, so a tick of theirs costs more the more outcomes the period has.
     * The trust claim reads only what was stored since {@code createdFrom} and what failed before.
     */

    /**
     * The conditions of what the trust job has to evaluate, for an outcome {@code oh} and its spot {@code ps}.
     * {@code evidenceOutcomes} lists, as {@code CLASSIFICATION/PRIMARY_REASON}, the outcomes that
     * become trust evidence. The others never get the ledger row that takes a row out of the
     * claim, so without the filter the oldest {@code limit} of them would fill every batch.
     * {@code policyVersion} is the trust policy the job writes (D-C2): after a switch, outcomes with
     * only a ledger row of the other version are claimed again.
     */
    String AND_EVIDENCE_WITHOUT_TRUST_ROW = """
                      AND oh.evaluated_at >= :evaluatedFrom
                      AND (oh.classification || '/' || oh.primary_reason) IN (:evidenceOutcomes)
                      AND ps.owner_user_id <> :erasedOwner
                      AND NOT EXISTS (
                        SELECT 1
                        FROM trust_ledger tl
                        WHERE tl.source_outcome_record_id = oh.id
                          AND tl.subject_type = 'REPORTER'
                          AND tl.subject_id = ps.owner_user_id
                          AND tl.trust_domain = 'PARKING_REPORT_ACCURACY'
                          AND tl.trust_policy_version = :policyVersion
                    )
                    """;

    /** Leaves out the outcomes a run of the trust job failed on: {@link #claimFailedReporterOutcomes} claims them. */
    String AND_NOT_TRIED_YET = """
                      AND NOT EXISTS (
                        SELECT 1
                        FROM trust_shadow_outcome_attempts ta
                        WHERE ta.outcome_history_id = oh.id
                    )
                    """;

    /**
     * When the first outcome was stored, at or after {@code createdFrom}, that the trust job has not tried
     * yet. Takes no lock and sees an outcome another transaction holds, which the claims skip.
     */
    @Query(
            value = """
                    SELECT oh.created_at
                    FROM outcome_history oh
                    JOIN parking_spots ps ON ps.id = oh.parking_spot_id
                    WHERE oh.created_at >= :createdFrom
                    """ + AND_NOT_TRIED_YET + AND_EVIDENCE_WITHOUT_TRUST_ROW + """
                    ORDER BY oh.created_at ASC, oh.id ASC
                    LIMIT 1
                    """,
            nativeQuery = true)
    Optional<Instant> findFirstPendingReporterOutcome(
            @Param("evidenceOutcomes") Collection<String> evidenceOutcomes,
            @Param("policyVersion") String policyVersion,
            @Param("erasedOwner") UUID erasedOwner,
            @Param("evaluatedFrom") Instant evaluatedFrom,
            @Param("createdFrom") Instant createdFrom);

    /** The outcomes stored since {@code createdFrom} that the trust job has not tried yet, the oldest first. */
    @Query(
            value = """
                    SELECT oh.id AS id, oh.parking_spot_id AS parkingSpotId, ps.owner_user_id AS ownerUserId
                    FROM outcome_history oh
                    JOIN parking_spots ps ON ps.id = oh.parking_spot_id
                    WHERE oh.created_at >= :createdFrom
                    """ + AND_NOT_TRIED_YET + AND_EVIDENCE_WITHOUT_TRUST_ROW + """
                    ORDER BY oh.created_at ASC, oh.id ASC
                    LIMIT :limit
                    FOR NO KEY UPDATE OF oh SKIP LOCKED
                    """,
            nativeQuery = true)
    List<ValidatedOutcomeForTrustRow> claimPendingReporterOutcomes(
            @Param("evidenceOutcomes") Collection<String> evidenceOutcomes,
            @Param("policyVersion") String policyVersion,
            @Param("erasedOwner") UUID erasedOwner,
            @Param("evaluatedFrom") Instant evaluatedFrom,
            @Param("createdFrom") Instant createdFrom,
            @Param("limit") int limit);

    /** The outcomes the trust job failed on and whose next attempt is due, however long ago they were stored. */
    @Query(
            value = """
                    SELECT oh.id AS id, oh.parking_spot_id AS parkingSpotId, ps.owner_user_id AS ownerUserId
                    FROM trust_shadow_outcome_attempts ta
                    JOIN outcome_history oh ON oh.id = ta.outcome_history_id
                    JOIN parking_spots ps ON ps.id = oh.parking_spot_id
                    WHERE ta.next_attempt_at <= now()
                    """ + AND_EVIDENCE_WITHOUT_TRUST_ROW + """
                    ORDER BY oh.evaluated_at ASC, oh.id ASC
                    LIMIT :limit
                    FOR NO KEY UPDATE OF oh SKIP LOCKED
                    """,
            nativeQuery = true)
    List<ValidatedOutcomeForTrustRow> claimFailedReporterOutcomes(
            @Param("evidenceOutcomes") Collection<String> evidenceOutcomes,
            @Param("policyVersion") String policyVersion,
            @Param("erasedOwner") UUID erasedOwner,
            @Param("evaluatedFrom") Instant evaluatedFrom,
            @Param("limit") int limit);

    @Query(
            value = """
                    SELECT oh.id AS id, oh.parking_spot_id AS parkingSpotId, ps.owner_user_id AS ownerUserId
                    FROM outcome_history oh
                    JOIN parking_spots ps ON ps.id = oh.parking_spot_id
                    WHERE oh.evaluated_at >= :evaluatedFrom
                      AND oh.classification IN ('CONFIRMED_CORRECT', 'CONFIRMED_INCORRECT', 'EXPIRED_WITHOUT_EVIDENCE')
                      AND ps.owner_user_id <> :erasedOwner
                      AND NOT EXISTS (
                        SELECT 1
                        FROM pending_reward_ledger prl
                        WHERE prl.source_parking_spot_id = oh.parking_spot_id
                          AND prl.reward_subject_type = 'USER'
                          AND prl.reward_subject_id = ps.owner_user_id
                          AND prl.contribution_role = 'REPORTER'
                          AND prl.reward_policy_version = 'reward-policy-v1'
                      )
                      AND NOT EXISTS (
                        SELECT 1
                        FROM reward_shadow_outcome_attempts ra
                        WHERE ra.outcome_history_id = oh.id
                          AND ra.next_attempt_at > now()
                    )
                    ORDER BY oh.evaluated_at ASC, oh.id ASC
                    LIMIT :limit
                    FOR NO KEY UPDATE OF oh SKIP LOCKED
                    """,
            nativeQuery = true)
    List<ValidatedOutcomeForRewardRow> claimPendingReporterRewards(
            @Param("erasedOwner") UUID erasedOwner,
            @Param("evaluatedFrom") Instant evaluatedFrom,
            @Param("limit") int limit);

    @Query(
            value = """
                    SELECT oh.id AS id, oh.parking_spot_id AS parkingSpotId, ps.owner_user_id AS ownerUserId
                    FROM outcome_history oh
                    JOIN parking_spots ps ON ps.id = oh.parking_spot_id
                    WHERE oh.evaluated_at >= :evaluatedFrom
                      AND ps.owner_user_id <> :erasedOwner
                      AND NOT EXISTS (
                        SELECT 1
                        FROM fraud_evaluation_ledger fel
                        WHERE fel.source_outcome_record_id = oh.id
                          AND fel.subject_type = 'USER'
                          AND fel.subject_id = ps.owner_user_id
                          AND fel.fraud_domain = 'CONTRIBUTION_INTEGRITY'
                          AND fel.policy_version = 'fraud-policy-v1'
                    )
                      AND NOT EXISTS (
                        SELECT 1
                        FROM fraud_shadow_outcome_attempts fa
                        WHERE fa.outcome_history_id = oh.id
                          AND fa.next_attempt_at > now()
                    )
                    ORDER BY oh.evaluated_at ASC, oh.id ASC
                    LIMIT :limit
                    FOR NO KEY UPDATE OF oh SKIP LOCKED
                    """,
            nativeQuery = true)
    List<ValidatedOutcomeForTrustRow> claimPendingReporterFraudCandidates(
            @Param("erasedOwner") UUID erasedOwner,
            @Param("evaluatedFrom") Instant evaluatedFrom,
            @Param("limit") int limit);
}