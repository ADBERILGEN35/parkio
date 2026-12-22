package com.parkio.parking.infrastructure.persistence;

import com.parkio.parking.application.AccountErasureHandler;
import com.parkio.parking.application.port.RewardShadowAttemptsPort;
import com.parkio.parking.application.port.RewardShadowObserverPort;
import com.parkio.parking.application.port.ValidatedOutcomeForRewardReadPort;
import com.parkio.parking.application.reward.RewardShadowFailureStage;
import com.parkio.parking.application.reward.ValidatedOutcomeForReward;
import com.parkio.parking.infrastructure.persistence.jpa.OutcomeHistoryJpaRepository;
import com.parkio.parking.infrastructure.persistence.jpa.ValidatedOutcomeForRewardRow;
import com.parkio.parking.infrastructure.persistence.trust.OutcomeHistoryRecordReader;
import java.util.ArrayList;
import java.util.List;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

@Component
public class ValidatedOutcomeForRewardReadRepositoryAdapter implements ValidatedOutcomeForRewardReadPort {

    private static final Logger log = LoggerFactory.getLogger(ValidatedOutcomeForRewardReadRepositoryAdapter.class);

    private final OutcomeHistoryJpaRepository outcomes;
    private final OutcomeHistoryRecordReader historyReader;
    private final RewardShadowObserverPort observer;
    private final RewardShadowAttemptsPort attempts;
    private final OutcomeHistoryPeriod period;

    public ValidatedOutcomeForRewardReadRepositoryAdapter(
            OutcomeHistoryJpaRepository outcomes,
            OutcomeHistoryRecordReader historyReader,
            RewardShadowObserverPort observer,
            RewardShadowAttemptsPort attempts,
            OutcomeHistoryPeriod period) {
        this.outcomes = outcomes;
        this.historyReader = historyReader;
        this.observer = observer;
        this.attempts = attempts;
        this.period = period;
    }

    @Override
    public List<ValidatedOutcomeForReward> claimPendingReporterOutcomes(int limit) {
        List<ValidatedOutcomeForReward> batch = new ArrayList<>();
        for (ValidatedOutcomeForRewardRow row :
                outcomes.claimPendingReporterRewards(AccountErasureHandler.ERASED_USER_SENTINEL, period.start(), limit)) {
            try {
                batch.add(new ValidatedOutcomeForReward(
                        historyReader.read(row.getId())
                                .orElseThrow(() -> new IllegalStateException("Missing outcome history " + row.getId())),
                        row.getOwnerUserId()));
            } catch (RuntimeException ex) {
                // As for trust: a row this build cannot read is left for a later run instead of
                // failing every row claimed with it, and its runs are counted (PKDB-12).
                observer.recordOutcomeUnreadable();
                attempts.recordFailure(row.getId(), RewardShadowFailureStage.OUTCOME_READ_FAILURE);
                log.warn("Reward shadow left an unreadable outcome outcomeId={} cause={}", row.getId(), ex.toString());
            }
        }
        return batch;
    }
}
