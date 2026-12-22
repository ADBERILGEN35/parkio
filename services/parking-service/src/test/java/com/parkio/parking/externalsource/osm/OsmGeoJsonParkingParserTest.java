package com.parkio.parking.externalsource.osm;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.InputStream;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

class OsmGeoJsonParkingParserTest {
    /** The record hash is taken over these tags, so their order must be the same after every start of the JVM. */
    @Test void keepsTheAllowlistedTagsInOneOrder() {
        assertThat(OsmTagAllowlist.filter(Map.of(
                "note", "n", "capacity", "20", "amenity", "parking", "access", "yes",
                "name", "Konak", "fee", "no", "operator", "Op", "source", "s")).keySet())
                .containsExactly("amenity", "name", "operator", "capacity", "fee", "access", "source", "note");
    }

    /** Read as 0 it would lie outside the clip, a reason for which the import removes the car park. */
    @Test void aCoordinateThatIsNoNumberIsABrokenGeometry() {
        String file = """
                {"type":"FeatureCollection","parkioImportVersion":"osm-parking-geojson-v1","features":[
                 {"type":"Feature","id":"node/6001","geometry":{"type":"Point","coordinates":[null,null]},
                  "properties":{"osmType":"node","osmId":6001,"amenity":"parking"}},
                 {"type":"Feature","id":"node/6002","geometry":{"type":"Point","coordinates":["east",38.42]},
                  "properties":{"osmType":"node","osmId":6002,"amenity":"parking"}}]}
                """;
        assertThat(new OsmGeoJsonParkingParser(new ObjectMapper())
                .parse(file.getBytes(java.nio.charset.StandardCharsets.UTF_8)))
                .extracting(OsmParkingFeature::rejectReason)
                .containsExactly("geometry_invalid", "geometry_invalid");
    }

    @Test void parsesFixtureAndRejectsUnsafeRecords() throws Exception {
        byte[] bytes;
        try (InputStream in = getClass().getResourceAsStream("/fixtures/municipal/osm/izmir-parking-sample.geojson")) {
            bytes = in.readAllBytes();
        }
        List<OsmParkingFeature> features = new OsmGeoJsonParkingParser(new ObjectMapper()).parse(bytes);
        // 9 fixture features: 7 valid (+ way/7007 operator, way/8008 brand), 2 rejected (clip / parking_space)
        assertThat(features).hasSize(9);
        assertThat(features.stream().filter(OsmParkingFeature::valid)).hasSize(7);
        assertThat(features.stream().map(OsmParkingFeature::externalId))
                .contains("node/1001", "way/1001", "way/2002", "relation/3003", "way/7007", "way/8008");
        assertThat(features.stream().filter(f -> "outside_izmir_clip".equals(f.rejectReason()))).hasSize(1);
        assertThat(features.stream().filter(f -> "parking_space_not_facility".equals(f.rejectReason()))).hasSize(1);
        assertThat(features.stream().filter(f -> "access_not_publishable".equals(f.rejectReason()))).isEmpty();
        // private is valid parse; importer may reject publication later
        assertThat(features.stream().filter(f -> f.valid() && f.externalId().equals("node/4004"))).hasSize(1);
    }
}