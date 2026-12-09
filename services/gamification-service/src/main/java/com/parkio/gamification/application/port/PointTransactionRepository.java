package com.parkio.gamification.application.port;

import com.parkio.gamification.domain.PointSourceType;
import com.parkio.gamification.domain.PointTransaction;
import java.util.List;
import java.util.UUID;

/** Persistence port for {@link PointTransaction} (the point ledger). */
public interface PointTransactionRepository {

    PointTransaction save(PointTransaction transaction);

    boolean existsByIdempotencyKey(String idempotencyKey);

    /** Whether the user's ledger already holds a change of this source type for the spot. */
    boolean existsForSpot(UUID userId, UUID spotId, PointSourceType sourceType);

    List<PointTransaction> findRecentByUserId(UUID userId, int limit);
}
