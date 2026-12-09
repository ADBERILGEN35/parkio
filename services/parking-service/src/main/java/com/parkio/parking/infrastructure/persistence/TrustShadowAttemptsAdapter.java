package com.parkio.parking.infrastructure.persistence;

import com.parkio.parking.application.port.TrustShadowAttemptsPort;
import com.parkio.parking.application.port.TrustShadowObserverPort;
import com.parkio.parking.application.trust.TrustShadowFailureStage;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

@Component
public class TrustShadowAttemptsAdapter implements TrustShadowAttemptsPort {

    /** Failed runs in a row before an outcome is set aside. */
    public static final int RUNS_BEFORE_SET_ASIDE = 5;

    /**
     * Set aside is not given up: one run a day lets a later build that can read the outcome, or
     * a repaired row, go through without anyone redriving it.
     */
    private static final String RECORD_FAILURE = """
            INSERT INTO trust_shadow_outcome_attempts AS a
                (outcome_history_id, attempts, next_attempt_at, last_failure, updated_at)
            VALUES (?, 1, now(), ?, now())
            ON CONFLICT (outcome_history_id) DO UPDATE
            SET attempts = a.attempts + 1,
                next_attempt_at = CASE WHEN a.attempts + 1 >= ? THEN now() + INTERVAL '1 day' ELSE now() END,
                last_failure = EXCLUDED.last_failure,
                updated_at = now()
            RETURNING attempts
            """;

    private final JdbcTemplate jdbc;
    private final TrustShadowObserverPort observer;
    private final TransactionTemplate transactions;

    public TrustShadowAttemptsAdapter(
            JdbcTemplate jdbc, PlatformTransactionManager transactionManager, TrustShadowObserverPort observer) {
        this.jdbc = jdbc;
        this.observer = observer;
        this.transactions = new TransactionTemplate(transactionManager);
        this.transactions.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
    }

    /**
     * In its own transaction, so the count does not share the fate of the run that claimed the
     * outcome. The claim's lock leaves the foreign key check on the outcome free, as for a ledger row.
     */
    @Override
    public void clear(UUID outcomeRecordId) {
        jdbc.update("DELETE FROM trust_shadow_outcome_attempts WHERE outcome_history_id = ?", outcomeRecordId);
    }

    /**
     * Outcomes set aside now: failed at least {@link #RUNS_BEFORE_SET_ASIDE} runs in a row and not
     * written since ({@link #clear} removes the row of an outcome that went through).
     */
    public long countSetAside() {
        Long count = jdbc.queryForObject(
                "SELECT count(*) FROM trust_shadow_outcome_attempts WHERE attempts >= ?",
                Long.class, RUNS_BEFORE_SET_ASIDE);
        return count == null ? 0 : count;
    }

    @Override
    public void recordFailure(UUID outcomeRecordId, TrustShadowFailureStage stage) {
        Integer attempts = transactions.execute(status -> jdbc.queryForObject(
                RECORD_FAILURE, Integer.class, outcomeRecordId, stage.name(), RUNS_BEFORE_SET_ASIDE));
        if (attempts != null && attempts >= RUNS_BEFORE_SET_ASIDE) {
            observer.recordOutcomeSetAside();
        }
    }
}
