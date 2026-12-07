package com.parkio.moderation.application;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.parkio.moderation.application.event.ParkingSpotCreatedEvent;
import com.parkio.moderation.application.port.InboxEventRepository;
import com.parkio.moderation.application.port.ModerationOwnerFence;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.InOrder;

/**
 * #841: moderation-service learns a spot's owner from {@code ParkingSpotCreated}, so the owner's
 * erasure can find the spot, which an AI result or a report opens a case about without an owner id.
 */
class ParkingSpotCreatedHandlerTest {

    private static final Instant NOW = Instant.parse("2026-08-14T00:00:00Z");
    private static final Instant CREATED = Instant.parse("2026-08-13T21:05:00Z");

    private InboxEventRepository inbox;
    private ModerationOwnerFence ownerFence;
    private SpotOwners spotOwners;
    private ParkingSpotCreatedHandler handler;

    @BeforeEach
    void setUp() {
        inbox = mock(InboxEventRepository.class);
        ownerFence = mock(ModerationOwnerFence.class);
        spotOwners = mock(SpotOwners.class);
        when(inbox.tryClaim(any(), any(), any())).thenReturn(true);
        when(spotOwners.closeSpotOfErasedOwner(any(), any())).thenReturn(new SpotOwners.Closed(1, 1, 0));
        handler = new ParkingSpotCreatedHandler(inbox, ownerFence, spotOwners, Clock.fixed(NOW, ZoneOffset.UTC));
    }

    /** The owner fence (shared) orders this against the owner's erasure, which holds it exclusively. */
    @Test
    void recordsTheOwnerOfASpotWhoseOwnerIsNotErased() {
        UUID spot = UUID.randomUUID();
        UUID owner = UUID.randomUUID();
        when(ownerFence.admitWrite(owner)).thenReturn(true);
        ParkingSpotCreatedEvent event = new ParkingSpotCreatedEvent(UUID.randomUUID(), spot, owner, CREATED);

        handler.handle(event);

        InOrder order = inOrder(inbox, ownerFence, spotOwners);
        order.verify(inbox).tryClaim(event.eventId(), "ParkingSpotCreated", NOW);
        order.verify(ownerFence).admitWrite(owner);
        order.verify(spotOwners).recordOwner(spot, owner, CREATED);
        verify(spotOwners, never()).closeSpotOfErasedOwner(any(), any());
    }

    /**
     * Events are not ordered across topics: the owner's erasure may have run before the spot's
     * creation reached moderation-service. parking-service ended the spot in that erasure, so its
     * moderation closes now, with the spot's own creation time and no owner row.
     */
    @Test
    void closesTheSpotOfAnOwnerErasedBeforeTheEventArrived() {
        UUID spot = UUID.randomUUID();
        UUID owner = UUID.randomUUID();
        when(ownerFence.admitWrite(owner)).thenReturn(false);

        handler.handle(new ParkingSpotCreatedEvent(UUID.randomUUID(), spot, owner, CREATED));

        verify(spotOwners).closeSpotOfErasedOwner(spot, CREATED);
        verify(spotOwners, never()).recordOwner(any(), any(), any());
    }

    @Test
    void aRedeliveredEventChangesNothing() {
        when(inbox.tryClaim(any(), any(), any())).thenReturn(false);

        handler.handle(new ParkingSpotCreatedEvent(UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(), CREATED));

        verifyNoInteractions(ownerFence, spotOwners);
    }

    @Test
    void anEventWithoutItsSpotOwnerOrTimeIsIgnored() {
        for (ParkingSpotCreatedEvent incomplete : List.of(
                new ParkingSpotCreatedEvent(UUID.randomUUID(), null, UUID.randomUUID(), CREATED),
                new ParkingSpotCreatedEvent(UUID.randomUUID(), UUID.randomUUID(), null, CREATED),
                new ParkingSpotCreatedEvent(UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(), null))) {
            handler.handle(incomplete);
        }

        verifyNoInteractions(ownerFence, spotOwners);
    }
}
