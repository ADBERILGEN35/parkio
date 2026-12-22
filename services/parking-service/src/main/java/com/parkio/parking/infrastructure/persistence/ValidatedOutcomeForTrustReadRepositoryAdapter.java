package com.parkio.parking.infrastructure.persistence;

import com.parkio.parking.application.AccountErasureHandler;
import com.parkio.parking.application.port.TrustShadowAttemptsPort;
import com.parkio.parking.application.port.TrustShadowObserverPort;
import com.parkio.parking.application.port.ValidatedOutcomeForTrustReadPort;
import com.parkio.parking.application.trust.TrustShadowFailureStage;
import com.parkio.parking.application.trust.TrustShadowPolicy;
import com.parkio.parking.application.trust.ValidatedOutcomeForTrust;
import com.parkio.parking.infrastructure.persistence.jpa.OutcomeHistoryJpaRepository;
import com.parkio.parking.infrastructure.persistence.jpa.ValidatedOutcomeForTrustRow;
import com.parkio.parking.infrastructure.persistence.trust.OutcomeHistoryRecordReader;
import com.parkio.parking.outcome.OutcomeClassification;
import com.parkio.parking.outcome.OutcomeReason;
import com.parkio.parking.trust.ValidatedTrustEvidenceFactory;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

@Component
public class ValidatedOutcomeForTrustReadRepositoryAdapter implements ValidatedOutcomeForTrustReadPort {

    private static final Logger log = LoggerFactory.getLogger(ValidatedOutcomeForTrustReadRepositoryAdapter.class);

    /** Derived from the evidence rule itself, so the claim filter cannot drift from it. */
    static final List<String> EVIDENCE_OUTCOMES = Arrays.stream(OutcomeClassification.values())
            .flatMap(classification -> Arrays.stream(OutcomeReason.values())
                    .filter(reason -> ValidatedTrustEvidenceFactory.isReporterEvidence(classification, reason))
                    .map(reason -> classification.name() + '/' + reason.name()))
            .toList();

    private final OutcomeHistoryJpaRepository outcomes;
    private final OutcomeHistoryRecordReader historyReader;
    private final TrustShadowObserverPort observer;
    private final TrustShadowAttemptsPort attempts;
    private final OutcomeHistoryPeriod period;
    private final TrustShadowPolicy policy;

    public ValidatedOutcomeForTrustReadRepositoryAdapter(
            OutcomeHistoryJpaRepository outcomes,
            OutcomeHistoryRecordReader historyReader,
            TrustShadowObserverPort observer,
            TrustShadowAttemptsPort attempts,
            TrustShadowPolicy policy,
            OutcomeHistoryPeriod period) {
        this.outcomes = outcomes;
        this.historyReader = historyReader;
        this.observer = observer;
        this.attempts = attempts;
        this.policy = policy;
        this.period = period;
    }

    @Override
    public List<ValidatedOutcomeForTrust> claimPendingReporterOutcomes(int limit) {
        List<ValidatedOutcomeForTrust> batch = new ArrayList<>();
        for (ValidatedOutcomeForTrustRow row : outcomes.claimPendingReporterOutcomes(
                EVIDENCE_OUTCOMES, policy.version(), AccountErasureHandler.ERASED_USER_SENTINEL, period.start(), limit)) {
            try {
                batch.add(new ValidatedOutcomeForTrust(
                        historyReader.read(row.getId())
                                .orElseThrow(() -> new IllegalStateException("Missing outcome history " + row.getId())),
                        row.getOwnerUserId()));
            } catch (RuntimeException ex) {
                // A row this build cannot read (written by a newer one, or damaged) is left for a
                // later run; failing here would fail every row claimed with it, on every run.
                // It is counted and not only logged, and its runs are counted so that it stops
                // taking a place in every batch.
                observer.recordOutcomeUnreadable();
                attempts.recordFailure(row.getId(), TrustShadowFailureStage.OUTCOME_READ_FAILURE);
                log.warn("Trust shadow left an unreadable outcome outcomeId={} cause={}", row.getId(), ex.toString());
            }
        }
        return batch;
    }
}
