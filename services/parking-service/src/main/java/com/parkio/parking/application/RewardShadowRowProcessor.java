package com.parkio.parking.application;

import com.parkio.parking.application.port.ParkingOwnerFence;
import com.parkio.parking.application.reward.RewardShadowProcessingResult;
import com.parkio.parking.application.reward.ValidatedOutcomeForReward;
import java.util.Objects;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Processes one reward-shadow candidate in its own transaction. A reporter erased since the claim
 * read them is not written again.
 */
@Component
public class RewardShadowRowProcessor {

    private final RewardShadowApplicationService service;
    private final ParkingOwnerFence ownerFence;
    private final TransactionTemplate transactions;

    public RewardShadowRowProcessor(
            RewardShadowApplicationService service,
            ParkingOwnerFence ownerFence,
            PlatformTransactionManager transactionManager) {
        this.service = Objects.requireNonNull(service, "service");
        this.ownerFence = Objects.requireNonNull(ownerFence, "ownerFence");
        this.transactions = new TransactionTemplate(Objects.requireNonNull(transactionManager, "transactionManager"));
        this.transactions.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
    }

    public RewardShadowProcessingResult process(ValidatedOutcomeForReward candidate) {
        return Objects.requireNonNull(transactions.execute(status -> ownerFence.admitWrite(candidate.reporterUserId())
                ? service.process(candidate)
                : RewardShadowProcessingResult.skipped(candidate.outcomeRecord().recordId())), "result");
    }
}
