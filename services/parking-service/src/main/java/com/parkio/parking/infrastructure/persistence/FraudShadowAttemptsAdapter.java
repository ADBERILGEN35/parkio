package com.parkio.parking.infrastructure.persistence;

import com.parkio.parking.application.port.FraudShadowAttemptsPort;
import com.parkio.parking.application.port.FraudShadowObserverPort;
import com.parkio.parking.application.fraud.FraudShadowFailureStage;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;

/** Failed runs of the fraud shadow job, per outcome ({@code fraud_shadow_outcome_attempts}, V51). */
@Component
public class FraudShadowAttemptsAdapter implements FraudShadowAttemptsPort {

    private static final Logger log = LoggerFactory.getLogger(FraudShadowAttemptsAdapter.class);

    private final ShadowOutcomeAttempts attempts;
    private final FraudShadowObserverPort observer;

    public FraudShadowAttemptsAdapter(
            JdbcTemplate jdbc, PlatformTransactionManager transactionManager, FraudShadowObserverPort observer) {
        this.attempts = new ShadowOutcomeAttempts("fraud_shadow_outcome_attempts", jdbc, transactionManager);
        this.observer = observer;
    }

    @Override
    public void recordFailure(UUID outcomeRecordId, FraudShadowFailureStage stage) {
        if (attempts.recordFailure(outcomeRecordId, stage.name())) {
            observer.recordOutcomeSetAside();
            log.warn("Fraud shadow set an outcome aside for a day outcomeId={} stage={}", outcomeRecordId, stage);
        }
    }

    @Override
    public void clear(UUID outcomeRecordId) {
        attempts.clear(outcomeRecordId);
    }

    /** For the set-aside gauge. */
    public long countSetAside() {
        return attempts.countSetAside();
    }
}
