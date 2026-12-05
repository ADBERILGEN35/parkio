package com.parkio.moderation.application;

import com.parkio.moderation.application.event.ParkingSpotCreatedEvent;
import com.parkio.moderation.application.port.InboxEventRepository;
import com.parkio.moderation.application.port.ModerationOwnerFence;
import java.time.Clock;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Consumes parking-service's {@code ParkingSpotCreated} (#841): moderation-service keeps who owns
 * each spot ({@code spot_owners}), so that the owner's account erasure finds the spot and closes its
 * moderation ({@link SpotOwners}). Without it, a case an AI result or a report opened about the spot,
 * which carries no owner id, would stay open after parking-service ended the spot in its erasure.
 *
 * <p>The owner fence orders this against the owner's erasure: the erasure holds the fence
 * exclusively, this holds it shared. If the owner was erased first (events are not ordered across
 * topics), parking-service already ended the spot, so its moderation closes here, as the erasure
 * would have closed it, and no owner row is written. Idempotent: the inbox drops a redelivery, a
 * second event about the spot keeps the first owner row, and a closed spot stays closed.
 */
@Service
public class ParkingSpotCreatedHandler {

    static final String EVENT_TYPE = "ParkingSpotCreated";

    private static final Logger log = LoggerFactory.getLogger(ParkingSpotCreatedHandler.class);

    private final InboxEventRepository inbox;
    private final ModerationOwnerFence ownerFence;
    private final SpotOwners spotOwners;
    private final Clock clock;

    public ParkingSpotCreatedHandler(InboxEventRepository inbox, ModerationOwnerFence ownerFence,
                                     SpotOwners spotOwners, Clock clock) {
        this.inbox = inbox;
        this.ownerFence = ownerFence;
        this.spotOwners = spotOwners;
        this.clock = clock;
    }

    @Transactional
    public void handle(ParkingSpotCreatedEvent event) {
        if (!inbox.tryClaim(event.eventId(), EVENT_TYPE, clock.instant())) {
            return;
        }
        if (event.parkingSpotId() == null || event.ownerUserId() == null || event.occurredAt() == null) {
            log.warn("ParkingSpotCreated without its spot, owner or time is ignored eventId={}", event.eventId());
            return;
        }
        if (ownerFence.admitWrite(event.ownerUserId())) {
            spotOwners.recordOwner(event.parkingSpotId(), event.ownerUserId(), event.occurredAt());
            return;
        }
        // The owner was erased before this arrived. Stamped with the spot's creation, never the clock.
        SpotOwners.Closed closed = spotOwners.closeSpotOfErasedOwner(event.parkingSpotId(), event.occurredAt());
        // Counts only: no spot or user id (#816 / #837).
        log.info("ParkingSpotCreated of an erased owner closed the spot's moderation spotCases={} photoCases={}",
                closed.spotCases(), closed.photoCases());
    }
}
