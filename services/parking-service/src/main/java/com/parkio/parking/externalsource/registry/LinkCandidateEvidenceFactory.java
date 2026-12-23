package com.parkio.parking.externalsource.registry;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.parking.application.port.LinkCandidatePairDiscoveryPort.DiscoveredPair;
import com.parkio.parking.application.port.LinkCandidatePairDiscoveryPort.SourceRecord;
import com.parkio.parking.externalsource.MunicipalAccessClassification;
import com.parkio.parking.externalsource.MunicipalFacilityType;
import com.parkio.parking.externalsource.osm.ConflationPolicy;
import com.parkio.parking.externalsource.osm.OsmNameNormalizer;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Arrays;
import java.util.HexFormat;
import java.util.List;

public final class LinkCandidateEvidenceFactory {
    private final ObjectMapper objectMapper;

    public LinkCandidateEvidenceFactory(ObjectMapper objectMapper) {
        this.objectMapper = objectMapper;
    }

    public LinkCandidateEvidence create(DiscoveredPair pair) {
        SourceRecord a = pair.left();
        SourceRecord b = pair.right();
        if (!a.linkActive() || !b.linkActive()
                || a.rawRecordHash() == null || b.rawRecordHash() == null) {
            throw new IllegalArgumentException("active source records with versions are required");
        }
        double distance = Double.isFinite(pair.distanceMeters())
                ? pair.distanceMeters()
                : ConflationPolicy.haversineMeters(a.latitude(), a.longitude(), b.latitude(), b.longitude());
        double name = OsmNameNormalizer.similarity(a.name(), b.name());
        double operator = OsmNameNormalizer.similarity(a.operator(), b.operator());
        double address = OsmNameNormalizer.similarity(a.address(), b.address());
        boolean addressMatch = nonBlank(a.address()) && nonBlank(b.address())
                && (OsmNameNormalizer.normalize(a.address()).equals(OsmNameNormalizer.normalize(b.address()))
                        || address >= 0.85);
        String districtA = district(a.sourceMetadataJson());
        String districtB = district(b.sourceMetadataJson());
        boolean districtMatch = nonBlank(districtA) && nonBlank(districtB)
                && OsmNameNormalizer.normalize(districtA).equals(OsmNameNormalizer.normalize(districtB));
        boolean operatorContradiction = nonBlank(a.operator()) && nonBlank(b.operator()) && operator < 0.25;
        boolean addressConflict = nonBlank(a.address()) && nonBlank(b.address()) && address < 0.35;

        boolean capacityDiverges = LinkCandidatePolicy.capacityDiverges(a.capacity(), b.capacity());

        return new LinkCandidateEvidence(
                a.sourceKey(), a.externalId(), matchedVersion(a, districtA, capacityDiverges),
                b.sourceKey(), b.externalId(), matchedVersion(b, districtB, capacityDiverges),
                distance, name, operator,
                type(a.type()), type(b.type()), access(a.access()), access(b.access()),
                a.capacity(), b.capacity(), addressMatch, districtMatch,
                operatorContradiction, addressConflict, false, false);
    }

    /**
     * The version of a record as the matcher sees it: a decision about a pair holds until one of these values
     * changes. The raw record hash is no such version, because it covers everything a feed sends: İZUM's changes
     * with every change of the free and occupied counts. İZUM's capacity is the sum of those counts and missing
     * without one of them, so the capacity counts only as what the matcher makes of it.
     */
    private String matchedVersion(SourceRecord record, String district, boolean capacityDiverges) {
        List<String> read = Arrays.asList(
                record.name(), record.operator(), record.address(), district,
                type(record.type()).name(), access(record.access()).name(),
                Double.toString(record.latitude()), Double.toString(record.longitude()),
                Boolean.toString(capacityDiverges));
        try {
            return HexFormat.of().formatHex(
                    MessageDigest.getInstance("SHA-256").digest(objectMapper.writeValueAsBytes(read)));
        } catch (JsonProcessingException | NoSuchAlgorithmException ex) {
            throw new IllegalStateException("Cannot build the version of a source record", ex);
        }
    }

    private String district(String json) {
        if (!nonBlank(json)) return null;
        try {
            JsonNode root = objectMapper.readTree(json);
            for (String field : new String[] {"district", "ilce", "ilçe"}) {
                JsonNode value = root.get(field);
                if (value != null && value.isTextual() && !value.asText().isBlank()) return value.asText();
            }
        } catch (Exception ignored) {
            // Malformed optional metadata is not positive evidence.
        }
        return null;
    }

    private static MunicipalFacilityType type(MunicipalFacilityType value) {
        return value == null ? MunicipalFacilityType.UNKNOWN : value;
    }

    private static MunicipalAccessClassification access(MunicipalAccessClassification value) {
        return value == null ? MunicipalAccessClassification.UNKNOWN : value;
    }

    private static boolean nonBlank(String value) {
        return value != null && !value.isBlank();
    }
}
