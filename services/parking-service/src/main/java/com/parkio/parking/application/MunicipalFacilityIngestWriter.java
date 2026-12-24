package com.parkio.parking.application;

import com.parkio.parking.application.port.MunicipalFacilityRepository;
import com.parkio.parking.application.port.MunicipalOccupancySnapshotRepository;
import com.parkio.parking.application.port.MunicipalSourceLinkRepository;
import com.parkio.parking.externalsource.NormalizedMunicipalFacility;
import com.parkio.parking.externalsource.NormalizedMunicipalOccupancy;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Per-facility municipal persist units (DATA-WP-10): facility + link (+ occupancy) + provenance
 * commit together so a mid-facility failure cannot leave orphan provenance. The records of a feed whose
 * car park shows their values already are one unit: every run brings them, and one by one they cost a
 * dozen statements each.
 */
@Service
public class MunicipalFacilityIngestWriter {
    private final MunicipalFacilityRepository facilities;
    private final MunicipalSourceLinkRepository links;
    private final MunicipalOccupancySnapshotRepository snapshots;
    private final FieldProvenanceApplicationService provenance;

    public MunicipalFacilityIngestWriter(
            MunicipalFacilityRepository facilities,
            MunicipalSourceLinkRepository links,
            MunicipalOccupancySnapshotRepository snapshots,
            FieldProvenanceApplicationService provenance) {
        this.facilities = facilities;
        this.links = links;
        this.snapshots = snapshots;
        this.provenance = provenance;
    }

    public record FacilityPersistResult(
            UUID facilityId, boolean inserted, boolean changed, boolean occupancyInserted) {}

    /** The previous run's occupancy records of a source, for the unchanged-feed check (CL-F22). */
    public Map<String, MunicipalOccupancySnapshotRepository.PreviousObservation> latestRunObservations(
            UUID sourceId) {
        return snapshots.latestRunObservations(sourceId);
    }

    @Transactional
    public FacilityPersistResult persistLiveAdapterFacility(
            UUID sourceId,
            UUID syncRunId,
            String sourceKey,
            NormalizedMunicipalFacility facility,
            NormalizedMunicipalOccupancy occupancy,
            Instant fetchedAt) {
        var upserted = facilities.upsert(sourceId, facility, fetchedAt);
        UUID linkId = links.upsert(upserted.id(), sourceId, facility, fetchedAt);
        boolean occupancyInserted = false;
        if (occupancy != null
                && snapshots.insertIfAbsent(upserted.id(), sourceId, linkId, syncRunId, occupancy)) {
            occupancyInserted = true;
        }
        provenance.applyLiveAdapterIngest(upserted.id(), sourceKey, facility, fetchedAt);
        return new FacilityPersistResult(
                upserted.id(), upserted.inserted(), upserted.changed(), occupancyInserted);
    }

    /**
     * Writes, in a number of statements that does not grow with the feed, what a run brings for the records whose
     * car park shows their values already: their links are seen again, with the new record hash, and their readings
     * are stored. Returns their results by external id. Every other record of the feed is the caller's to write with
     * {@link #persistLiveAdapterFacility}.
     */
    @Transactional
    public Map<String, FacilityPersistResult> persistUnchangedFacilities(
            UUID sourceId,
            UUID syncRunId,
            String sourceKey,
            List<NormalizedMunicipalFacility> feed,
            Map<String, NormalizedMunicipalOccupancy> occupancy,
            Instant fetchedAt) {
        Map<String, MunicipalFacilityRepository.Linked> unchanged = facilities.lockUnchanged(sourceId, feed);
        if (unchanged.isEmpty()) {
            return Map.of();
        }
        List<MunicipalOccupancySnapshotRepository.Reading> readings = new ArrayList<>();
        Map<UUID, NormalizedMunicipalFacility> records = new HashMap<>();
        for (NormalizedMunicipalFacility facility : feed) {
            MunicipalFacilityRepository.Linked linked = unchanged.get(facility.externalId());
            if (linked == null) {
                continue;
            }
            records.put(linked.facilityId(), facility);
            NormalizedMunicipalOccupancy reading = occupancy.get(facility.externalId());
            if (reading != null) {
                readings.add(new MunicipalOccupancySnapshotRepository.Reading(
                        linked.facilityId(), linked.linkId(), reading));
            }
        }
        links.updateAll(sourceId, records.values(), fetchedAt);
        Set<UUID> stored = snapshots.insertAllIfAbsent(sourceId, syncRunId, readings);
        provenance.applyLiveAdapterIngest(sourceKey, records, fetchedAt);
        Map<String, FacilityPersistResult> results = new HashMap<>();
        for (NormalizedMunicipalFacility facility : records.values()) {
            MunicipalFacilityRepository.Linked linked = unchanged.get(facility.externalId());
            results.put(facility.externalId(), new FacilityPersistResult(linked.facilityId(), false,
                    !facility.rawRecordHash().equals(linked.rawRecordHash()), stored.contains(linked.linkId())));
        }
        return results;
    }

    /** Compatibility alias for live İZUM ingest. */
    @Deprecated
    @Transactional
    public FacilityPersistResult persistIzumFacility(
            UUID sourceId,
            UUID syncRunId,
            NormalizedMunicipalFacility facility,
            NormalizedMunicipalOccupancy occupancy,
            Instant fetchedAt) {
        return persistLiveAdapterFacility(
                sourceId,
                syncRunId,
                com.parkio.parking.externalsource.MunicipalSourceIdentity.IZUM,
                facility,
                occupancy,
                fetchedAt);
    }

    /**
     * Per-facility OSM persist unit: facility, link and provenance commit together. The OSM import calls it
     * inside the feature's own transaction, so the feature's conflation decision and link move join it.
     */
    @Transactional
    public FacilityPersistResult persistOsmFacility(
            UUID sourceId,
            NormalizedMunicipalFacility facility,
            boolean osmNameTagPresent,
            Instant fetchedAt) {
        var upserted = facilities.upsert(sourceId, facility, fetchedAt);
        links.upsert(upserted.id(), sourceId, facility, fetchedAt);
        if (upserted.showsThisSource()) {
            provenance.applyOsmIngest(upserted.id(), facility, osmNameTagPresent, fetchedAt);
        } else {
            provenance.withdrawOsmIngest(upserted.id(), facility, fetchedAt);
        }
        return new FacilityPersistResult(
                upserted.id(), upserted.inserted(), upserted.changed(), false);
    }
}