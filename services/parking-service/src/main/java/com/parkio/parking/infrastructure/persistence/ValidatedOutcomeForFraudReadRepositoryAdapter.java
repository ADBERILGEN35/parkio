package com.parkio.parking.infrastructure.persistence;

import com.parkio.parking.application.AccountErasureHandler;
import com.parkio.parking.application.fraud.FraudShadowFailureStage;
import com.parkio.parking.application.fraud.ValidatedOutcomeForFraud;
import com.parkio.parking.application.port.FraudShadowAttemptsPort;
import com.parkio.parking.application.port.FraudShadowObserverPort;
import com.parkio.parking.application.port.ValidatedOutcomeForFraudReadPort;
import com.parkio.parking.infrastructure.persistence.jpa.OutcomeHistoryJpaRepository;
import com.parkio.parking.infrastructure.persistence.jpa.ValidatedOutcomeForTrustRow;
import com.parkio.parking.infrastructure.persistence.trust.OutcomeHistoryRecordReader;
import java.util.ArrayList;
import java.util.List;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

@Component
public class ValidatedOutcomeForFraudReadRepositoryAdapter implements ValidatedOutcomeForFraudReadPort {

    private static final Logger log = LoggerFactory.getLogger(ValidatedOutcomeForFraudReadRepositoryAdapter.class);

    private final OutcomeHistoryJpaRepository outcomes;
    private final OutcomeHistoryRecordReader historyReader;
    private final FraudShadowObserverPort observer;
    private final FraudShadowAttemptsPort attempts;
    private final OutcomeHistoryPeriod period;

    public ValidatedOutcomeForFraudReadRepositoryAdapter(
            OutcomeHistoryJpaRepository outcomes,
            OutcomeHistoryRecordReader historyReader,
            FraudShadowObserverPort observer,
            FraudShadowAttemptsPort attempts,
            OutcomeHistoryPeriod period) {
        this.outcomes = outcomes;
        this.historyReader = historyReader;
        this.observer = observer;
        this.attempts = attempts;
        this.period = period;
    }

    @Override
    public List<ValidatedOutcomeForFraud> claimPendingReporterFraudCandidates(int limit) {
        List<ValidatedOutcomeForFraud> batch = new ArrayList<>();
        for (ValidatedOutcomeForTrustRow row :
                outcomes.claimPendingReporterFraudCandidates(AccountErasureHandler.ERASED_USER_SENTINEL, period.start(), limit)) {
            try {
                batch.add(new ValidatedOutcomeForFraud(
                        historyReader.read(row.getId())
                                .orElseThrow(() -> new IllegalStateException("Missing outcome history " + row.getId())),
                        row.getOwnerUserId()));
            } catch (RuntimeException ex) {
                // As for trust: a row this build cannot read is left for a later run instead of
                // failing every row claimed with it, and its runs are counted (PKDB-12).
                observer.recordOutcomeUnreadable();
                attempts.recordFailure(row.getId(), FraudShadowFailureStage.OUTCOME_READ_FAILURE);
                log.warn("Fraud shadow left an unreadable outcome outcomeId={} cause={}", row.getId(), ex.toString());
            }
        }
        return batch;
    }
}
