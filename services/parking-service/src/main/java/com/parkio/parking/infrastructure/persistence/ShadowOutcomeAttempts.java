package com.parkio.parking.infrastructure.persistence;

import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Failed runs of one shadow job per outcome, in a table shaped like {@code trust_shadow_outcome_attempts}
 * (V46): after {@link TrustShadowAttemptsAdapter#RUNS_BEFORE_SET_ASIDE} failed runs in a row the job's
 * claim leaves the outcome out for a day at a time, so a few outcomes that always fail cannot keep every
 * place of every batch (PKDB-12). Set aside is not given up: one run a day lets a later build, or a
 * repaired row, go through without anyone redriving it.
 */
final class ShadowOutcomeAttempts {

    private final String table;
    private final JdbcTemplate jdbc;
    private final TransactionTemplate transactions;

    ShadowOutcomeAttempts(String table, JdbcTemplate jdbc, PlatformTransactionManager transactionManager) {
        this.table = table;
        this.jdbc = jdbc;
        this.transactions = new TransactionTemplate(transactionManager);
        this.transactions.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
    }

    /**
     * One more failed run, in its own transaction, so the count does not share the fate of the run
     * that claimed the outcome. Returns whether the outcome is now set aside.
     */
    boolean recordFailure(UUID outcomeRecordId, String stage) {
        Integer attempts = transactions.execute(status -> jdbc.queryForObject("""
                INSERT INTO %s AS a (outcome_history_id, attempts, next_attempt_at, last_failure, updated_at)
                VALUES (?, 1, now(), ?, now())
                ON CONFLICT (outcome_history_id) DO UPDATE
                SET attempts = a.attempts + 1,
                    next_attempt_at = CASE WHEN a.attempts + 1 >= ? THEN now() + INTERVAL '1 day' ELSE now() END,
                    last_failure = EXCLUDED.last_failure,
                    updated_at = now()
                RETURNING attempts
                """.formatted(table), Integer.class, outcomeRecordId, stage,
                TrustShadowAttemptsAdapter.RUNS_BEFORE_SET_ASIDE));
        return attempts != null && attempts >= TrustShadowAttemptsAdapter.RUNS_BEFORE_SET_ASIDE;
    }

    /** Outcomes set aside now, also those set aside before the process started (for the set-aside gauge). */
    long countSetAside() {
        Long count = jdbc.queryForObject("SELECT count(*) FROM " + table + " WHERE attempts >= ?", Long.class,
                TrustShadowAttemptsAdapter.RUNS_BEFORE_SET_ASIDE);
        return count == null ? 0 : count;
    }

    /** The outcome went through: in the caller's transaction, the one that wrote its ledger row. */
    void clear(UUID outcomeRecordId) {
        jdbc.update("DELETE FROM " + table + " WHERE outcome_history_id = ?", outcomeRecordId);
    }
}
