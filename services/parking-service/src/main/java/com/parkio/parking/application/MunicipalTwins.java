package com.parkio.parking.application;

import com.parkio.parking.application.port.MunicipalTwinRepository;
import com.parkio.parking.application.port.MunicipalTwinRepository.Twin;
import com.parkio.parking.externalsource.MunicipalSourceIdentity;
import com.parkio.parking.externalsource.discovery.DiscoveryDuplicatePresentationPolicy;
import com.parkio.parking.externalsource.discovery.DiscoveryDuplicatePresentationPolicy.Candidate;
import com.parkio.parking.infrastructure.config.MunicipalSourceProperties;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;

/**
 * One car park, one row: what a list around a point leaves out because another row in the same circle describes the
 * same car park. Every row keeps its own address, and that of a row of İZELMAN's lists shows İZUM's car park. The
 * switch {@code duplicate-presentation-enabled} brings all of them back.
 */
public class MunicipalTwins {
    public record Withheld(Set<UUID> facilities, Set<UUID> streets) {
        private static final Withheld NOTHING = new Withheld(Set.of(), Set.of());
    }

    private static final int HALF_AROUND_THE_EARTH_METERS = 20_100_000;

    private final MunicipalTwinRepository twins;
    private final MunicipalSourceProperties.Discovery discovery;

    public MunicipalTwins(MunicipalTwinRepository twins, MunicipalSourceProperties.Discovery discovery) {
        this.twins = twins;
        this.discovery = discovery;
    }

    /** The rows of İZELMAN's lists whose car park İZUM serves too, where İZUM is shown. */
    public Withheld reviewed(double lat, double lng, int radiusMeters, Set<String> publishedSourceKeys) {
        List<Twin> found = reviewedTwins(lat, lng, radiusMeters, publishedSourceKeys);
        return new Withheld(
                found.stream().filter(twin -> !twin.street()).map(Twin::id).collect(Collectors.toSet()),
                found.stream().filter(Twin::street).map(Twin::id).collect(Collectors.toSet()));
    }

    /** The car parks among the {@link #reviewed} rows, wherever they lie. */
    public Set<UUID> reviewedCarParks(Set<String> publishedSourceKeys) {
        return reviewed(0, 0, HALF_AROUND_THE_EARTH_METERS, publishedSourceKeys).facilities();
    }

    /**
     * İZUM's car park that the lists show instead of this row of İZELMAN's lists. Empty when İZUM serves none, or
     * more than one, because then nobody can say which of them was meant.
     */
    public Optional<UUID> servedInsteadOf(UUID listed, Set<String> publishedSourceKeys) {
        List<UUID> served = reviewedTwins(0, 0, HALF_AROUND_THE_EARTH_METERS, publishedSourceKeys).stream()
                .filter(twin -> twin.id().equals(listed)).map(Twin::servedId).distinct().toList();
        return served.size() == 1 ? Optional.of(served.getFirst()) : Optional.empty();
    }

    private List<Twin> reviewedTwins(double lat, double lng, int radiusMeters, Set<String> publishedSourceKeys) {
        return discovery.isDuplicatePresentationEnabled() && publishedSourceKeys.contains(MunicipalSourceIdentity.IZUM)
                ? twins.reviewedTwins(lat, lng, radiusMeters) : List.of();
    }

    /** With them the rows of OpenStreetMap that describe a car park of the city once more. */
    public Withheld all(double lat, double lng, int radiusMeters, Set<String> publishedSourceKeys) {
        Withheld reviewed = reviewed(lat, lng, radiusMeters, publishedSourceKeys);
        if (!discovery.isDuplicatePresentationEnabled()
                || !publishedSourceKeys.contains(MunicipalSourceIdentity.OSM)) {
            return reviewed;
        }
        List<Candidate> rows = twins.cityCarParksWithNeighbours(
                lat, lng, radiusMeters, discovery.getDuplicateRadiusMeters(), publishedSourceKeys);
        if (rows.isEmpty()) {
            return reviewed;
        }
        Set<UUID> facilities = rows.stream().map(Candidate::id).collect(Collectors.toSet());
        rule().<UUID>apply(rows, rows.size()).kept().forEach(facilities::remove);
        facilities.addAll(reviewed.facilities());
        return new Withheld(facilities, reviewed.streets());
    }

    DiscoveryDuplicatePresentationPolicy rule() {
        Set<String> pairs = new HashSet<>();
        if (discovery.getSupportedPairs() != null) {
            for (String pair : discovery.getSupportedPairs()) {
                if (pair != null && !pair.isBlank()) {
                    pairs.add(pair.trim().toUpperCase(Locale.ROOT));
                }
            }
        }
        return new DiscoveryDuplicatePresentationPolicy(discovery.getDuplicateRadiusMeters(), pairs);
    }
}
