package com.parkio.parking.infrastructure.persistence;

import com.parkio.parking.application.port.MunicipalFacilityRepository;
import com.parkio.parking.externalsource.MunicipalAccessClassification;
import com.parkio.parking.externalsource.MunicipalDisplayNamePolicy;
import com.parkio.parking.externalsource.MunicipalFacilityType;
import com.parkio.parking.externalsource.MunicipalSourceIdentity;
import com.parkio.parking.externalsource.NormalizedMunicipalFacility;
import com.parkio.parking.externalsource.osm.OsmAccessMapper;
import com.parkio.parking.externalsource.osm.OsmDisplayLabelPolicy;
import com.parkio.parking.externalsource.registry.CanonicalFieldPrecedencePolicy;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;

@Repository
public class MunicipalFacilityRepositoryAdapter implements MunicipalFacilityRepository {
    private final JdbcClient jdbc;

    public MunicipalFacilityRepositoryAdapter(JdbcClient jdbc) { this.jdbc = jdbc; }

    @Override
    public Upserted upsert(UUID sourceId, NormalizedMunicipalFacility value, Instant now) {
        record Existing(UUID id, String hash) {}
        // The link row stays locked until the ingest commits: a reviewed link accept that moves it waits, or this
        // lock waits for the accept. Without the lock a sync could write the superseded facility back to active
        // after the accept committed. The row is locked on its own and its facility read in a second statement:
        // a locking read that joins the facility re-checks the join against the facility it read before the wait,
        // finds no row once the accept has moved the link, and the sync would insert a facility of its own.
        boolean linked = jdbc.sql("""
                SELECT id FROM municipal_facility_source_links
                WHERE source_id=:sourceId AND external_id=:externalId
                FOR UPDATE
                """).param("sourceId", sourceId).param("externalId", value.externalId())
                .query(UUID.class).optional().isPresent();
        Optional<Existing> existing = !linked ? Optional.empty() : jdbc.sql("""
                SELECT f.id, l.raw_record_hash
                FROM municipal_facility_source_links l
                JOIN municipal_parking_facilities f ON f.id=l.facility_id
                WHERE l.source_id=:sourceId AND l.external_id=:externalId
                """).param("sourceId", sourceId).param("externalId", value.externalId())
                .query((rs, row) -> new Existing(rs.getObject(1, UUID.class), rs.getString(2))).optional();
        if (existing.isPresent()) {
            UUID id = existing.get().id();
            boolean changed = !value.rawRecordHash().equals(existing.get().hash());
            List<OtherLink> others = otherActiveLinks(id, sourceId, value.externalId());
            MunicipalAccessClassification access = access(value, others);
            if (others.stream().anyMatch(other -> CanonicalFieldPrecedencePolicy.rank(other.sourceKey())
                    > CanonicalFieldPrecedencePolicy.rank(other.importingSourceKey()))) {
                // The car park keeps the values of the source that goes before. Only a stricter access is taken over
                // here; the next write of that source reads it from this link again, or drops it when it is gone.
                jdbc.sql("""
                        UPDATE municipal_parking_facilities
                        SET access_classification=CASE
                              WHEN :stricter AND access_classification NOT IN ('PRIVATE','RESIDENTS','RESTRICTED')
                              THEN :access ELSE access_classification END,
                            active=true, updated_at=:now, version=version+1
                        WHERE id=:id
                        """).param("stricter", CanonicalFieldPrecedencePolicy.isRestrictive(access))
                        .param("access", access.name()).param("now", Timestamp.from(now)).param("id", id).update();
                return new Upserted(id, false, changed, false);
            }
            jdbc.sql("""
                    UPDATE municipal_parking_facilities
                    SET operator_name=:operator, facility_type=:type, display_name=:name,
                        address_text=:address, latitude=:lat, longitude=:lng,
                        capacity_total=:capacity, access_classification=:access,
                        active=true, updated_at=:now, version=version+1
                    WHERE id=:id
                    """).param("operator", value.operatorName()).param("type", value.facilityType().name())
                    .param("name", value.displayName()).param("address", value.addressText())
                    .param("lat", value.latitude()).param("lng", value.longitude())
                    .param("capacity", value.capacityTotal()).param("access", access.name())
                    .param("now", Timestamp.from(now)).param("id", id).update();
            return new Upserted(id, false, changed, true);
        }
        UUID id = UUID.randomUUID();
        jdbc.sql("""
                INSERT INTO municipal_parking_facilities
                (id, operator_name, facility_type, display_name, address_text, latitude, longitude,
                 capacity_total, opening_hours_json, is_paid, nonstop, active, access_classification, created_at, updated_at, version)
                VALUES (:id,:operator,:type,:name,:address,:lat,:lng,:capacity,NULL,false,false,true,:access,:now,:now,0)
                """).param("id", id).param("operator", value.operatorName()).param("type", value.facilityType().name())
                .param("name", value.displayName()).param("address", value.addressText())
                .param("lat", value.latitude()).param("lng", value.longitude())
                .param("capacity", value.capacityTotal()).param("access", value.accessClassification().name())
                .param("now", Timestamp.from(now)).update();
        return new Upserted(id, true, true, true);
    }

    /** The values of a car park that an upsert writes. */
    private record Shown(String operatorName, String facilityType, String displayName, String addressText,
                         double latitude, double longitude, Integer capacityTotal, String access) {}

    private record LinkedCarPark(String externalId, Linked linked, Shown shown) {}

    @Override
    public Map<String, Linked> lockUnchanged(UUID sourceId, Collection<NormalizedMunicipalFacility> feed) {
        // The links on their own first, and in id order, as a reviewed link accept takes them; what they lead to is
        // read in statements that start after the wait. See upsert.
        String locked = jdbc.sql("""
                SELECT id FROM municipal_facility_source_links
                WHERE source_id=:sourceId AND active=true
                ORDER BY id
                FOR UPDATE
                """).param("sourceId", sourceId).query(String.class).list()
                .stream().collect(Collectors.joining(",", "{", "}"));
        List<LinkedCarPark> carParks = jdbc.sql("""
                SELECT l.external_id, f.id, l.id, l.raw_record_hash, f.operator_name, f.facility_type, f.display_name,
                       f.address_text, f.latitude, f.longitude, f.capacity_total, f.access_classification
                FROM municipal_facility_source_links l
                JOIN municipal_parking_facilities f ON f.id=l.facility_id AND f.active=true
                WHERE l.id = ANY (CAST(:locked AS uuid[]))
                """).param("locked", locked)
                .query((rs, row) -> new LinkedCarPark(rs.getString(1),
                        new Linked(rs.getObject(2, UUID.class), rs.getObject(3, UUID.class), rs.getString(4)),
                        new Shown(rs.getString(5), rs.getString(6), rs.getString(7), rs.getString(8), rs.getDouble(9),
                                rs.getDouble(10), rs.getObject(11, Integer.class), rs.getString(12)))).list();
        if (carParks.isEmpty()) {
            return Map.of();
        }
        Map<UUID, List<OtherLink>> others = otherActiveLinks(sourceId, locked);
        Map<String, List<NormalizedMunicipalFacility>> records =
                feed.stream().collect(Collectors.groupingBy(NormalizedMunicipalFacility::externalId));
        Map<String, Linked> unchanged = new HashMap<>();
        for (LinkedCarPark carPark : carParks) {
            List<NormalizedMunicipalFacility> listed = records.getOrDefault(carPark.externalId(), List.of());
            Linked linked = carPark.linked();
            List<OtherLink> shared = others.getOrDefault(linked.facilityId(), List.of());
            if (listed.size() != 1
                    || shared.stream().anyMatch(other -> other.sourceKey().equals(other.importingSourceKey()))) {
                continue;
            }
            NormalizedMunicipalFacility value = listed.getFirst();
            Shown written = new Shown(value.operatorName(), value.facilityType().name(), value.displayName(),
                    value.addressText(), value.latitude(), value.longitude(), value.capacityTotal(),
                    access(value, shared).name());
            if (written.equals(carPark.shown())) {
                unchanged.put(carPark.externalId(), linked);
            }
        }
        return unchanged;
    }

    private record OtherLink(UUID facilityId, String sourceKey, String accessTag, String importingSourceKey) {}

    /** The access a write of {@code value} gives its car park: an OSM link of it has a say too. */
    private static MunicipalAccessClassification access(NormalizedMunicipalFacility value, List<OtherLink> others) {
        MunicipalAccessClassification access = value.accessClassification();
        for (OtherLink other : others) {
            if (MunicipalSourceIdentity.isOsm(other.sourceKey())) {
                access = CanonicalFieldPrecedencePolicy.preferAccess(access, OsmAccessMapper.map(other.accessTag()));
            }
        }
        return access;
    }

    /** A source link next to the importing source, with the access an OSM one states. */
    private static final String OTHER_LINKS_SQL = """
            SELECT l.facility_id, s.source_key,
                   CASE WHEN left(btrim(l.source_metadata_json),1)='{'
                        THEN l.source_metadata_json::json->'tags'->>'access' END,
                   importing.source_key
            FROM municipal_facility_source_links l
            JOIN municipal_data_sources s ON s.id=l.source_id
            JOIN municipal_data_sources importing ON importing.id=:sourceId
            """;

    private static OtherLink otherLink(java.sql.ResultSet rs, int row) throws java.sql.SQLException {
        return new OtherLink(rs.getObject(1, UUID.class), rs.getString(2), rs.getString(3), rs.getString(4));
    }

    /** The other active source links of a car park. */
    private List<OtherLink> otherActiveLinks(UUID facilityId, UUID sourceId, String externalId) {
        return jdbc.sql(OTHER_LINKS_SQL + """
                WHERE l.facility_id=:facilityId AND l.active=true
                  AND NOT (l.source_id=:sourceId AND l.external_id=:externalId)
                """).param("facilityId", facilityId).param("sourceId", sourceId).param("externalId", externalId)
                .query(MunicipalFacilityRepositoryAdapter::otherLink).list();
    }

    /** The same for the car parks that these links of the source lead to, by car park. */
    private Map<UUID, List<OtherLink>> otherActiveLinks(UUID sourceId, String links) {
        return jdbc.sql(OTHER_LINKS_SQL + """
                JOIN municipal_facility_source_links own ON own.facility_id=l.facility_id AND own.id<>l.id
                WHERE own.id = ANY (CAST(:links AS uuid[])) AND l.active=true
                """).param("sourceId", sourceId).param("links", links)
                .query(MunicipalFacilityRepositoryAdapter::otherLink).list()
                .stream().collect(Collectors.groupingBy(OtherLink::facilityId));
    }

    @Override
    public List<Facility> nearby(double lat, double lng, int radiusMeters, int limit, Set<String> sourceKeys) {
        Set<String> keys = MunicipalSourceIdentity.normalizeKeys(sourceKeys);
        if (keys.isEmpty()) {
            return List.of();
        }
        // The stored record is read for the rows of the page only: sorting every row in reach would carry it along.
        return jdbc.sql("""
                SELECT page.*, record.source_metadata_json AS record_metadata_json
                FROM (
                SELECT * FROM (
                  SELECT DISTINCT ON (f.id)
                    f.id, f.display_name, f.operator_name, f.facility_type, f.address_text,
                    f.latitude, f.longitude, f.capacity_total, f.is_paid, f.nonstop,
                    f.access_classification,
                    s.publisher, s.attribution_text, s.aging_after_seconds, s.stale_after_seconds,
                    f.primary_source_key, l.id AS record_link_id, s.source_key AS record_source_key,
                    l.external_id AS record_external_id, s.source_content_at AS record_content_at,
                    (SELECT string_agg(ds.source_key, ',' ORDER BY ds.source_key)
                     FROM municipal_facility_source_links lx
                     JOIN municipal_data_sources ds ON ds.id=lx.source_id AND ds.active=true
                     WHERE lx.facility_id=f.id AND lx.active=true) AS linked_source_keys,
                    (SELECT lx.source_metadata_json
                     FROM municipal_facility_source_links lx
                     JOIN municipal_data_sources ds ON ds.id=lx.source_id AND ds.active=true
                     WHERE lx.facility_id=f.id AND lx.active=true
                       AND ds.source_key='istanbul-ispark-parks'
                     ORDER BY lx.last_seen_at DESC NULLS LAST
                     LIMIT 1) AS ispark_source_metadata_json,
                    ST_Distance(f.location, ST_SetSRID(ST_MakePoint(:lng,:lat),4326)::geography) AS dist
                  FROM municipal_parking_facilities f
                  JOIN municipal_facility_source_links l ON l.facility_id=f.id AND l.active=true
                  JOIN municipal_data_sources s ON s.id=l.source_id AND s.active=true
                  WHERE f.active=true
                    AND ST_DWithin(f.location, ST_SetSRID(ST_MakePoint(:lng,:lat),4326)::geography, :radius)
                    AND EXISTS (
                      SELECT 1 FROM municipal_facility_source_links lx
                      JOIN municipal_data_sources ds ON ds.id=lx.source_id AND ds.active=true
                      WHERE lx.facility_id=f.id AND lx.active=true AND ds.source_key IN (:sourceKeys))
                  ORDER BY f.id,
                    CASE WHEN s.source_key='izmir-izum-otoparklar' THEN 0
                         WHEN s.source_key=f.primary_source_key THEN 1
                         ELSE 2 END,
                    dist
                ) ranked
                ORDER BY dist ASC, id ASC
                LIMIT :limit
                ) page
                JOIN municipal_facility_source_links record ON record.id=page.record_link_id
                ORDER BY page.dist ASC, page.id ASC
                """).param("lat", lat).param("lng", lng).param("radius", radiusMeters).param("limit", limit)
                .param("sourceKeys", keys)
                .query(this::map).list();
    }

    @Override
    public Optional<Facility> findById(UUID id) {
        return jdbc.sql("""
                SELECT DISTINCT ON (f.id)
                  f.id, f.display_name, f.operator_name, f.facility_type, f.address_text,
                  f.latitude, f.longitude, f.capacity_total, f.is_paid, f.nonstop,
                  f.access_classification,
                  s.publisher, s.attribution_text, s.aging_after_seconds, s.stale_after_seconds,
                  f.primary_source_key,
                  s.source_key AS record_source_key, l.external_id AS record_external_id,
                  l.source_metadata_json AS record_metadata_json, s.source_content_at AS record_content_at,
                  (SELECT string_agg(ds.source_key, ',' ORDER BY ds.source_key)
                   FROM municipal_facility_source_links lx
                   JOIN municipal_data_sources ds ON ds.id=lx.source_id AND ds.active=true
                   WHERE lx.facility_id=f.id AND lx.active=true) AS linked_source_keys,
                  (SELECT lx.source_metadata_json
                   FROM municipal_facility_source_links lx
                   JOIN municipal_data_sources ds ON ds.id=lx.source_id AND ds.active=true
                   WHERE lx.facility_id=f.id AND lx.active=true
                     AND ds.source_key='istanbul-ispark-parks'
                   ORDER BY lx.last_seen_at DESC NULLS LAST
                   LIMIT 1) AS ispark_source_metadata_json
                FROM municipal_parking_facilities f
                JOIN municipal_facility_source_links l ON l.facility_id=f.id AND l.active=true
                JOIN municipal_data_sources s ON s.id=l.source_id AND s.active=true
                WHERE f.id=:id AND f.active=true
                ORDER BY f.id,
                  CASE WHEN s.source_key='izmir-izum-otoparklar' THEN 0
                       WHEN s.source_key=f.primary_source_key THEN 1
                       ELSE 2 END
                """).param("id", id).query(this::map).optional();
    }

    @Override
    public List<NamedCarPark> named(Set<String> sourceKeys, int limit) {
        Set<String> keys = MunicipalSourceIdentity.normalizeKeys(sourceKeys);
        if (keys.isEmpty()) {
            return List.of();
        }
        return jdbc.sql("""
                SELECT DISTINCT ON (f.id)
                  f.id, f.display_name, f.address_text, f.latitude, f.longitude, s.source_key, l.external_id
                FROM municipal_parking_facilities f
                JOIN municipal_facility_source_links l ON l.facility_id=f.id AND l.active=true
                JOIN municipal_data_sources s ON s.id=l.source_id AND s.active=true AND s.source_key IN (:sourceKeys)
                WHERE f.active=true
                ORDER BY f.id, CASE WHEN s.source_key=f.primary_source_key THEN 0 ELSE 1 END, s.source_key
                LIMIT :limit
                """)
                .param("sourceKeys", keys)
                .param("limit", limit)
                .query((row, number) -> new NamedCarPark(
                        row.getObject("id", UUID.class), row.getString("source_key"),
                        MunicipalDisplayNamePolicy.displayName(row.getString("source_key"),
                                row.getString("external_id"), row.getString("display_name"),
                                row.getString("address_text")),
                        row.getString("address_text"), row.getDouble("latitude"), row.getDouble("longitude")))
                .list();
    }

    @Override
    public List<Facility> publicExploreNearby(
            double lat, double lng, int radiusMeters, int limit, Set<String> allowedSourceKeys,
            Set<UUID> withheldIds) {
        Set<String> keys = MunicipalSourceIdentity.normalizeKeys(allowedSourceKeys);
        if (keys.isEmpty()) {
            return List.of();
        }
        // DISTINCT ON avoids duplicate facility rows when co-linked to multiple allowed sources;
        // publishing source prefers primary_source_key, then stable source_key order.
        // says_only_car_park is the opposite of Facility.tellsSomething.
        return jdbc.sql("""
                SELECT page.*, record.source_metadata_json AS record_metadata_json
                FROM (
                SELECT ranked.*,
                       record_source_key=:osm AND capacity_total IS NULL AND access_classification='UNKNOWN'
                         AND (display_name IN (:labelsWithoutAName) OR starts_with(display_name, :legacyLabel))
                         AS says_only_car_park
                FROM (
                  SELECT DISTINCT ON (f.id)
                         f.id, f.display_name, f.operator_name, f.facility_type, f.address_text,
                         f.latitude, f.longitude, f.capacity_total, f.is_paid, f.nonstop,
                         f.access_classification,
                         s.publisher, s.attribution_text, s.aging_after_seconds, s.stale_after_seconds,
                         f.primary_source_key, s.source_key AS linked_source_keys,
                         l.id AS record_link_id, s.source_key AS record_source_key,
                         l.external_id AS record_external_id, s.source_content_at AS record_content_at,
                         (SELECT lx.source_metadata_json
                          FROM municipal_facility_source_links lx
                          JOIN municipal_data_sources ds ON ds.id=lx.source_id AND ds.active=true
                          WHERE lx.facility_id=f.id AND lx.active=true
                            AND ds.source_key='istanbul-ispark-parks'
                          ORDER BY lx.last_seen_at DESC NULLS LAST
                          LIMIT 1) AS ispark_source_metadata_json,
                         ST_Distance(f.location, ST_SetSRID(ST_MakePoint(:lng,:lat),4326)::geography) AS dist
                  FROM municipal_parking_facilities f
                  JOIN municipal_facility_source_links l
                    ON l.facility_id=f.id AND l.active=true
                  JOIN municipal_data_sources s
                    ON s.id=l.source_id AND s.active=true AND s.source_key IN (:sourceKeys)
                  WHERE f.active=true
                    AND f.latitude BETWEEN -90 AND 90
                    AND f.longitude BETWEEN -180 AND 180
                    AND f.location IS NOT NULL
                    AND ST_DWithin(f.location, ST_SetSRID(ST_MakePoint(:lng,:lat),4326)::geography, :radius)
                    %s
                  ORDER BY f.id,
                           CASE WHEN s.source_key = f.primary_source_key THEN 0 ELSE 1 END,
                           s.source_key ASC
                ) ranked
                ORDER BY says_only_car_park ASC, dist ASC, id ASC
                LIMIT LEAST(:limit, 6)
                ) page
                JOIN municipal_facility_source_links record ON record.id=page.record_link_id
                ORDER BY page.says_only_car_park ASC, page.dist ASC, page.id ASC
                """.formatted(without(withheldIds)))
                .param("lat", lat)
                .param("lng", lng)
                .param("radius", radiusMeters)
                .param("limit", limit)
                .param("sourceKeys", keys)
                .param("osm", MunicipalSourceIdentity.OSM)
                .param("labelsWithoutAName", OsmDisplayLabelPolicy.LABELS_WITHOUT_A_NAME)
                .param("legacyLabel", OsmDisplayLabelPolicy.LEGACY_LABEL_PREFIX)
                .param("withheld", withheldIds)
                .query(this::map)
                .list();
    }

    @Override
    public long countPublicExploreNearby(
            double lat, double lng, int radiusMeters, Set<String> allowedSourceKeys, Set<UUID> withheldIds) {
        Set<String> keys = MunicipalSourceIdentity.normalizeKeys(allowedSourceKeys);
        if (keys.isEmpty()) {
            return 0L;
        }
        Long count = jdbc.sql("""
                SELECT count(DISTINCT f.id)
                FROM municipal_parking_facilities f
                JOIN municipal_facility_source_links l
                  ON l.facility_id=f.id AND l.active=true
                JOIN municipal_data_sources s
                  ON s.id=l.source_id AND s.active=true AND s.source_key IN (:sourceKeys)
                WHERE f.active=true
                  AND f.latitude BETWEEN -90 AND 90
                  AND f.longitude BETWEEN -180 AND 180
                  AND f.location IS NOT NULL
                  AND ST_DWithin(f.location, ST_SetSRID(ST_MakePoint(:lng,:lat),4326)::geography, :radius)
                  %s
                """.formatted(without(withheldIds)))
                .param("lat", lat)
                .param("lng", lng)
                .param("radius", radiusMeters)
                .param("sourceKeys", keys)
                .param("withheld", withheldIds)
                .query(Long.class)
                .single();
        return count == null ? 0L : count;
    }

    /** {@code IN ()} is no SQL. */
    private static String without(Set<UUID> withheldIds) {
        return withheldIds.isEmpty() ? "" : "AND f.id NOT IN (:withheld)";
    }

    @Override
    public Optional<Facility> findPublicExploreById(
            UUID id, double lat, double lng, int radiusMeters, Set<String> allowedSourceKeys) {
        Set<String> keys = MunicipalSourceIdentity.normalizeKeys(allowedSourceKeys);
        if (keys.isEmpty()) {
            return Optional.empty();
        }
        return jdbc.sql("""
                SELECT ranked.*, record.source_metadata_json AS record_metadata_json
                FROM (
                  SELECT DISTINCT ON (f.id)
                         f.id, f.display_name, f.operator_name, f.facility_type, f.address_text,
                         f.latitude, f.longitude, f.capacity_total, f.is_paid, f.nonstop,
                         f.access_classification,
                         s.publisher, s.attribution_text, s.aging_after_seconds, s.stale_after_seconds,
                         f.primary_source_key, s.source_key AS linked_source_keys,
                         l.id AS record_link_id, s.source_key AS record_source_key,
                         l.external_id AS record_external_id, s.source_content_at AS record_content_at,
                         (SELECT lx.source_metadata_json
                          FROM municipal_facility_source_links lx
                          JOIN municipal_data_sources ds ON ds.id=lx.source_id AND ds.active=true
                          WHERE lx.facility_id=f.id AND lx.active=true
                            AND ds.source_key='istanbul-ispark-parks'
                          ORDER BY lx.last_seen_at DESC NULLS LAST
                          LIMIT 1) AS ispark_source_metadata_json
                  FROM municipal_parking_facilities f
                  JOIN municipal_facility_source_links l
                    ON l.facility_id=f.id AND l.active=true
                  JOIN municipal_data_sources s
                    ON s.id=l.source_id AND s.active=true AND s.source_key IN (:sourceKeys)
                  WHERE f.id=:id
                    AND f.active=true
                    AND f.latitude BETWEEN -90 AND 90
                    AND f.longitude BETWEEN -180 AND 180
                    AND f.location IS NOT NULL
                    AND ST_DWithin(f.location, ST_SetSRID(ST_MakePoint(:lng,:lat),4326)::geography, :radius)
                  ORDER BY f.id,
                           CASE WHEN s.source_key = f.primary_source_key THEN 0 ELSE 1 END,
                           s.source_key ASC
                ) ranked
                JOIN municipal_facility_source_links record ON record.id=ranked.record_link_id
                LIMIT 1
                """)
                .param("id", id)
                .param("lat", lat)
                .param("lng", lng)
                .param("radius", radiusMeters)
                .param("sourceKeys", keys)
                .query(this::map)
                .optional();
    }

    @Override
    public long count() {
        return jdbc.sql("SELECT count(*) FROM municipal_parking_facilities").query(Long.class).single();
    }

    private Facility map(java.sql.ResultSet rs, int row) throws java.sql.SQLException {
        String access = rs.getString("access_classification");
        MunicipalAccessClassification accessClassification = access == null || access.isBlank()
                ? MunicipalAccessClassification.UNKNOWN
                : MunicipalAccessClassification.valueOf(access);
        Timestamp contentAt = rs.getTimestamp("record_content_at");
        return new Facility(rs.getObject("id", UUID.class), rs.getString("display_name"),
                rs.getString("operator_name"), MunicipalFacilityType.valueOf(rs.getString("facility_type")),
                rs.getString("address_text"), rs.getDouble("latitude"), rs.getDouble("longitude"),
                (Integer) rs.getObject("capacity_total"), rs.getBoolean("is_paid"), rs.getBoolean("nonstop"),
                rs.getString("publisher"), rs.getString("attribution_text"),
                rs.getLong("aging_after_seconds"), rs.getLong("stale_after_seconds"),
                rs.getString("primary_source_key"),
                MunicipalSourceIdentity.parseLinkedKeys(rs.getString("linked_source_keys")),
                accessClassification,
                rs.getString("ispark_source_metadata_json"),
                new SourceRecord(rs.getString("record_source_key"), rs.getString("record_external_id"),
                        rs.getString("record_metadata_json"),
                        contentAt == null ? null : contentAt.toInstant()));
    }
}
