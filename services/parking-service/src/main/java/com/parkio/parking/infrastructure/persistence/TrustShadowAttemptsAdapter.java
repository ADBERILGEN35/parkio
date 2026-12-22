package com.parkio.parking.infrastructure.persistence;

import com.parkio.parking.application.port.TrustShadowAttemptsPort;
import com.parkio.parking.application.port.TrustShadowObserverPort;
import com.parkio.parking.application.trust.TrustShadowFailureStage;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;

/** Failed runs of the trust shadow job, per outcome ({@code trust_shadow_outcome_attempts}, V46). */
@Component
public class TrustShadowAttemptsAdapter implements TrustShadowAttemptsPort {

    /** Failed runs in a row before an outcome is set aside. */
    public static final int RUNS_BEFORE_SET_ASIDE = 5;

    private final ShadowOutcomeAttempts attempts;
    private final TrustShadowObserverPort observer;

    public TrustShadowAttemptsAdapter(
            JdbcTemplate jdbc, PlatformTransactionManager transactionManager, TrustShadowObserverPort observer) {
        this.attempts = new ShadowOutcomeAttempts("trust_shadow_outcome_attempts", jdbc, transactionManager);
        this.observer = observer;
    }

    /**
     * In its own transaction, so the count does not share the fate of the run that claimed the
     * outcome. The claim's lock leaves the foreign key check on the outcome free, as for a ledger row.
     */
    @Override
    public void recordFailure(UUID outcomeRecordId, TrustShadowFailureStage stage) {
        if (attempts.recordFailure(outcomeRecordId, stage.name())) {
            observer.recordOutcomeSetAside();
        }
    }

    @Override
    public void clear(UUID outcomeRecordId) {
        attempts.clear(outcomeRecordId);
    }

    /**
     * Outcomes set aside now: failed at least {@link #RUNS_BEFORE_SET_ASIDE} runs in a row and not
     * written since ({@link #clear} removes the row of an outcome that went through).
     */
    public long countSetAside() {
        return attempts.countSetAside();
    }
}
