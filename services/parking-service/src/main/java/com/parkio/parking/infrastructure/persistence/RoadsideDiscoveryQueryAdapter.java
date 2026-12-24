package com.parkio.parking.infrastructure.persistence;

import com.parkio.parking.application.port.RoadsideDiscoveryQueryPort;
import com.parkio.parking.externalsource.izelman.IzelmanSourceKeys;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;

@Repository
public class RoadsideDiscoveryQueryAdapter implements RoadsideDiscoveryQueryPort {
    /** What the lists and the detail may show. */
    private static final String PUBLISHED = """
            s.active=true AND s.publication_status='PUBLISHED'
              AND s.location IS NOT NULL
              AND EXISTS (
                SELECT 1 FROM municipal_roadside_source_links l
                JOIN municipal_data_sources d ON d.id=l.source_id AND d.active=true
                WHERE l.segment_id=s.id AND l.active=true
                  AND d.source_key=:sourceKey
              )
            """;
    private static final String SELECT = """
            SELECT s.id,s.display_name,s.address_or_description,s.latitude,s.longitude,
                   s.capacity_total,s.source_content_at,s.opening_hours_json
            FROM municipal_roadside_segments s
            """;

    private final JdbcClient jdbc;

    public RoadsideDiscoveryQueryAdapter(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    @Override
    public long countNearby(double lat, double lng, int radiusMeters, Set<UUID> withheldIds) {
        Long n = jdbc.sql("""
                SELECT count(*) FROM municipal_roadside_segments s
                WHERE %s
                  AND ST_DWithin(
                    s.location,
                    ST_SetSRID(ST_MakePoint(:lng,:lat),4326)::geography,
                    :radius)
                  %s
                """.formatted(PUBLISHED, without(withheldIds)))
                .param("sourceKey", IzelmanSourceKeys.ROADSIDE)
                .param("lat", lat).param("lng", lng).param("radius", radiusMeters)
                .param("withheld", withheldIds)
                .query(Long.class).optional().orElse(0L);
        return n == null ? 0L : n;
    }

    /** {@code IN ()} is no SQL. */
    private static String without(Set<UUID> withheldIds) {
        return withheldIds.isEmpty() ? "" : "AND s.id NOT IN (:withheld)";
    }

    @Override
    public List<RoadsideSegment> nearby(
            double lat, double lng, int radiusMeters, int limit, Set<UUID> withheldIds) {
        return jdbc.sql(SELECT + """
                WHERE %s
                  AND ST_DWithin(
                    s.location,
                    ST_SetSRID(ST_MakePoint(:lng,:lat),4326)::geography,
                    :radius)
                  %s
                ORDER BY ST_Distance(
                    s.location,
                    ST_SetSRID(ST_MakePoint(:lng,:lat),4326)::geography)
                LIMIT :limit
                """.formatted(PUBLISHED, without(withheldIds)))
                .param("sourceKey", IzelmanSourceKeys.ROADSIDE)
                .param("lat", lat).param("lng", lng).param("radius", radiusMeters).param("limit", limit)
                .param("withheld", withheldIds)
                .query(RoadsideDiscoveryQueryAdapter::segment)
                .list();
    }

    @Override
    public Optional<RoadsideSegment> published(UUID id) {
        return jdbc.sql(SELECT + "WHERE s.id=:id AND " + PUBLISHED)
                .param("id", id)
                .param("sourceKey", IzelmanSourceKeys.ROADSIDE)
                .query(RoadsideDiscoveryQueryAdapter::segment)
                .optional();
    }

    private static RoadsideSegment segment(ResultSet rs, int row) throws SQLException {
        Timestamp contentAt = rs.getTimestamp("source_content_at");
        return new RoadsideSegment(
                rs.getObject("id", UUID.class),
                rs.getString("display_name"),
                rs.getString("address_or_description"),
                rs.getDouble("latitude"),
                rs.getDouble("longitude"),
                (Integer) rs.getObject("capacity_total"),
                contentAt == null ? null : contentAt.toInstant(),
                rs.getString("opening_hours_json"));
    }
}
