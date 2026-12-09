package com.parkio.parking.application.port;

import com.parkio.parking.application.trust.TrustShadowFailureStage;
import java.util.UUID;

/** Failed runs of the trust shadow job, per outcome. The claim reads them. */
public interface TrustShadowAttemptsPort {

    /**
     * One more failed run on this outcome. After a few in a row the claim leaves the outcome out
     * for a day at a time, so it cannot keep a place in every batch.
     */
    void recordFailure(UUID outcomeRecordId, TrustShadowFailureStage stage);
}
