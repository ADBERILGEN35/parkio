package com.parkio.user.application.port;

import com.parkio.user.domain.place.FavouriteParking;
import com.parkio.user.domain.place.FavouriteParkingTargetKind;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

public interface FavouriteParkingRepository {

    FavouriteParking save(FavouriteParking favourite);

    /**
     * Inserts the row now unless a row with the same unique key exists (waiting for a concurrent transaction
     * that holds that key); true when this call inserted it. The caller re-reads the row either way.
     */
    boolean insertIfAbsent(FavouriteParking favourite);

    Optional<FavouriteParking> findByUserProfileIdAndTarget(
            UUID userProfileId, FavouriteParkingTargetKind targetKind, UUID targetId);

    List<FavouriteParking> findAllByUserProfileId(UUID userProfileId);

    long countByUserProfileId(UUID userProfileId);

    void deleteByUserProfileIdAndTarget(
            UUID userProfileId, FavouriteParkingTargetKind targetKind, UUID targetId);

    List<FavouriteParking> findByUserProfileIdAndTargets(
            UUID userProfileId, FavouriteParkingTargetKind targetKind, Collection<UUID> targetIds);
}
