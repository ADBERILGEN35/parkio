package com.parkio.gamification.application.port;

import java.time.Instant;
import java.util.UUID;

/**
 * Per-spot state of the owner penalty for a moderator's rejection: who the moderator's decision
 * named, whether parking-service applied a moderator rejection, and whether the penalty is done.
 */
public interface SpotRejectionPenaltyRepository {

    /**
     * Returns the spot's row, created empty when absent, locked until the caller's transaction
     * ends, so the two events of one rejection cannot both miss each other.
     */
    SpotRejection lockForUpdate(UUID parkingSpotId, Instant now);

    void save(SpotRejection rejection);

    record SpotRejection(UUID parkingSpotId, UUID ownerUserId, Instant moderatorRejectedAt,
                         Instant appliedAt, Instant penalisedAt) {

        public SpotRejection namingOwner(UUID owner, Instant rejectedAt) {
            return ownerUserId != null ? this
                    : new SpotRejection(parkingSpotId, owner, rejectedAt, appliedAt, penalisedAt);
        }

        public SpotRejection applied(Instant at) {
            return appliedAt != null ? this
                    : new SpotRejection(parkingSpotId, ownerUserId, moderatorRejectedAt, at, penalisedAt);
        }

        public SpotRejection penalised(Instant at) {
            return new SpotRejection(parkingSpotId, ownerUserId, moderatorRejectedAt, appliedAt, at);
        }
    }
}
