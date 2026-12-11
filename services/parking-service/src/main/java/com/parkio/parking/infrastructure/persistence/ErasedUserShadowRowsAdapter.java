package com.parkio.parking.infrastructure.persistence;

import com.parkio.parking.application.AccountErasureHandler;
import com.parkio.parking.application.port.ErasedUserShadowRowsPort;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * The deletes of V50, a batch at a time, and the attempts rows of the erased owners' outcomes. Each statement
 * picks its rows through an index: the V46 subject_id indexes for the shadow tables, the attempts tables (only
 * outcomes that failed, so small) joined to their outcome and spot by primary key. The delete itself probes the
 * calibration copies through V26's unique (engine_type, source_evaluation_id, label_source_id) and the picked
 * rows by primary key when there are few; with a full batch against small tables the planner may hash-join a
 * sequential scan instead, the cheaper plan at that size. Rows another transaction holds are skipped and taken at
 * a later run. Erasure is not retention: there is no dry run, as in V50 and the erasure handler.
 *
 * <p>Attempts rows: the claims leave the erased owners' outcomes out, so an outcome set aside before its owner
 * was erased would never be written and its row never cleared; the set-aside gauges and their alerts would not
 * fall. Those rows hold only outcome ids and can never be used again.
 */
@Component
public class ErasedUserShadowRowsAdapter implements ErasedUserShadowRowsPort {

    /** Rows per table and run; a run that finds none costs four index probes and three reads of the attempts tables. */
    static final int BATCH_SIZE = 500;

    private static final Logger log = LoggerFactory.getLogger(ErasedUserShadowRowsAdapter.class);

    private static final String TRUST_LEDGER = """
            WITH doomed AS (
                SELECT id, evaluation_id FROM trust_ledger WHERE subject_id = ? LIMIT ? FOR UPDATE SKIP LOCKED
            ), copies AS (
                DELETE FROM calibration_observation c USING doomed d
                WHERE c.engine_type = 'TRUST' AND c.source_evaluation_id = d.evaluation_id
            )
            DELETE FROM trust_ledger t USING doomed d WHERE t.id = d.id
            """;
    private static final String TRUST_SNAPSHOT = """
            DELETE FROM trust_snapshot WHERE id IN (
                SELECT id FROM trust_snapshot WHERE subject_id = ? LIMIT ? FOR UPDATE SKIP LOCKED)
            """;
    private static final String FRAUD_LEDGER = """
            WITH doomed AS (
                SELECT id, evaluation_id FROM fraud_evaluation_ledger WHERE subject_id = ? LIMIT ?
                FOR UPDATE SKIP LOCKED
            ), copies AS (
                DELETE FROM calibration_observation c USING doomed d
                WHERE c.engine_type = 'FRAUD' AND c.source_evaluation_id = d.evaluation_id
            )
            DELETE FROM fraud_evaluation_ledger f USING doomed d WHERE f.id = d.id
            """;
    private static final String REWARD_LEDGER = """
            DELETE FROM pending_reward_ledger WHERE id IN (
                SELECT id FROM pending_reward_ledger WHERE reward_subject_id = ? LIMIT ? FOR UPDATE SKIP LOCKED)
            """;
    private static final String ATTEMPTS = """
            DELETE FROM %1$s WHERE outcome_history_id IN (
                SELECT a.outcome_history_id FROM %1$s a
                JOIN outcome_history oh ON oh.id = a.outcome_history_id
                JOIN parking_spots ps ON ps.id = oh.parking_spot_id
                WHERE ps.owner_user_id = ? LIMIT ? FOR UPDATE OF a SKIP LOCKED)
            """;
    private static final String TRUST_ATTEMPTS = ATTEMPTS.formatted("trust_shadow_outcome_attempts");
    private static final String REWARD_ATTEMPTS = ATTEMPTS.formatted("reward_shadow_outcome_attempts");
    private static final String FRAUD_ATTEMPTS = ATTEMPTS.formatted("fraud_shadow_outcome_attempts");

    private final JdbcTemplate jdbc;
    private final TransactionTemplate transactions;

    public ErasedUserShadowRowsAdapter(JdbcTemplate jdbc, PlatformTransactionManager transactionManager) {
        this.jdbc = jdbc;
        this.transactions = new TransactionTemplate(transactionManager);
        this.transactions.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
    }

    @Override
    public int deleteBatch() {
        try {
            Integer deleted = transactions.execute(status -> {
                // Bounds a wait for a calibration copy another transaction holds, as V50 does.
                jdbc.queryForObject("SELECT set_config('lock_timeout', '5s', true)", String.class);
                int trust = delete(TRUST_LEDGER);
                int snapshots = delete(TRUST_SNAPSHOT);
                int fraud = delete(FRAUD_LEDGER);
                int reward = delete(REWARD_LEDGER);
                int attempts = delete(TRUST_ATTEMPTS) + delete(REWARD_ATTEMPTS) + delete(FRAUD_ATTEMPTS);
                int total = trust + snapshots + fraud + reward + attempts;
                if (total > 0) {
                    log.info("Deleted shadow rows held under the erased-user id trustLedger={} trustSnapshot={} "
                            + "fraudLedger={} rewardLedger={} attempts={}", trust, snapshots, fraud, reward, attempts);
                }
                return total;
            });
            return deleted == null ? 0 : deleted;
        } catch (RuntimeException ex) {
            log.warn("Deleting shadow rows held under the erased-user id failed; the next run tries again cause={}",
                    ex.toString());
            return 0;
        }
    }

    private int delete(String sql) {
        return jdbc.update(sql, AccountErasureHandler.ERASED_USER_SENTINEL, BATCH_SIZE);
    }
}
