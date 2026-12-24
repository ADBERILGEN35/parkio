package com.parkio.parking.infrastructure.persistence;

import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.JsonNodeFactory;
import com.parkio.parking.application.port.MunicipalOccupancySnapshotRepository;
import com.parkio.parking.externalsource.NormalizedMunicipalOccupancy;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Duration;
import java.time.Instant;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.function.Supplier;
import java.util.stream.Collectors;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DataAccessException;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

@Repository
public class MunicipalOccupancySnapshotRepositoryAdapter implements MunicipalOccupancySnapshotRepository {
    /** PostgreSQL's SQLSTATE for a statement cancelled by {@code statement_timeout}. */
    private static final String QUERY_CANCELED = "57014";

    private final JdbcClient jdbc;
    private final TransactionTemplate retentionTransaction;
    private final Duration retentionStatementTimeout;

    /** Without a transaction manager or timeout: the retention statements run unguarded (H2 tests). */
    public MunicipalOccupancySnapshotRepositoryAdapter(JdbcClient jdbc) {
        this(jdbc, null, Duration.ZERO);
    }

    /**
     * @param retentionStatementTimeout the PostgreSQL {@code statement_timeout} of each retention statement,
     *     set with {@code SET LOCAL} semantics in a transaction of its own per batch; zero for none
     */
    @Autowired
    public MunicipalOccupancySnapshotRepositoryAdapter(
            JdbcClient jdbc,
            PlatformTransactionManager transactionManager,
            @Value("${parkio.lifecycle.municipal-occupancy-retention.statement-timeout:PT30S}")
                    Duration retentionStatementTimeout) {
        this.jdbc = jdbc;
        if (transactionManager == null) {
            this.retentionTransaction = null;
        } else {
            this.retentionTransaction = new TransactionTemplate(transactionManager);
            this.retentionTransaction.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRED);
        }
        this.retentionStatementTimeout = retentionStatementTimeout == null ? Duration.ZERO : retentionStatementTimeout;
    }

    @Override
    public boolean insertIfAbsent(UUID facilityId, UUID sourceId, UUID sourceLinkId,
            UUID syncRunId, NormalizedMunicipalOccupancy value) {
        Timestamp fetched = Timestamp.from(value.fetchedAt());
        Timestamp observed = value.sourceObservedAt() == null ? null : Timestamp.from(value.sourceObservedAt());
        int inserted = jdbc.sql("""
                INSERT INTO municipal_occupancy_snapshots
                    (id,facility_id,source_id,source_link_id,sync_run_id,source_observed_at,fetched_at,
                     timestamp_provenance,capacity_total,occupied_spaces,available_spaces,
                     occupancy_status,raw_record_hash,created_at)
                VALUES (:id,:facilityId,:sourceId,:linkId,:runId,:observed,:fetched,
                        :provenance,:capacity,:occupied,:available,:status,:hash,:fetched)
                ON CONFLICT ON CONSTRAINT uq_municipal_occupancy_snapshots_dedupe DO NOTHING
                """).param("id", UUID.randomUUID()).param("facilityId", facilityId).param("sourceId", sourceId)
                .param("linkId", sourceLinkId).param("runId", syncRunId)
                .param("observed", observed).param("fetched", fetched)
                .param("provenance", value.timestampProvenance().name()).param("capacity", value.capacityTotal())
                .param("occupied", value.occupiedSpaces()).param("available", value.availableSpaces())
                .param("status", value.occupancyStatus().name()).param("hash", value.rawRecordHash()).update();
        return inserted == 1;
    }

    @Override
    public Set<UUID> insertAllIfAbsent(UUID sourceId, UUID syncRunId, Collection<Reading> readings) {
        if (readings.isEmpty()) {
            return Set.of();
        }
        ArrayNode rows = JsonNodeFactory.instance.arrayNode();
        for (Reading reading : readings) {
            NormalizedMunicipalOccupancy value = reading.occupancy();
            rows.addObject().put("facility", reading.facilityId().toString())
                    .put("link", reading.sourceLinkId().toString())
                    .put("observed", value.sourceObservedAt() == null ? null : value.sourceObservedAt().toString())
                    .put("fetched", value.fetchedAt().toString())
                    .put("provenance", value.timestampProvenance().name()).put("capacity", value.capacityTotal())
                    .put("occupied", value.occupiedSpaces()).put("available", value.availableSpaces())
                    .put("status", value.occupancyStatus().name()).put("hash", value.rawRecordHash());
        }
        return new HashSet<>(jdbc.sql("""
                INSERT INTO municipal_occupancy_snapshots
                    (id,facility_id,source_id,source_link_id,sync_run_id,source_observed_at,fetched_at,
                     timestamp_provenance,capacity_total,occupied_spaces,available_spaces,
                     occupancy_status,raw_record_hash,created_at)
                SELECT gen_random_uuid(),r.facility,:sourceId,r.link,:runId,r.observed,r.fetched,
                       r.provenance,r.capacity,r.occupied,r.available,r.status,r.hash,r.fetched
                FROM jsonb_to_recordset(CAST(:readings AS jsonb)) AS r(
                    facility uuid,link uuid,observed timestamptz,fetched timestamptz,provenance text,
                    capacity integer,occupied integer,available integer,status text,hash text)
                ON CONFLICT ON CONSTRAINT uq_municipal_occupancy_snapshots_dedupe DO NOTHING
                RETURNING source_link_id
                """).param("sourceId", sourceId).param("runId", syncRunId).param("readings", rows.toString())
                .query(UUID.class).list());
    }

    @Override
    public Optional<Snapshot> latestForFacility(UUID facilityId) {
        return jdbc.sql("""
                SELECT capacity_total,occupied_spaces,available_spaces,fetched_at,
                       CASE WHEN source_observed_at IS NULL THEN NULL
                            ELSE GREATEST(0,EXTRACT(EPOCH FROM (fetched_at-source_observed_at)))::bigint END source_age_seconds,
                       occupancy_status <> 'INVALID' AS valid,
                       occupancy_status <> 'UNAVAILABLE' AS available
                FROM municipal_occupancy_snapshots
                WHERE facility_id=:facilityId
                ORDER BY fetched_at DESC LIMIT 1
                """).param("facilityId", facilityId).query(this::mapSnapshot).optional();
    }

    @Override
    public Optional<Snapshot> latestForFacilityAndSourceKey(UUID facilityId, String sourceKey) {
        return jdbc.sql("""
                SELECT o.capacity_total,o.occupied_spaces,o.available_spaces,o.fetched_at,
                       CASE WHEN o.source_observed_at IS NULL THEN NULL
                            ELSE GREATEST(0,EXTRACT(EPOCH FROM (o.fetched_at-o.source_observed_at)))::bigint END source_age_seconds,
                       o.occupancy_status <> 'INVALID' AS valid,
                       o.occupancy_status <> 'UNAVAILABLE' AS available
                FROM municipal_occupancy_snapshots o
                JOIN municipal_facility_source_links l ON l.id=o.source_link_id AND l.active=true
                JOIN municipal_data_sources s ON s.id=o.source_id
                WHERE o.facility_id=:facilityId AND s.source_key=:sourceKey AND s.active=true
                ORDER BY o.fetched_at DESC LIMIT 1
                """).param("facilityId", facilityId).param("sourceKey", sourceKey)
                .query(this::mapSnapshot).optional();
    }


    /**
     * One index probe per listed facility: the newest entry of (facility_id, fetched_at DESC). A
     * DISTINCT ON over the facilities' rows would read their whole stored history on every request.
     */
    static final String LATEST_FOR_FACILITIES_SQL = """
            SELECT f.facility_id, s.capacity_total, s.occupied_spaces, s.available_spaces, s.fetched_at,
                   s.source_age_seconds, s.valid, s.available
            FROM unnest(ARRAY[ :facilityIds ]::uuid[]) AS f(facility_id)
            CROSS JOIN LATERAL (
                SELECT capacity_total, occupied_spaces, available_spaces, fetched_at,
                       CASE WHEN source_observed_at IS NULL THEN NULL
                            ELSE GREATEST(0,EXTRACT(EPOCH FROM (fetched_at-source_observed_at)))::bigint END source_age_seconds,
                       occupancy_status <> 'INVALID' AS valid,
                       occupancy_status <> 'UNAVAILABLE' AS available
                FROM municipal_occupancy_snapshots
                WHERE facility_id = f.facility_id
                ORDER BY fetched_at DESC
                LIMIT 1
            ) s
            """;

    /**
     * Starts from the facility's active links of the source and probes the newest snapshot of each
     * link, through the (source_link_id, fetched_at, ...) index. Filtering the facility's snapshots by
     * source instead would read the whole history of a facility that has none from that source.
     */
    static final String LATEST_FOR_FACILITIES_AND_SOURCE_KEY_SQL = """
            SELECT f.facility_id, s.capacity_total, s.occupied_spaces, s.available_spaces, s.fetched_at,
                   s.source_age_seconds, s.valid, s.available
            FROM unnest(ARRAY[ :facilityIds ]::uuid[]) AS f(facility_id)
            CROSS JOIN LATERAL (
                SELECT o.capacity_total, o.occupied_spaces, o.available_spaces, o.fetched_at,
                       o.source_age_seconds, o.valid, o.available
                FROM municipal_facility_source_links l
                CROSS JOIN LATERAL (
                    SELECT capacity_total, occupied_spaces, available_spaces, fetched_at,
                           CASE WHEN source_observed_at IS NULL THEN NULL
                                ELSE GREATEST(0,EXTRACT(EPOCH FROM (fetched_at-source_observed_at)))::bigint END source_age_seconds,
                           occupancy_status <> 'INVALID' AS valid,
                           occupancy_status <> 'UNAVAILABLE' AS available
                    FROM municipal_occupancy_snapshots
                    WHERE source_link_id = l.id
                    ORDER BY fetched_at DESC
                    LIMIT 1
                ) o
                WHERE l.facility_id = f.facility_id
                  AND l.active = true
                  AND l.source_id = (SELECT id FROM municipal_data_sources
                                     WHERE source_key = :sourceKey AND active = true)
                ORDER BY o.fetched_at DESC
                LIMIT 1
            ) s
            """;

    /**
     * The single read of {@link #latestForFacilityAndSourceKey} once per listed facility: a probe on the
     * {@code (source_id, facility_id, fetched_at DESC)} index, newest first, that stops at the first
     * snapshot whose link is still active.
     */
    static final String LATEST_RECORDED_FOR_FACILITIES_AND_SOURCE_KEY_SQL = """
            SELECT f.facility_id, s.capacity_total, s.occupied_spaces, s.available_spaces, s.fetched_at,
                   s.source_age_seconds, s.valid, s.available
            FROM unnest(ARRAY[ :facilityIds ]::uuid[]) AS f(facility_id)
            CROSS JOIN LATERAL (
                SELECT o.capacity_total, o.occupied_spaces, o.available_spaces, o.fetched_at,
                       CASE WHEN o.source_observed_at IS NULL THEN NULL
                            ELSE GREATEST(0,EXTRACT(EPOCH FROM (o.fetched_at-o.source_observed_at)))::bigint END source_age_seconds,
                       o.occupancy_status <> 'INVALID' AS valid,
                       o.occupancy_status <> 'UNAVAILABLE' AS available
                FROM municipal_occupancy_snapshots o
                JOIN municipal_facility_source_links l ON l.id = o.source_link_id AND l.active = true
                WHERE o.facility_id = f.facility_id
                  AND o.source_id = (SELECT id FROM municipal_data_sources
                                     WHERE source_key = :sourceKey AND active = true)
                ORDER BY o.fetched_at DESC
                LIMIT 1
            ) s
            """;

    @Override
    public Map<UUID, Snapshot> latestForFacilities(Collection<UUID> facilityIds) {
        if (facilityIds == null || facilityIds.isEmpty()) {
            return Map.of();
        }
        return jdbc.sql(LATEST_FOR_FACILITIES_SQL).param("facilityIds", facilityIds)
                .query((rs, row) -> Map.entry(
                        (UUID) rs.getObject("facility_id"),
                        mapSnapshot(rs, row)))
                .list().stream()
                .collect(Collectors.toMap(Map.Entry::getKey, Map.Entry::getValue, (a, b) -> a, HashMap::new));
    }

    @Override
    public Map<UUID, Snapshot> latestForFacilitiesAndSourceKey(Collection<UUID> facilityIds, String sourceKey) {
        if (facilityIds == null || facilityIds.isEmpty() || sourceKey == null || sourceKey.isBlank()) {
            return Map.of();
        }
        return jdbc.sql(LATEST_FOR_FACILITIES_AND_SOURCE_KEY_SQL)
                .param("facilityIds", facilityIds).param("sourceKey", sourceKey)
                .query((rs, row) -> Map.entry(
                        (UUID) rs.getObject("facility_id"),
                        mapSnapshot(rs, row)))
                .list().stream()
                .collect(Collectors.toMap(Map.Entry::getKey, Map.Entry::getValue, (a, b) -> a, HashMap::new));
    }

    @Override
    public Map<UUID, Snapshot> latestRecordedForFacilitiesAndSourceKey(Collection<UUID> facilityIds, String sourceKey) {
        if (facilityIds == null || facilityIds.isEmpty() || sourceKey == null || sourceKey.isBlank()) {
            return Map.of();
        }
        return jdbc.sql(LATEST_RECORDED_FOR_FACILITIES_AND_SOURCE_KEY_SQL)
                .param("facilityIds", facilityIds).param("sourceKey", sourceKey)
                .query((rs, row) -> Map.entry(
                        (UUID) rs.getObject("facility_id"),
                        mapSnapshot(rs, row)))
                .list().stream()
                .collect(Collectors.toMap(Map.Entry::getKey, Map.Entry::getValue, (a, b) -> a, HashMap::new));
    }

    @Override
    public Optional<Snapshot> latestForSource(UUID sourceId) {
        return jdbc.sql("""
                SELECT capacity_total,occupied_spaces,available_spaces,fetched_at,
                       CASE WHEN source_observed_at IS NULL THEN NULL
                            ELSE GREATEST(0,EXTRACT(EPOCH FROM (fetched_at-source_observed_at)))::bigint END source_age_seconds,
                       occupancy_status <> 'INVALID' AS valid,
                       occupancy_status <> 'UNAVAILABLE' AS available
                FROM municipal_occupancy_snapshots
                WHERE source_id=:sourceId
                ORDER BY fetched_at DESC LIMIT 1
                """).param("sourceId", sourceId).query(this::mapSnapshot).optional();
    }

    private Snapshot mapSnapshot(java.sql.ResultSet rs, int row) throws java.sql.SQLException {
        Timestamp fetched = rs.getTimestamp("fetched_at");
        return new Snapshot(
                (Integer) rs.getObject("capacity_total"),
                (Integer) rs.getObject("occupied_spaces"),
                (Integer) rs.getObject("available_spaces"),
                fetched == null ? null : fetched.toInstant(),
                (Long) rs.getObject("source_age_seconds"),
                rs.getBoolean("valid"),
                rs.getBoolean("available"));
    }

    @Override
    public Map<String, PreviousObservation> latestRunObservations(UUID sourceId) {
        // All snapshots of one run share its fetched_at, so the latest fetched_at is the latest run.
        return jdbc.sql("""
                SELECT l.external_id, o.raw_record_hash, o.fetched_at
                FROM municipal_occupancy_snapshots o
                JOIN municipal_facility_source_links l ON l.id = o.source_link_id
                WHERE o.source_id = :sourceId
                  AND o.fetched_at = (SELECT max(fetched_at) FROM municipal_occupancy_snapshots
                                      WHERE source_id = :sourceId)
                """).param("sourceId", sourceId)
                .query((rs, row) -> Map.entry(rs.getString("external_id"), new PreviousObservation(
                        rs.getString("raw_record_hash"), rs.getTimestamp("fetched_at").toInstant())))
                .list().stream()
                .collect(Collectors.toMap(Map.Entry::getKey, Map.Entry::getValue, (first, second) -> first));
    }

    @Override
    public long count() {
        return jdbc.sql("SELECT count(*) FROM municipal_occupancy_snapshots").query(Long.class).single();
    }

    /**
     * A snapshot {@code o} older than the cutoff that is not the newest snapshot of its facility and source
     * (newest by {@code fetched_at}, then by {@code id}): the newest one is kept, however old.
     *
     * <p>Both probes are exact lookups in {@code idx_municipal_occupancy_snapshots_source_facility_fetched}
     * {@code (source_id, facility_id, fetched_at DESC)} (V47): the newest time of the facility and source is
     * its first entry, and only a row at that time looks for a newer id at the same time. Without that
     * index a probe filters one of the two columns, and for a source whose feed stopped long ago it reads
     * every newer snapshot of the facility or of the source for each row.
     */
    private static final String REPLACED_BEFORE_CUTOFF = """
            o.fetched_at < :cutoff
            AND (o.fetched_at < (SELECT n.fetched_at FROM municipal_occupancy_snapshots n
                                 WHERE n.source_id = o.source_id
                                   AND n.facility_id = o.facility_id
                                 ORDER BY n.fetched_at DESC
                                 LIMIT 1)
                 OR EXISTS (SELECT 1 FROM municipal_occupancy_snapshots t
                            WHERE t.source_id = o.source_id AND t.facility_id = o.facility_id
                              AND t.fetched_at = o.fetched_at
                              AND t.id > o.id))
            """;

    /**
     * Up to {@code :batchSize} replaced snapshots of one source from {@code :from} on, oldest first, read in
     * time order from {@code idx_municipal_occupancy_snapshots_source_fetched}: a batch reads the rows it
     * deletes and the kept rows between them, once.
     */
    static final String REPLACED_OF_SOURCE_SQL = """
            SELECT o.id, o.fetched_at FROM municipal_occupancy_snapshots o
            WHERE o.source_id = :sourceId AND o.fetched_at >= :from AND %s
            ORDER BY o.fetched_at ASC
            LIMIT :batchSize
            """.formatted(REPLACED_BEFORE_CUTOFF);

    /** Earlier than any stored snapshot: the {@code :from} of a source's first batch. */
    static final Instant FROM_THE_START = Instant.parse("1900-01-01T00:00:00Z");

    @Override
    public long countExpiredExcludingLatest(Instant cutoff) {
        return guarded("count", () -> {
            Long count = jdbc.sql("SELECT count(*) FROM municipal_occupancy_snapshots o WHERE " + REPLACED_BEFORE_CUTOFF)
                    .param("cutoff", Timestamp.from(cutoff)).query(Long.class).optional().orElse(0L);
            return count == null ? 0L : count;
        });
    }

    /**
     * Deletes up to {@code batchSize} replaced snapshots in one transaction, one source after the other,
     * starting at {@code from}: the source it names from its time on, then the sources after it.
     */
    @Override
    public RetentionBatch deleteExpiredExcludingLatest(Instant cutoff, int batchSize, RetentionPosition from) {
        return guarded("delete batch", () -> {
            List<UUID> sources = from == null
                    ? jdbc.sql("SELECT id FROM municipal_data_sources ORDER BY id").query(UUID.class).list()
                    : jdbc.sql("SELECT id FROM municipal_data_sources WHERE id >= :from ORDER BY id")
                            .param("from", from.sourceId()).query(UUID.class).list();
            int deleted = 0;
            for (UUID sourceId : sources) {
                Instant start = from != null && sourceId.equals(from.sourceId()) ? from.fetchedAt() : FROM_THE_START;
                int wanted = batchSize - deleted;
                List<Candidate> candidates = jdbc.sql(REPLACED_OF_SOURCE_SQL)
                        .param("sourceId", sourceId)
                        .param("from", Timestamp.from(start))
                        .param("cutoff", Timestamp.from(cutoff))
                        .param("batchSize", wanted)
                        .query((rs, row) -> new Candidate(
                                rs.getObject("id", UUID.class), rs.getTimestamp("fetched_at").toInstant()))
                        .list();
                if (!candidates.isEmpty()) {
                    deleted += jdbc.sql("DELETE FROM municipal_occupancy_snapshots WHERE id IN (:ids)")
                            .param("ids", candidates.stream().map(Candidate::id).toList())
                            .update();
                }
                if (candidates.size() == wanted) {
                    // Rows at the last time may remain (cut by the limit): the next batch starts at that time.
                    return new RetentionBatch(deleted,
                            new RetentionPosition(sourceId, candidates.get(candidates.size() - 1).fetchedAt()));
                }
            }
            return new RetentionBatch(deleted, null);
        });
    }

    private record Candidate(UUID id, Instant fetchedAt) {}

    /**
     * Runs a retention step in a transaction whose statements PostgreSQL cancels after
     * {@link #retentionStatementTimeout}, whatever plan they get; a cancelled step rolls back and throws
     * {@link RetentionStatementTimedOutException}.
     */
    private <T> T guarded(String step, Supplier<T> work) {
        if (retentionTransaction == null) {
            return work.get();
        }
        try {
            return retentionTransaction.execute(status -> {
                if (!retentionStatementTimeout.isZero()) {
                    jdbc.sql("SELECT set_config('statement_timeout', :timeout, true)")
                            .param("timeout", retentionStatementTimeout.toMillis() + "ms")
                            .query(String.class).single();
                }
                return work.get();
            });
        } catch (DataAccessException ex) {
            if (cancelledByTimeout(ex)) {
                throw new RetentionStatementTimedOutException(
                        "municipal occupancy retention " + step + " exceeded the statement timeout of "
                                + retentionStatementTimeout, ex);
            }
            throw ex;
        }
    }

    private static boolean cancelledByTimeout(Throwable ex) {
        for (Throwable cause = ex; cause != null; cause = cause.getCause()) {
            if (cause instanceof SQLException sql && QUERY_CANCELED.equals(sql.getSQLState())) {
                return true;
            }
        }
        return false;
    }
}
