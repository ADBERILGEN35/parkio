package com.parkio.parking.infrastructure.persistence;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.parkio.parking.application.port.MunicipalSourceLinkRepository;
import com.parkio.parking.externalsource.NormalizedMunicipalFacility;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.Collection;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;

@Repository
public class MunicipalSourceLinkRepositoryAdapter implements MunicipalSourceLinkRepository {
    private final JdbcClient jdbc;
    private final ObjectMapper objectMapper;

    public MunicipalSourceLinkRepositoryAdapter(JdbcClient jdbc, ObjectMapper objectMapper) {
        this.jdbc = jdbc;
        this.objectMapper = objectMapper;
    }

    @Override
    public UUID upsert(UUID facilityId, UUID sourceId, NormalizedMunicipalFacility value, Instant seenAt) {
        return jdbc.sql("""
                INSERT INTO municipal_facility_source_links
                    (id,facility_id,source_id,external_id,source_name,source_latitude,source_longitude,
                     source_metadata_json,raw_record_hash,first_seen_at,last_seen_at,last_successful_sync_at,
                     active,created_at,updated_at)
                VALUES (:id,:facilityId,:sourceId,:externalId,:name,:lat,:lng,
                        CAST(:metadata AS jsonb),:hash,:seen,:seen,:seen,true,:seen,:seen)
                ON CONFLICT (source_id,external_id) DO UPDATE SET
                    source_name=EXCLUDED.source_name,
                    source_latitude=EXCLUDED.source_latitude,source_longitude=EXCLUDED.source_longitude,
                    source_metadata_json=EXCLUDED.source_metadata_json,raw_record_hash=EXCLUDED.raw_record_hash,
                    last_seen_at=EXCLUDED.last_seen_at,last_successful_sync_at=EXCLUDED.last_successful_sync_at,
                    active=true,updated_at=EXCLUDED.updated_at
                RETURNING id
                """).param("id", UUID.randomUUID()).param("facilityId", facilityId).param("sourceId", sourceId)
                .param("externalId", value.externalId()).param("name", value.displayName())
                .param("lat", value.latitude()).param("lng", value.longitude()).param("metadata", metadata(value))
                .param("hash", value.rawRecordHash()).param("seen", Timestamp.from(seenAt)).query(UUID.class).single();
    }

    @Override
    public void updateAll(UUID sourceId, Collection<NormalizedMunicipalFacility> facilities, Instant seenAt) {
        ArrayNode records = objectMapper.createArrayNode();
        for (NormalizedMunicipalFacility value : facilities) {
            records.addObject().put("external_id", value.externalId()).put("name", value.displayName())
                    .put("lat", value.latitude()).put("lng", value.longitude()).put("metadata", metadata(value))
                    .put("hash", value.rawRecordHash());
        }
        jdbc.sql("""
                UPDATE municipal_facility_source_links l SET
                    source_name=r.name,source_latitude=r.lat,source_longitude=r.lng,
                    source_metadata_json=CAST(r.metadata AS jsonb),raw_record_hash=r.hash,
                    last_seen_at=:seen,last_successful_sync_at=:seen,active=true,updated_at=:seen
                FROM jsonb_to_recordset(CAST(:records AS jsonb)) AS r(
                    external_id text,name text,lat double precision,lng double precision,metadata text,hash text)
                WHERE l.source_id=:sourceId AND l.external_id=r.external_id
                """).param("records", records.toString()).param("sourceId", sourceId)
                .param("seen", Timestamp.from(seenAt)).update();
    }

    private String metadata(NormalizedMunicipalFacility value) {
        try {
            return objectMapper.writeValueAsString(value.sourceMetadata());
        } catch (JsonProcessingException ex) {
            throw new IllegalArgumentException("Cannot serialize source metadata", ex);
        }
    }
}
