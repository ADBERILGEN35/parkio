package com.parkio.parking.application.port;

import com.parkio.parking.application.reward.RewardShadowFailureStage;
import java.util.UUID;

/** Failed runs of the reward shadow job, per outcome. The claim reads them (PKDB-12). */
public interface RewardShadowAttemptsPort {

    /**
     * One more failed run on this outcome, in its own transaction. After a few in a row the claim
     * leaves the outcome out for a day at a time, so it cannot keep a place in every batch.
     */
    void recordFailure(UUID outcomeRecordId, RewardShadowFailureStage stage);

    /**
     * The spot has its ledger row: in the caller's transaction, the one that wrote it. A spot is rewarded
     * once, so no claim hands out another outcome of it and nothing else would ever clear their counts.
     */
    void clearSpot(UUID parkingSpotId);
}
