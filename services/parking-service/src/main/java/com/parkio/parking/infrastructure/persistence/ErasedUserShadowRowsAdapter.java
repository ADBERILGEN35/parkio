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
 * The deletes of V50, a batch at a time: each statement finds its rows through the V46 subject_id indexes and
 * the calibration copies through V26's unique (engine_type, source_evaluation_id, label_source_id). Rows
 * another transaction holds are skipped and taken at a later run. Erasure is not retention: there is no dry
 * run, as in V50 and the erasure handler.
 */
@Component
public class ErasedUserShadowRowsAdapter implements ErasedUserShadowRowsPort {

    /** Rows per table and run; a run that finds none costs four index probes. */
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
                if (trust + snapshots + fraud + reward > 0) {
                    log.info("Deleted shadow rows held under the erased-user id trustLedger={} trustSnapshot={} "
                            + "fraudLedger={} rewardLedger={}", trust, snapshots, fraud, reward);
                }
                return trust + snapshots + fraud + reward;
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
