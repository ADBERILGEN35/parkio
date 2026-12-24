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
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Optional;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

/**
 * Claims the outcomes the trust job evaluates. A claim reads what was stored since the first outcome the
 * claim before it found pending, not every outcome of the retention period to see that it has its ledger
 * row. It starts over at the first outcome in every process, so also after a switch of the policy version,
 * and once a day.
 */
@Component
public class ValidatedOutcomeForTrustReadRepositoryAdapter implements ValidatedOutcomeForTrustReadPort {

    private static final Logger log = LoggerFactory.getLogger(ValidatedOutcomeForTrustReadRepositoryAdapter.class);

    /** Derived from the evidence rule itself, so the claim filter cannot drift from it. */
    static final List<String> EVIDENCE_OUTCOMES = Arrays.stream(OutcomeClassification.values())
            .flatMap(classification -> Arrays.stream(OutcomeReason.values())
                    .filter(reason -> ValidatedTrustEvidenceFactory.isReporterEvidence(classification, reason))
                    .map(reason -> classification.name() + '/' + reason.name()))
            .toList();

    /**
     * An outcome's time is taken before its transaction commits, so it can become visible behind outcomes
     * that were already claimed. No transaction of this service stays open nearly as long.
     */
    static final Duration LATE_COMMIT_MARGIN = Duration.ofMinutes(10);

    /** How often a claim looks at every outcome of the period again, for whatever got behind the start of the others. */
    static final Duration FULL_PASS_EVERY = Duration.ofDays(1);

    private final OutcomeHistoryJpaRepository outcomes;
    private final OutcomeHistoryRecordReader historyReader;
    private final TrustShadowObserverPort observer;
    private final TrustShadowAttemptsPort attempts;
    private final OutcomeHistoryPeriod period;
    private final TrustShadowPolicy policy;
    private final Clock clock;

    private volatile Instant createdFrom = Instant.EPOCH;
    private volatile Instant lastFullPass = Instant.EPOCH;

    public ValidatedOutcomeForTrustReadRepositoryAdapter(
            OutcomeHistoryJpaRepository outcomes,
            OutcomeHistoryRecordReader historyReader,
            TrustShadowObserverPort observer,
            TrustShadowAttemptsPort attempts,
            TrustShadowPolicy policy,
            OutcomeHistoryPeriod period,
            Clock clock) {
        this.outcomes = outcomes;
        this.historyReader = historyReader;
        this.observer = observer;
        this.attempts = attempts;
        this.policy = policy;
        this.period = period;
        this.clock = clock;
    }

    @Override
    public List<ValidatedOutcomeForTrust> claimPendingReporterOutcomes(int limit) {
        List<ValidatedOutcomeForTrustRow> rows = new ArrayList<>(outcomes.claimFailedReporterOutcomes(
                EVIDENCE_OUTCOMES, policy.version(), AccountErasureHandler.ERASED_USER_SENTINEL, period.start(), limit));
        if (rows.size() < limit) {
            rows.addAll(claimNew(limit - rows.size()));
        }
        List<ValidatedOutcomeForTrust> batch = new ArrayList<>();
        for (ValidatedOutcomeForTrustRow row : rows) {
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

    /**
     * The next claim starts at the first outcome that is pending now, not behind the ones handed out here:
     * those are done only once their ledger rows are committed, and others may be left out by the limit or
     * because another transaction holds them.
     */
    private List<ValidatedOutcomeForTrustRow> claimNew(int limit) {
        Instant now = clock.instant();
        boolean fullPass = !now.isBefore(lastFullPass.plus(FULL_PASS_EVERY));
        Optional<Instant> firstPending = outcomes.findFirstPendingReporterOutcome(
                EVIDENCE_OUTCOMES, policy.version(), AccountErasureHandler.ERASED_USER_SENTINEL, period.start(),
                fullPass ? Instant.EPOCH : createdFrom);
        Instant settled = now.minus(LATE_COMMIT_MARGIN);
        createdFrom = firstPending.filter(settled::isAfter).orElse(settled);
        if (fullPass) {
            lastFullPass = now;
        }
        return firstPending.map(first -> outcomes.claimPendingReporterOutcomes(
                        EVIDENCE_OUTCOMES, policy.version(), AccountErasureHandler.ERASED_USER_SENTINEL, period.start(),
                        first, limit))
                .orElseGet(List::of);
    }
}
