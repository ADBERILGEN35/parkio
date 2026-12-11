package com.parkio.parking.application.port;

import com.parkio.parking.application.fraud.FraudShadowFailureStage;
import java.util.UUID;

/** Failed runs of the fraud shadow job, per outcome. The claim reads them (PKDB-12). */
public interface FraudShadowAttemptsPort {

    /**
     * One more failed run on this outcome, in its own transaction. After a few in a row the claim
     * leaves the outcome out for a day at a time, so it cannot keep a place in every batch.
     */
    void recordFailure(UUID outcomeRecordId, FraudShadowFailureStage stage);

    /** The outcome went through: in the caller's transaction, the one that wrote its ledger row. */
    void clear(UUID outcomeRecordId);
}
