package com.parkio.parking.infrastructure.persistence;

import com.parkio.parking.application.port.RewardShadowAttemptsPort;
import com.parkio.parking.application.port.RewardShadowObserverPort;
import com.parkio.parking.application.reward.RewardShadowFailureStage;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;

/** Failed runs of the reward shadow job, per outcome ({@code reward_shadow_outcome_attempts}, V51). */
@Component
public class RewardShadowAttemptsAdapter implements RewardShadowAttemptsPort {

    private static final Logger log = LoggerFactory.getLogger(RewardShadowAttemptsAdapter.class);

    private final ShadowOutcomeAttempts attempts;
    private final RewardShadowObserverPort observer;

    public RewardShadowAttemptsAdapter(
            JdbcTemplate jdbc, PlatformTransactionManager transactionManager, RewardShadowObserverPort observer) {
        this.attempts = new ShadowOutcomeAttempts("reward_shadow_outcome_attempts", jdbc, transactionManager);
        this.observer = observer;
    }

    @Override
    public void recordFailure(UUID outcomeRecordId, RewardShadowFailureStage stage) {
        if (attempts.recordFailure(outcomeRecordId, stage.name())) {
            observer.recordOutcomeSetAside();
            log.warn("Reward shadow set an outcome aside for a day outcomeId={} stage={}", outcomeRecordId, stage);
        }
    }

    @Override
    public void clearSpot(UUID parkingSpotId) {
        attempts.clearSpot(parkingSpotId);
    }

    /** For the set-aside gauge. */
    public long countSetAside() {
        return attempts.countSetAside();
    }
}
