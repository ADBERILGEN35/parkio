package com.parkio.moderation.infrastructure.persistence;

import com.parkio.moderation.application.port.MediaSpotLinkRepository;
import com.parkio.moderation.infrastructure.persistence.entity.MediaSpotLinkEntity;
import com.parkio.moderation.infrastructure.persistence.jpa.MediaSpotLinkJpaRepository;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.stereotype.Component;

/** Adapts the {@link MediaSpotLinkRepository} port to Spring Data JPA. */
@Component
public class MediaSpotLinkRepositoryAdapter implements MediaSpotLinkRepository {

    private final MediaSpotLinkJpaRepository jpa;

    public MediaSpotLinkRepositoryAdapter(MediaSpotLinkJpaRepository jpa) {
        this.jpa = jpa;
    }

    @Override
    public void link(UUID mediaId, UUID parkingSpotId, Instant linkedAt) {
        jpa.upsertLink(mediaId, parkingSpotId, linkedAt);
    }

    @Override
    public Optional<UUID> findSpotOf(UUID mediaId) {
        return jpa.findById(mediaId).map(MediaSpotLinkEntity::getParkingSpotId);
    }

    @Override
    public List<UUID> findMediaOf(UUID parkingSpotId) {
        return jpa.findMediaIdsBySpotId(parkingSpotId);
    }
}
