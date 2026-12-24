package com.parkio.parking.application.port;

import com.parkio.parking.externalsource.NormalizedMunicipalOccupancy;
import java.time.Instant;
import java.util.Collection;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

public interface MunicipalOccupancySnapshotRepository {
    /**
     * {@code available} is false when ingest stored the reading as UNAVAILABLE (for example an İZUM
     * car park reported closed, or one without a free-space count): it has no occupancy to publish.
     */
    record Snapshot(Integer capacityTotal, Integer occupiedSpaces, Integer availableSpaces,
                    Instant fetchedAt, Long sourceAgeSeconds, boolean valid, boolean available) {
        public Snapshot(Integer capacityTotal, Integer occupiedSpaces, Integer availableSpaces,
                        Instant fetchedAt, Long sourceAgeSeconds, boolean valid) {
            this(capacityTotal, occupiedSpaces, availableSpaces, fetchedAt, sourceAgeSeconds, valid, true);
        }

        /** A reading that can be published: stored as available and carrying a free-space count. */
        public boolean publishable() {
            return available && availableSpaces != null;
        }
    }

    /** A record of the source's latest run: its raw hash and the run's fetch time. */
    record PreviousObservation(String rawRecordHash, Instant fetchedAt) {}

    /** A reading with the car park it belongs to and the link it came through. */
    record Reading(UUID facilityId, UUID sourceLinkId, NormalizedMunicipalOccupancy occupancy) {}

    boolean insertIfAbsent(UUID facilityId, UUID sourceId, UUID sourceLinkId,
                           UUID syncRunId, NormalizedMunicipalOccupancy occupancy);

    /** {@link #insertIfAbsent} for the readings of a run in one statement. Returns the links that got theirs. */
    Set<UUID> insertAllIfAbsent(UUID sourceId, UUID syncRunId, Collection<Reading> readings);
    Optional<Snapshot> latestForFacility(UUID facilityId);
    Optional<Snapshot> latestForFacilityAndSourceKey(UUID facilityId, String sourceKey);

    /**
     * Latest snapshot per facility for a bounded facility set (one query).
     * Facilities without a snapshot are absent from the result map.
     */
    Map<UUID, Snapshot> latestForFacilities(java.util.Collection<UUID> facilityIds);

    /**
     * Latest snapshot per facility for a specific source key (one query): the newest one recorded
     * through an active link of that source that the facility holds now.
     * Used when İSPARK occupancy must be withheld and another live-occupancy
     * authority's snapshot is selected instead.
     */
    Map<UUID, Snapshot> latestForFacilitiesAndSourceKey(
            java.util.Collection<UUID> facilityIds, String sourceKey);

    /**
     * {@link #latestForFacilityAndSourceKey} for many facilities in one query: for each, the newest
     * snapshot stored for that facility from that source through a link that is still active. It differs
     * from {@link #latestForFacilitiesAndSourceKey} only after a link was moved to another facility: this
     * read keeps each facility's own readings, that one follows the link and its earlier readings.
     */
    Map<UUID, Snapshot> latestRecordedForFacilitiesAndSourceKey(
            java.util.Collection<UUID> facilityIds, String sourceKey);


    /** Latest occupancy observation for a municipal source (by {@code fetched_at}). */
    Optional<Snapshot> latestForSource(UUID sourceId);

    /** The snapshots of the source's latest sync run, by link external id. */
    Map<String, PreviousObservation> latestRunObservations(UUID sourceId);

    long count();

    /**
     * Count rows older than {@code cutoff} that are not the latest snapshot for their
     * {@code (facility_id, source_id)} group (deterministic: {@code fetched_at DESC, id DESC}).
     */
    long countExpiredExcludingLatest(Instant cutoff);

    /**
     * Delete up to {@code batchSize} expired non-latest snapshots. Latest row per
     * facility/source is never deleted. Returns number of rows deleted in this batch.
     *
     * @throws RetentionStatementTimedOutException when a statement of the batch ran past the retention's
     *     statement timeout; the batch's deletes are rolled back
     */
    default int deleteExpiredExcludingLatest(Instant cutoff, int batchSize) {
        return deleteExpiredExcludingLatest(cutoff, batchSize, null).deleted();
    }

    /**
     * Like {@link #deleteExpiredExcludingLatest(Instant, int)}, but starting at {@code from} (null: from the
     * start), so that a run's batches do not read again the kept rows an earlier batch already passed.
     */
    RetentionBatch deleteExpiredExcludingLatest(Instant cutoff, int batchSize, RetentionPosition from);

    /** Where a batch stopped: the source it was deleting from and the time of the last row it took. */
    record RetentionPosition(UUID sourceId, Instant fetchedAt) {}

    /** Rows a batch deleted and where the next batch starts; {@code next} is null when nothing is left. */
    record RetentionBatch(int deleted, RetentionPosition next) {}

    /** A retention statement was cancelled by its statement timeout. */
    final class RetentionStatementTimedOutException extends RuntimeException {
        public RetentionStatementTimedOutException(String message, Throwable cause) {
            super(message, cause);
        }
    }
}
