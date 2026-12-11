package com.parkio.parking.application;

import com.parkio.parking.application.fraud.FraudShadowFailureStage;
import com.parkio.parking.application.fraud.FraudShadowProcessingResult;
import com.parkio.parking.application.fraud.ValidatedOutcomeForFraud;
import com.parkio.parking.application.port.FraudShadowAttemptsPort;
import com.parkio.parking.application.port.ParkingOwnerFence;
import java.util.Objects;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Processes one fraud-shadow candidate in its own transaction. A reporter erased since the claim
 * read them is not written again. A failed run writes nothing and is counted, so an outcome that
 * keeps failing is set aside instead of holding the head of every batch (PKDB-12).
 */
@Component
public class FraudShadowRowProcessor {

    private static final int MIN_ATTEMPTS = 1;

    private final FraudShadowApplicationService service;
    private final ParkingOwnerFence ownerFence;
    private final FraudShadowAttemptsPort attempts;
    private final int maxAttempts;
    private final TransactionTemplate transactions;

    public FraudShadowRowProcessor(
            FraudShadowApplicationService service,
            ParkingOwnerFence ownerFence,
            FraudShadowAttemptsPort attempts,
            PlatformTransactionManager transactionManager,
            @Value("${parkio.lifecycle.fraud-shadow.max-attempts:3}") int maxAttempts) {
        this.service = Objects.requireNonNull(service, "service");
        this.ownerFence = Objects.requireNonNull(ownerFence, "ownerFence");
        this.attempts = Objects.requireNonNull(attempts, "attempts");
        this.maxAttempts = Math.max(MIN_ATTEMPTS, maxAttempts);
        this.transactions = new TransactionTemplate(Objects.requireNonNull(transactionManager, "transactionManager"));
        this.transactions.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
    }

    public FraudShadowProcessingResult process(ValidatedOutcomeForFraud candidate) {
        UUID outcomeId = candidate.outcomeRecord().recordId();
        FraudShadowProcessingResult result = Objects.requireNonNull(transactions.execute(status -> {
            if (!ownerFence.admitWrite(candidate.reporterUserId())) {
                return FraudShadowProcessingResult.skipped(outcomeId);
            }
            FraudShadowProcessingResult processed = service.process(candidate);
            if (processed.status() == FraudShadowProcessingResult.Status.FAILED) {
                status.setRollbackOnly();
            } else if (processed.status() != FraudShadowProcessingResult.Status.SKIPPED) {
                // With the ledger row that took the outcome out of the claim; a duplicate leaves
                // the transaction usable (the ledger insert does nothing on a conflict).
                attempts.clear(outcomeId);
            }
            return processed;
        }), "result");
        if (result.status() == FraudShadowProcessingResult.Status.FAILED) {
            attempts.recordFailure(
                    outcomeId, result.failureStage().orElse(FraudShadowFailureStage.LEDGER_APPEND_FAILURE));
        }
        return result;
    }
}
