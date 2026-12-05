package com.parkio.moderation.application;

import com.parkio.moderation.application.event.ParkingSpotCreatedEvent;
import com.parkio.moderation.application.port.InboxEventRepository;
import com.parkio.moderation.application.port.ModerationOwnerFence;
import java.time.Clock;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** Red skeleton (#841): consumes nothing yet. */
@Service
public class ParkingSpotCreatedHandler {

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
    }
}
