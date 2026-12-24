package com.parkio.gateway.application.waitlist;

import java.time.Instant;
import java.util.UUID;

/**
 * The record of what administrators did to entries of the waiting list. Rows are only added, and none holds
 * an address or a name.
 */
public interface WaitlistAdminActionRepository {

    void recordWithdrawal(UUID entryId, UUID actorUserId, String correlationId, Instant occurredAt);
}
