package com.parkio.parking.application.port;

import com.parkio.parking.externalsource.MunicipalAccessClassification;
import com.parkio.parking.externalsource.MunicipalDisplayNamePolicy;
import com.parkio.parking.externalsource.MunicipalFacilityType;
import com.parkio.parking.externalsource.MunicipalHoursAndFees;
import com.parkio.parking.externalsource.MunicipalHoursAndFeesPolicy;
import com.parkio.parking.externalsource.MunicipalListDatePolicy;
import com.parkio.parking.externalsource.MunicipalSourceIdentity;
import com.parkio.parking.externalsource.NormalizedMunicipalFacility;
import com.parkio.parking.externalsource.izelman.IzelmanAccessPolicy;
import com.parkio.parking.externalsource.osm.OsmDisplayLabelPolicy;
import java.time.Instant;
import java.time.LocalDate;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

public interface MunicipalFacilityRepository {
    record Facility(UUID id, String displayName, String operatorName, MunicipalFacilityType facilityType,
                    String addressText, double latitude, double longitude, Integer capacityTotal,
                    boolean paid, boolean nonstop, String sourceLabel, String attribution,
                    long agingAfterSeconds, long staleAfterSeconds,
                    String primarySourceKey, Set<String> linkedSourceKeys,
                    MunicipalAccessClassification accessClassification,
                    String isparkSourceMetadataJson,
                    SourceRecord sourceRecord) {
        /** Callers that do not load the record of the source link. */
        public Facility(
                UUID id, String displayName, String operatorName, MunicipalFacilityType facilityType,
                String addressText, double latitude, double longitude, Integer capacityTotal,
                boolean paid, boolean nonstop, String sourceLabel, String attribution,
                long agingAfterSeconds, long staleAfterSeconds,
                String primarySourceKey, Set<String> linkedSourceKeys,
                MunicipalAccessClassification accessClassification,
                String isparkSourceMetadataJson) {
            this(id, displayName, operatorName, facilityType, addressText, latitude, longitude,
                    capacityTotal, paid, nonstop, sourceLabel, attribution, agingAfterSeconds,
                    staleAfterSeconds, primarySourceKey, linkedSourceKeys, accessClassification,
                    isparkSourceMetadataJson, null);
        }

        /**
         * Callers that do not load İSPARK link metadata. Publication treats a missing
         * {@code isOpen} value as unknown, not open.
         */
        public Facility(
                UUID id, String displayName, String operatorName, MunicipalFacilityType facilityType,
                String addressText, double latitude, double longitude, Integer capacityTotal,
                boolean paid, boolean nonstop, String sourceLabel, String attribution,
                long agingAfterSeconds, long staleAfterSeconds,
                String primarySourceKey, Set<String> linkedSourceKeys,
                MunicipalAccessClassification accessClassification) {
            this(id, displayName, operatorName, facilityType, addressText, latitude, longitude,
                    capacityTotal, paid, nonstop, sourceLabel, attribution, agingAfterSeconds,
                    staleAfterSeconds, primarySourceKey, linkedSourceKeys, accessClassification, null);
        }

        /** What {@code sourceKey} says about the car park, as stored; null when the row does not carry it. */
        public String metadataOf(String sourceKey) {
            if (sourceRecord != null && sourceRecord.sourceKey().equals(sourceKey)) {
                return sourceRecord.metadataJson();
            }
            return MunicipalSourceIdentity.isIspark(sourceKey) ? isparkSourceMetadataJson : null;
        }

        /** The name as people read it; {@code displayName} is the source's own writing. */
        public String shownName() {
            return sourceRecord == null
                    ? MunicipalDisplayNamePolicy.displayName(primarySourceKey, null, displayName, addressText)
                    : MunicipalDisplayNamePolicy.displayName(
                            sourceRecord.sourceKey(), sourceRecord.externalId(), displayName, addressText);
        }

        /**
         * Who may use the car park, as the answers say it. An import before {@link IzelmanAccessPolicy} read the
         * notes stored a car park for subscribers as open to everybody, and an operator starts the next one.
         */
        public MunicipalAccessClassification shownAccess() {
            if (accessClassification == null) {
                return MunicipalAccessClassification.UNKNOWN;
            }
            String source = sourceRecord == null ? primarySourceKey : sourceRecord.sourceKey();
            return accessClassification == MunicipalAccessClassification.PUBLIC
                            && MunicipalSourceIdentity.isIzelmanFacilityInventory(source)
                    ? IzelmanAccessPolicy.of(source, addressText) : accessClassification;
        }

        /**
         * Whether the row says more than that there is a car park: every row of a city does, and a row of
         * OpenStreetMap with a name, a number of places or a known access. {@code publicExploreNearby} sorts by
         * the same rule in SQL.
         */
        public boolean tellsSomething() {
            return sourceRecord == null || !MunicipalSourceIdentity.isOsm(sourceRecord.sourceKey())
                    || capacityTotal != null
                    || accessClassification != MunicipalAccessClassification.UNKNOWN
                    || OsmDisplayLabelPolicy.namesThePlace(displayName);
        }

        /** The day of the city's list, when the row is read from {@code sourceKey} and that is a dated list. */
        public LocalDate listDateOf(String sourceKey) {
            return sourceRecord != null && sourceRecord.sourceKey().equals(sourceKey)
                    ? MunicipalListDatePolicy.listDate(sourceKey, sourceRecord.contentAt()) : null;
        }

        /** Hours and words about paying, when the row is read from {@code sourceKey}. */
        public MunicipalHoursAndFees hoursAndFeesOf(String sourceKey) {
            return sourceRecord != null && sourceRecord.sourceKey().equals(sourceKey)
                    ? MunicipalHoursAndFeesPolicy.stated(sourceKey, sourceRecord.metadataJson(), addressText)
                    : MunicipalHoursAndFees.NONE;
        }
    }

    /**
     * The source link a row is read from: its source and the id the source gave it, the metadata the import stored
     * with it, and the time of the source's content where the source is a dated list.
     */
    record SourceRecord(String sourceKey, String externalId, String metadataJson, Instant contentAt) {}

    /** A car park for a search by name; {@code name} is the one people read. */
    record NamedCarPark(
            UUID id, String sourceKey, String name, String addressText, double latitude, double longitude) {}

    /** {@code showsThisSource} is false when the car park keeps the values of a linked source that goes before. */
    record Upserted(UUID id, boolean inserted, boolean changed, boolean showsThisSource) {}
    Upserted upsert(UUID sourceId, NormalizedMunicipalFacility facility, Instant now);

    /** A car park as the source's link leads to it, with the hash of the record that was stored last. */
    record Linked(UUID facilityId, UUID linkId, String rawRecordHash) {}

    /**
     * The records of a feed whose {@link #upsert} would write nothing but the values their car park shows already, by
     * external id. Every active link of the source stays locked until the transaction ends, as it does after an
     * upsert. Left out, because the order of the writes counts: a record listed twice, and a car park that two
     * records of the source lead to.
     */
    Map<String, Linked> lockUnchanged(UUID sourceId, Collection<NormalizedMunicipalFacility> feed);

    /** The nearest facilities with an active link to one of {@code sourceKeys}; others do not count towards the limit. */
    List<Facility> nearby(double lat, double lng, int radiusMeters, int limit, Set<String> sourceKeys);
    Optional<Facility> findById(UUID id);

    /** The active car parks with an active link to one of {@code sourceKeys}, wherever they lie. */
    List<NamedCarPark> named(Set<String> sourceKeys, int limit);

    /**
     * Anonymous Public Explore nearby rows for an already-validated reviewed source-key set, without the rows
     * {@code withheldIds} names (see {@code MunicipalTwins}): the nearest rows that tell something
     * ({@link Facility#tellsSomething}), and where they are fewer than the limit, the nearest of the others.
     * Global limit ceiling remains enforced in SQL ({@code LEAST(:limit, 6)}).
     */
    List<Facility> publicExploreNearby(
            double lat, double lng, int radiusMeters, int limit, Set<String> allowedSourceKeys,
            Set<UUID> withheldIds);

    /** Count of public-explore facilities in the same bounded scope across allowed sources. */
    long countPublicExploreNearby(
            double lat, double lng, int radiusMeters, Set<String> allowedSourceKeys, Set<UUID> withheldIds);

    Optional<Facility> findPublicExploreById(
            UUID id, double lat, double lng, int radiusMeters, Set<String> allowedSourceKeys);

    long count();
}
