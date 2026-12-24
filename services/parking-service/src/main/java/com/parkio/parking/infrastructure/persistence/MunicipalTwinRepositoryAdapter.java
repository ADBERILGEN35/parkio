package com.parkio.parking.infrastructure.persistence;

import com.parkio.parking.application.port.MunicipalTwinRepository;
import com.parkio.parking.externalsource.MunicipalAccessClassification;
import com.parkio.parking.externalsource.MunicipalFacilityType;
import com.parkio.parking.externalsource.MunicipalOccupancyFreshness;
import com.parkio.parking.externalsource.MunicipalSourceIdentity;
import com.parkio.parking.externalsource.discovery.DiscoveryDuplicatePresentationPolicy;
import com.parkio.parking.externalsource.discovery.DiscoveryDuplicatePresentationPolicy.Candidate;
import com.parkio.parking.externalsource.discovery.ReviewedTwinList;
import com.parkio.parking.externalsource.izelman.IzelmanSourceKeys;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;

@Repository
public class MunicipalTwinRepositoryAdapter implements MunicipalTwinRepository {
    private static final List<Object[]> REVIEWED = ReviewedTwinList.pairs().stream()
            .map(pair -> new Object[] {pair.izumId(), pair.izelmanSourceKey(), pair.izelmanName()})
            .toList();

    private final JdbcClient jdbc;

    public MunicipalTwinRepositoryAdapter(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    @Override
    public List<Twin> reviewedTwins(double lat, double lng, int radiusMeters) {
        return jdbc.sql("""
                WITH served AS (
                  SELECT f.id, pair.list_key, pair.listed_name
                  FROM (VALUES :pairs) AS pair(izum_id, list_key, listed_name)
                  JOIN municipal_data_sources izum ON izum.source_key=:izum AND izum.active=true
                  JOIN municipal_facility_source_links l
                    ON l.source_id=izum.id AND l.external_id=pair.izum_id AND l.active=true
                  JOIN municipal_parking_facilities f ON f.id=l.facility_id AND f.active=true
                  WHERE ST_DWithin(f.location, ST_SetSRID(ST_MakePoint(:lng,:lat),4326)::geography, :radius)
                )
                SELECT l.facility_id AS id, false AS street, served.id AS served_id
                FROM served
                JOIN municipal_data_sources list ON list.source_key=served.list_key AND list.active=true
                JOIN municipal_facility_source_links l
                  ON l.source_id=list.id AND l.source_name=served.listed_name AND l.active=true
                WHERE l.facility_id<>served.id
                UNION ALL
                SELECT street.id, true, served.id
                FROM served
                JOIN municipal_roadside_segments street
                  ON street.display_name=served.listed_name AND street.active=true
                WHERE served.list_key=:roadside
                """)
                .param("pairs", REVIEWED)
                .param("izum", MunicipalSourceIdentity.IZUM)
                .param("roadside", IzelmanSourceKeys.ROADSIDE)
                .param("lat", lat).param("lng", lng).param("radius", radiusMeters)
                .query((rs, row) -> new Twin(rs.getObject("id", UUID.class), rs.getBoolean("street"),
                        rs.getObject("served_id", UUID.class)))
                .list();
    }

    @Override
    public List<Candidate> cityCarParksWithNeighbours(
            double lat, double lng, int radiusMeters, double neighbourMeters, Set<String> publishedSourceKeys) {
        List<String> cityKeys = publishedSourceKeys.stream()
                .filter(key -> MunicipalSourceIdentity.isIzum(key)
                        || MunicipalSourceIdentity.isIzelmanFacilityInventory(key))
                .toList();
        if (cityKeys.isEmpty()) {
            return List.of();
        }
        return jdbc.sql("""
                WITH city AS (
                  SELECT f.id, f.location
                  FROM municipal_parking_facilities f
                  WHERE f.active=true
                    AND ST_DWithin(f.location, ST_SetSRID(ST_MakePoint(:lng,:lat),4326)::geography, :radius)
                    AND EXISTS (
                      SELECT 1 FROM municipal_facility_source_links l
                      JOIN municipal_data_sources s ON s.id=l.source_id AND s.active=true
                      WHERE l.facility_id=f.id AND l.active=true AND s.source_key IN (:cityKeys))
                ), described AS (
                  SELECT id FROM city
                  UNION
                  SELECT near.id
                  FROM city
                  JOIN municipal_parking_facilities near
                    ON near.active=true AND ST_DWithin(near.location, city.location, :neighbourMeters)
                  WHERE ST_DWithin(near.location, ST_SetSRID(ST_MakePoint(:lng,:lat),4326)::geography, :radius)
                    AND EXISTS (
                      SELECT 1 FROM municipal_facility_source_links l
                      JOIN municipal_data_sources s ON s.id=l.source_id AND s.active=true
                      WHERE l.facility_id=near.id AND l.active=true AND s.source_key=:osm)
                )
                SELECT f.id, f.display_name, f.operator_name, f.address_text, f.latitude, f.longitude,
                       f.capacity_total, f.facility_type, f.access_classification, f.primary_source_key,
                       (SELECT string_agg(s.source_key, ',') FROM municipal_facility_source_links l
                        JOIN municipal_data_sources s ON s.id=l.source_id AND s.active=true
                        WHERE l.facility_id=f.id AND l.active=true AND s.source_key IN (:keys)) AS source_keys
                FROM described JOIN municipal_parking_facilities f ON f.id=described.id
                ORDER BY ST_Distance(f.location, ST_SetSRID(ST_MakePoint(:lng,:lat),4326)::geography), f.id
                """)
                .param("cityKeys", cityKeys)
                .param("osm", MunicipalSourceIdentity.OSM)
                .param("keys", publishedSourceKeys)
                .param("neighbourMeters", neighbourMeters)
                .param("lat", lat).param("lng", lng).param("radius", radiusMeters)
                .query((rs, row) -> {
                    UUID id = rs.getObject("id", UUID.class);
                    return new Candidate(
                            id,
                            DiscoveryDuplicatePresentationPolicy.familyOf(
                                    MunicipalSourceIdentity.parseLinkedKeys(rs.getString("source_keys")),
                                    rs.getString("primary_source_key")),
                            rs.getString("display_name"),
                            rs.getString("operator_name"),
                            rs.getString("address_text"),
                            rs.getDouble("latitude"),
                            rs.getDouble("longitude"),
                            (Integer) rs.getObject("capacity_total"),
                            MunicipalFacilityType.valueOf(rs.getString("facility_type")),
                            MunicipalAccessClassification.valueOf(rs.getString("access_classification")),
                            MunicipalOccupancyFreshness.UNAVAILABLE,
                            id);
                })
                .list();
    }
}
