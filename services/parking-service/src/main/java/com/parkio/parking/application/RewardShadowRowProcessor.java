package com.parkio.parking.application;

import com.parkio.parking.application.port.ParkingOwnerFence;
import com.parkio.parking.application.port.RewardShadowAttemptsPort;
import com.parkio.parking.application.reward.RewardShadowFailureStage;
import com.parkio.parking.application.reward.RewardShadowProcessingResult;
import com.parkio.parking.application.reward.ValidatedOutcomeForReward;
import java.util.Objects;
import java.util.UUID;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Processes one reward-shadow candidate in its own transaction. A reporter erased since the claim
 * read them is not written again. A failed run writes nothing and is counted, so an outcome that
 * keeps failing is set aside instead of holding the head of every batch (PKDB-12).
 */
@Component
public class RewardShadowRowProcessor {

    private final RewardShadowApplicationService service;
    private final ParkingOwnerFence ownerFence;
    private final RewardShadowAttemptsPort attempts;
    private final TransactionTemplate transactions;

    public RewardShadowRowProcessor(
            RewardShadowApplicationService service,
            ParkingOwnerFence ownerFence,
            RewardShadowAttemptsPort attempts,
            PlatformTransactionManager transactionManager) {
        this.service = Objects.requireNonNull(service, "service");
        this.ownerFence = Objects.requireNonNull(ownerFence, "ownerFence");
        this.attempts = Objects.requireNonNull(attempts, "attempts");
        this.transactions = new TransactionTemplate(Objects.requireNonNull(transactionManager, "transactionManager"));
        this.transactions.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
    }

    public RewardShadowProcessingResult process(ValidatedOutcomeForReward candidate) {
        UUID outcomeId = candidate.outcomeRecord().recordId();
        RewardShadowProcessingResult result = Objects.requireNonNull(transactions.execute(status -> {
            if (!ownerFence.admitWrite(candidate.reporterUserId())) {
                return RewardShadowProcessingResult.skipped(outcomeId);
            }
            RewardShadowProcessingResult processed = service.process(candidate);
            if (processed.status() == RewardShadowProcessingResult.Status.FAILED) {
                status.setRollbackOnly();
            } else if (processed.status() != RewardShadowProcessingResult.Status.SKIPPED) {
                // With the ledger row that took the spot's outcomes out of the claim; a duplicate leaves
                // the transaction usable (the ledger insert does nothing on a conflict).
                attempts.clearSpot(candidate.outcomeRecord().parkingSpotId());
            }
            return processed;
        }), "result");
        if (result.status() == RewardShadowProcessingResult.Status.FAILED) {
            attempts.recordFailure(outcomeId, result.failureStage().orElse(RewardShadowFailureStage.UNKNOWN));
        }
        return result;
    }
}
