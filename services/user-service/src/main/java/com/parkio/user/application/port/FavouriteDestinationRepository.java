package com.parkio.user.application.port;

import com.parkio.user.domain.place.FavouriteDestination;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

public interface FavouriteDestinationRepository {

    FavouriteDestination save(FavouriteDestination favourite);

    /**
     * Inserts the row now unless a row with the same unique key exists (waiting for a concurrent transaction
     * that holds that key); true when this call inserted it. The caller re-reads the row either way.
     */
    boolean insertIfAbsent(FavouriteDestination favourite);

    Optional<FavouriteDestination> findByIdAndUserProfileId(UUID id, UUID userProfileId);

    Optional<FavouriteDestination> findByUserProfileIdAndDuplicateKey(UUID userProfileId, String duplicateKey);

    List<FavouriteDestination> findAllByUserProfileId(UUID userProfileId);

    long countByUserProfileId(UUID userProfileId);

    void deleteByIdAndUserProfileId(UUID id, UUID userProfileId);
}
