package com.parkio.parking.infrastructure.persistence;

import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataIntegrityViolationException;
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
 *
 * <p>The calibration job counts its failed ledger rows the same way, in tables keyed by evaluation id (V56).
 */
final class ShadowOutcomeAttempts {

    private static final Logger log = LoggerFactory.getLogger(ShadowOutcomeAttempts.class);

    private final String table;
    private final String key;
    private final int runsBeforeSetAside;
    private final JdbcTemplate jdbc;
    private final TransactionTemplate transactions;

    ShadowOutcomeAttempts(String table, JdbcTemplate jdbc, PlatformTransactionManager transactionManager) {
        this(table, "outcome_history_id", TrustShadowAttemptsAdapter.RUNS_BEFORE_SET_ASIDE, jdbc, transactionManager);
    }

    ShadowOutcomeAttempts(String table, String key, int runsBeforeSetAside,
                          JdbcTemplate jdbc, PlatformTransactionManager transactionManager) {
        this.table = table;
        this.key = key;
        this.runsBeforeSetAside = runsBeforeSetAside;
        this.jdbc = jdbc;
        this.transactions = new TransactionTemplate(transactionManager);
        this.transactions.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
    }

    /**
     * One more failed run, in its own transaction, so the count does not share the fate of the run
     * that claimed the row. Returns whether the row is now set aside. A row deleted since the run read it
     * (an account erasure, a retention job) has nothing left to count.
     */
    boolean recordFailure(UUID rowId, String stage) {
        try {
            Integer attempts = transactions.execute(status -> jdbc.queryForObject("""
                    INSERT INTO %1$s AS a (%2$s, attempts, next_attempt_at, last_failure, updated_at)
                    VALUES (?, 1, CASE WHEN 1 >= ? THEN now() + INTERVAL '1 day' ELSE now() END, ?, now())
                    ON CONFLICT (%2$s) DO UPDATE
                    SET attempts = a.attempts + 1,
                        next_attempt_at = CASE WHEN a.attempts + 1 >= ? THEN now() + INTERVAL '1 day' ELSE now() END,
                        last_failure = EXCLUDED.last_failure,
                        updated_at = now()
                    RETURNING attempts
                    """.formatted(table, key), Integer.class, rowId, runsBeforeSetAside, stage, runsBeforeSetAside));
            return attempts != null && attempts >= runsBeforeSetAside;
        } catch (DataIntegrityViolationException ex) {
            log.info("Failed run not counted, its row is gone table={} cause={}", table, ex.getMostSpecificCause().toString());
            return false;
        }
    }

    /** Rows set aside now, also those set aside before the process started (for the set-aside gauge). */
    long countSetAside() {
        Long count = jdbc.queryForObject("SELECT count(*) FROM " + table + " WHERE attempts >= ?", Long.class,
                runsBeforeSetAside);
        return count == null ? 0 : count;
    }

    /** Every outcome of the spot, for a table keyed by outcome: in the caller's transaction. */
    void clearSpot(UUID parkingSpotId) {
        jdbc.update("DELETE FROM " + table + " WHERE " + key
                + " IN (SELECT id FROM outcome_history WHERE parking_spot_id = ?)", parkingSpotId);
    }

    /** The row went through: in the caller's transaction, the one that wrote its result. */
    void clear(UUID rowId) {
        jdbc.update("DELETE FROM " + table + " WHERE " + key + " = ?", rowId);
    }
}
