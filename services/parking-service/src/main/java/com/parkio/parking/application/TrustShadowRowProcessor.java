package com.parkio.parking.application;

import com.parkio.parking.application.port.ParkingOwnerFence;
import com.parkio.parking.application.port.TrustShadowAttemptsPort;
import com.parkio.parking.application.trust.TrustShadowProcessingResult;
import com.parkio.parking.application.trust.TrustShadowFailureStage;
import com.parkio.parking.application.trust.ValidatedOutcomeForTrust;
import java.util.Objects;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Processes one trust-shadow candidate in its own transaction. The candidate names the reporter
 * the claim read when the run started; a reporter erased since then is not written again, and no
 * later run claims the outcome: its spot now belongs to the erased-user sentinel (D-C1).
 */
@Component
public class TrustShadowRowProcessor {

    private static final int MIN_ATTEMPTS = 1;

    private final TrustShadowApplicationService service;
    private final ParkingOwnerFence ownerFence;
    private final TrustShadowAttemptsPort attempts;
    private final int maxAttempts;
    private final TransactionTemplate transactions;

    public TrustShadowRowProcessor(
            TrustShadowApplicationService service,
            ParkingOwnerFence ownerFence,
            TrustShadowAttemptsPort attempts,
            PlatformTransactionManager transactionManager,
            @Value("${parkio.lifecycle.trust-shadow.max-attempts:3}") int maxAttempts) {
        this.service = Objects.requireNonNull(service, "service");
        this.ownerFence = Objects.requireNonNull(ownerFence, "ownerFence");
        this.attempts = Objects.requireNonNull(attempts, "attempts");
        this.maxAttempts = Math.max(MIN_ATTEMPTS, maxAttempts);
        this.transactions = new TransactionTemplate(Objects.requireNonNull(transactionManager, "transactionManager"));
        this.transactions.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
    }

    public TrustShadowProcessingResult process(ValidatedOutcomeForTrust candidate) {
        TrustShadowProcessingResult last = null;
        for (int attempt = 0; attempt < maxAttempts; attempt++) {
            last = transactions.execute(status -> {
                if (!ownerFence.admitWrite(candidate.reporterUserId())) {
                    return TrustShadowProcessingResult.skipped(candidate.outcomeRecord().recordId());
                }
                TrustShadowProcessingResult result = service.process(candidate);
                if (result.status() == TrustShadowProcessingResult.Status.FAILED) {
                    // Whatever failed, nothing of the outcome may stay: a ledger row without its
                    // snapshot would also take the outcome out of the claim for good.
                    status.setRollbackOnly();
                } else if (result.status() == TrustShadowProcessingResult.Status.APPENDED) {
                    // With the ledger row that took it out of the claim. Not on a duplicate: that
                    // transaction may already be aborted, and the first write cleared the row.
                    attempts.clear(candidate.outcomeRecord().recordId());
                }
                return result;
            });
            if (last.status() != TrustShadowProcessingResult.Status.FAILED
                    || last.failureStage().orElse(null) != TrustShadowFailureStage.SNAPSHOT_CONFLICT) {
                break;
            }
        }
        Objects.requireNonNull(last, "last");
        if (last.status() == TrustShadowProcessingResult.Status.FAILED) {
            attempts.recordFailure(
                    last.sourceOutcomeRecordId(), last.failureStage().orElse(TrustShadowFailureStage.UNKNOWN));
        }
        return last;
    }
}

