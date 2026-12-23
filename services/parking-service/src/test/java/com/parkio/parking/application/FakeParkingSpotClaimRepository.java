package com.parkio.parking.application;

import com.parkio.parking.application.port.ParkingSpotClaimRepository;
import java.time.Instant;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/** In-memory {@link ParkingSpotClaimRepository}. */
final class FakeParkingSpotClaimRepository implements ParkingSpotClaimRepository {

    final Map<UUID, Claim> byRecordId = new LinkedHashMap<>();

    record Claim(UUID userId, UUID spotId, Instant claimedAt, Instant givenBackAt) {
    }

    @Override
    public void save(UUID recordId, UUID userId, UUID spotId, Instant claimedAt) {
        byRecordId.put(recordId, new Claim(userId, spotId, claimedAt, null));
    }

    @Override
    public List<Instant> findClaimTimesNewestFirst(UUID userId, Instant after, int limit) {
        return byRecordId.values().stream()
                .filter(claim -> claim.userId().equals(userId) && claim.claimedAt().isAfter(after))
                .map(Claim::claimedAt)
                .sorted(Comparator.reverseOrder())
                .limit(limit)
                .toList();
    }

    @Override
    public void markGivenBack(UUID recordId, Instant givenBackAt) {
        byRecordId.computeIfPresent(recordId,
                (id, claim) -> new Claim(claim.userId(), claim.spotId(), claim.claimedAt(), givenBackAt));
    }

    @Override
    public boolean existsGivenBack(UUID spotId, UUID userId) {
        return byRecordId.values().stream().anyMatch(claim -> claim.givenBackAt() != null
                && claim.spotId().equals(spotId) && claim.userId().equals(userId));
    }
}
