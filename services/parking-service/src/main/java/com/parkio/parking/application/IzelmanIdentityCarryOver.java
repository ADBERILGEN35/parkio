package com.parkio.parking.application;

import com.parkio.parking.application.exposure.GeographyDistanceMeters;
import com.parkio.parking.externalsource.NormalizedMunicipalFacility;
import com.parkio.parking.externalsource.izelman.IzelmanExternalId;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.List;
import java.util.Optional;
import java.util.Set;

/**
 * An İZELMAN record has no id of its own: its id hashes its name, coordinates and district, so a later file
 * that corrects a coordinate would list the same car park under a new id, and the import would insert a second
 * facility and deactivate the first (reviewed link decisions, provenance and client references stay on the old
 * one). Before a row gets a new facility, it takes over the id of an active facility of the same dataset that
 * the file no longer lists, has the same name and lies within {@link #MAX_METERS}.
 */
final class IzelmanIdentityCarryOver {

    /** A coordinate correction moves a car park a few metres; two car parks of one name are farther apart. */
    static final int MAX_METERS = 25;

    /** An active facility of the dataset: its id, name and position. */
    record Listed(String externalId, String name, double latitude, double longitude) {
    }

    private final Set<String> active;
    private final List<Listed> unlisted = new ArrayList<>();

    /**
     * @param active   the dataset's active facilities
     * @param incoming the ids the file's rows hash to; an active facility among them keeps its id
     */
    IzelmanIdentityCarryOver(Collection<Listed> active, Set<String> incoming) {
        this.active = active.stream().map(Listed::externalId).collect(java.util.stream.Collectors.toSet());
        for (Listed facility : active) {
            if (!incoming.contains(facility.externalId())) {
                unlisted.add(facility);
            }
        }
    }

    /** The row under the id it carries over, or unchanged when it is listed already or matches none. */
    NormalizedMunicipalFacility carryOver(NormalizedMunicipalFacility row) {
        if (active.contains(row.externalId())) {
            return row;
        }
        String name = IzelmanExternalId.normalizedName(row.displayName());
        Optional<Listed> match = unlisted.stream()
                .filter(facility -> IzelmanExternalId.normalizedName(facility.name()).equals(name))
                .filter(facility -> distance(facility, row) <= MAX_METERS)
                .min(Comparator.comparingInt(facility -> distance(facility, row)));
        if (match.isEmpty()) {
            return row;
        }
        // One facility carries over to one row only.
        unlisted.remove(match.get());
        return new NormalizedMunicipalFacility(match.get().externalId(), row.operatorName(), row.facilityType(),
                row.displayName(), row.addressText(), row.latitude(), row.longitude(), row.capacityTotal(),
                row.accessClassification(), row.sourceMetadata(), row.rawRecordHash());
    }

    private static int distance(Listed facility, NormalizedMunicipalFacility row) {
        return GeographyDistanceMeters.haversineMeters(
                facility.latitude(), facility.longitude(), row.latitude(), row.longitude());
    }
}
