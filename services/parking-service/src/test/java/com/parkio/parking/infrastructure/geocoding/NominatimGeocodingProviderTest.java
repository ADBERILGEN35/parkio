package com.parkio.parking.infrastructure.geocoding;

import com.parkio.parking.infrastructure.client.Jackson2RestClientBuilder;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.within;

import com.parkio.parking.application.geocoding.GeocodeNear;
import com.parkio.parking.application.geocoding.GeocodeResult;
import com.parkio.parking.infrastructure.config.GeocodingProperties;
import com.sun.net.httpserver.HttpServer;
import io.micrometer.common.KeyValue;
import io.micrometer.observation.Observation;
import io.micrometer.observation.ObservationHandler;
import io.micrometer.observation.ObservationRegistry;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.http.client.observation.DefaultClientRequestObservationConvention;
import org.springframework.web.client.RestClient;

/**
 * Wire-level tests for {@link NominatimGeocodingProvider} against a local HTTP
 * server: the request carries the descriptive User-Agent and the expected query
 * params, and the response is mapped to the frontend {@code GeocodeResult}
 * contract exactly (primary/secondary/id derivation, invalid coords skipped).
 *
 * <p>Constructed directly (no Spring), so the Resilience4j annotations are not in
 * play here — that wiring is exercised by the running service; these tests pin the
 * HTTP contract and the mapping.
 */
class NominatimGeocodingProviderTest {

    private HttpServer server;
    private final AtomicReference<String> recordedQuery = new AtomicReference<>();
    private final AtomicReference<String> recordedRawQuery = new AtomicReference<>();
    private final AtomicReference<String> recordedUserAgent = new AtomicReference<>();
    private volatile String responseBody = "[]";

    @BeforeEach
    void startServer() throws IOException {
        server = HttpServer.create(new InetSocketAddress("localhost", 0), 0);
        server.createContext("/search", exchange -> {
            recordedQuery.set(exchange.getRequestURI().getQuery());
            recordedRawQuery.set(exchange.getRequestURI().getRawQuery());
            recordedUserAgent.set(exchange.getRequestHeaders().getFirst("User-Agent"));
            byte[] body = responseBody.getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().set("Content-Type", "application/json");
            exchange.sendResponseHeaders(200, body.length);
            try (OutputStream out = exchange.getResponseBody()) {
                out.write(body);
            }
        });
        server.start();
    }

    @AfterEach
    void stopServer() {
        server.stop(0);
    }

    private NominatimGeocodingProvider provider() {
        return provider(Jackson2RestClientBuilder.builder());
    }

    private NominatimGeocodingProvider provider(RestClient.Builder builder) {
        GeocodingProperties props = new GeocodingProperties();
        props.getProvider().setBaseUrl(baseUrl());
        props.getProvider().setConnectTimeout(Duration.ofSeconds(1));
        props.getProvider().setReadTimeout(Duration.ofSeconds(2));
        return new NominatimGeocodingProvider(builder, props);
    }

    private String baseUrl() {
        return "http://localhost:" + server.getAddress().getPort();
    }

    @Test
    void mapsResultUsingNameAsPrimaryAndCityDistrictPlusCityAsSecondary() {
        responseBody = """
                [{"place_id":123,"name":"Konak Pier",
                  "display_name":"Konak Pier, Konak, İzmir, Türkiye",
                  "lat":"38.42","lon":"27.14",
                  "address":{"city_district":"Konak","city":"İzmir"}}]
                """;

        List<GeocodeResult> results = provider().search("Konak Pier", 5, null);

        assertThat(results).hasSize(1);
        GeocodeResult result = results.get(0);
        assertThat(result.id()).isEqualTo("123");
        assertThat(result.primary()).isEqualTo("Konak Pier");
        assertThat(result.secondary()).isEqualTo("Konak, İzmir");
        assertThat(result.displayName()).isEqualTo("Konak Pier, Konak, İzmir, Türkiye");
        assertThat(result.lat()).isEqualTo(38.42);
        assertThat(result.lng()).isEqualTo(27.14);
    }

    @Test
    void keepsTheProvinceOfAPlaceInATownApartFromTheSecondaryLabel() {
        responseBody = """
                [{"place_id":77,"name":"Çeşme Kalesi",
                  "display_name":"Çeşme Kalesi, Çeşme, İzmir, Ege Bölgesi, Türkiye",
                  "lat":"38.32","lon":"26.30",
                  "address":{"town":"Çeşme","province":"İzmir","state":"Ege Bölgesi"}}]
                """;

        GeocodeResult result = provider().search("Cesme Kalesi", 5, null).get(0);

        assertThat(result.secondary()).isEqualTo("Çeşme");
        assertThat(result.province()).isEqualTo("İzmir");
    }

    @Test
    void aPlaceWithoutAProvinceHasNone() {
        responseBody = """
                [{"place_id":78,"name":"Somewhere","display_name":"Somewhere",
                  "lat":"38.32","lon":"26.30","address":{"town":"Çeşme"}}]
                """;

        assertThat(provider().search("Somewhere", 5, null).get(0).province()).isNull();
    }

    @Test
    void fallsBackToRoadAsPrimaryWhenNameIsAbsent() {
        responseBody = """
                [{"place_id":5,"display_name":"Atatürk Caddesi, Bornova, İzmir",
                  "lat":"38.46","lon":"27.21",
                  "address":{"road":"Atatürk Caddesi","city_district":"Bornova","city":"İzmir"}}]
                """;

        List<GeocodeResult> results = provider().search("Ataturk", 5, null);

        assertThat(results).hasSize(1);
        assertThat(results.get(0).primary()).isEqualTo("Atatürk Caddesi");
        assertThat(results.get(0).secondary()).isEqualTo("Bornova, İzmir");
    }

    /** As answered for "akasya avm": the shopping centre's name stands where a house number would. */
    @Test
    void aPlaceWithoutANameIsCalledByTheFirstPartOfItsAddress() {
        responseBody = """
                [{"place_id":11,"category":"highway","type":"corridor","name":"",
                  "display_name":"Akasya AVM, Çeçen Sokağı, Acıbadem Mahallesi, Üsküdar, İstanbul, Türkiye",
                  "lat":"41.0006","lon":"29.0549",
                  "address":{"house_number":"Akasya AVM","road":"Çeçen Sokağı","suburb":"Acıbadem Mahallesi",
                             "city":"Üsküdar","province":"İstanbul"}}]
                """;

        assertThat(provider().search("akasya avm", 5, null).get(0).primary()).isEqualTo("Akasya AVM");
    }

    /** As answered for "Bağdat Caddesi 250": a number alone names nothing. */
    @ParameterizedTest
    @CsvSource({
            "250, Bağdat Caddesi 250",
            "12/B, Bağdat Caddesi 12/B",
            "No:5, Bağdat Caddesi No:5",
            "A, Bağdat Caddesi A"
    })
    void aHouseWithoutANameIsCalledByItsStreetAndNumber(String number, String expected) {
        responseBody = """
                [{"place_id":12,"category":"building","type":"yes","name":"",
                  "display_name":"%1$s, Bağdat Caddesi, Caddebostan Mahallesi, Kadıköy, İstanbul, Türkiye",
                  "lat":"40.9676","lon":"29.0607",
                  "address":{"house_number":"%1$s","road":"Bağdat Caddesi","city":"Kadıköy","province":"İstanbul"}}]
                """.formatted(number);

        GeocodeResult result = provider().search("Bağdat Caddesi 250", 5, null).get(0);

        assertThat(result.primary()).isEqualTo(expected);
        assertThat(result.displayName()).startsWith(number + ", Bağdat Caddesi, Caddebostan Mahallesi");
    }

    /** As answered for "Göztepe Parkı" in İstanbul, where sixteen pieces of one metro line came before the park. */
    @Test
    void piecesOfARailwayLineAreLeftOutAndDoNotTakeThePlacesOfWhatFollowsThem() {
        String piece = item(1, "railway", "subway", "M12 60.Yıl Parkı - Kazım Karabekir Metro Hattı", "İstanbul");
        responseBody = "[" + (piece + ",").repeat(16)
                + item(2, "railway", "proposed", "M Taksim - Okmeydanı Metro Hattı", "İstanbul") + ","
                + item(3, "railway", "station", "60.Yıl Parkı", "İstanbul") + ","
                + item(4, "leisure", "park", "Göztepe 60. Yıl Parkı", "İstanbul") + ","
                + item(5, "leisure", "park", "Özgürlük Parkı", "İstanbul") + "]";

        List<GeocodeResult> results = provider().search("Göztepe Parkı", 2, null);

        assertThat(results).extracting(GeocodeResult::primary)
                .containsExactly("60.Yıl Parkı", "Göztepe 60. Yıl Parkı");
        assertThat(params(recordedQuery.get())).containsEntry("limit", "40");
    }

    @ParameterizedTest
    @ValueSource(strings = {
            "station", "halt", "stop", "platform", "tram_stop", "subway_entrance", "train_station_entrance"})
    void placesWhereTrainsStopStay(String type) {
        responseBody = "[" + item(1, "railway", type, "Levent", "İstanbul") + "]";

        assertThat(provider().search("Levent metro", 5, null)).hasSize(1);
    }

    /**
     * As answered for "Çeşme" near İzmir: two bus stops of that name came before the town. The apps list near places
     * first, so the stops would stand above the town again if they came after it.
     */
    @ParameterizedTest
    @CsvSource({"highway, bus_stop", "amenity, fountain", "amenity, drinking_water"})
    void aTownTakesThePlaceOfStopsAndFountainsOfItsNameInItsProvince(String category, String type) {
        responseBody = "[" + item(1, category, type, "Çeşme", "İzmir") + ","
                + item(2, category, type, "ÇEŞME", "İzmir") + ","
                + item(3, "boundary", "administrative", "Çeşme", "İzmir") + ","
                + item(4, "place", "village", "Çeşmeköy", "Aydın") + "]";

        assertThat(provider().search("Çeşme", 5, null)).extracting(GeocodeResult::id).containsExactly("3", "4");
    }

    @Test
    void stopsAndFountainsOfAnotherNameOrProvinceComeAfterEverythingElse() {
        responseBody = "[" + item(1, "highway", "bus_stop", "Karşıköy", "İzmir") + ","
                + item(2, "amenity", "fountain", "Karşıköy Çeşmesi", "Bolu") + ","
                + item(3, "place", "village", "Karşıköy", "Bolu") + ","
                + item(4, "amenity", "cafe", "Karşıköy Kahvesi", "Bolu") + "]";

        assertThat(provider().search("Karşıköy", 5, null)).extracting(GeocodeResult::id)
                .containsExactly("3", "4", "1", "2");
    }

    private static String item(int id, String category, String type, String name, String province) {
        return """
                {"place_id":%d,"category":"%s","type":"%s","name":"%s","display_name":"%s, %s, Türkiye",
                 "lat":"38.4","lon":"27.1","address":{"province":"%s"}}
                """.formatted(id, category, type, name, name, province, province);
    }

    @Test
    void skipsItemsWithNonNumericCoordinates() {
        responseBody = """
                [{"place_id":1,"display_name":"Bad","lat":"not-a-number","lon":"27.0"},
                 {"place_id":2,"name":"Good","display_name":"Good","lat":"38.0","lon":"27.0"}]
                """;

        List<GeocodeResult> results = provider().search("mix", 5, null);

        assertThat(results).hasSize(1);
        assertThat(results.get(0).id()).isEqualTo("2");
    }

    @Test
    void emptyProviderResponseYieldsEmptyList() {
        responseBody = "[]";
        assertThat(provider().search("nothing", 5, null)).isEmpty();
    }

    @Test
    void sendsDescriptiveUserAgentAndExpectedQueryParams() {
        responseBody = "[]";

        provider().search("Konak Pier", 7, null);

        assertThat(recordedUserAgent.get()).contains("Parkio");
        String query = recordedQuery.get();
        assertThat(query).contains("format=jsonv2");
        assertThat(query).contains("addressdetails=1");
        // The most it gives: some of it may be left out before the answer is cut to the seven that were asked for.
        assertThat(query).contains("limit=40");
        assertThat(query).contains("countrycodes=tr");
        assertThat(query).contains("accept-language=tr");
        // No near point: the provider searches the whole country with no area preference.
        assertThat(query).doesNotContain("viewbox").doesNotContain("bounded");
    }

    @Test
    void searchTextIsSentAsOneEncodedValueEvenWhenItHoldsQueryCharacters() {
        responseBody = "[]";

        provider().search("Fish & Chips + Çay", 5, null);

        // An unencoded "&" would cut the search text short and add a stray parameter.
        assertThat(recordedRawQuery.get()).contains("q=Fish%20%26%20Chips%20%2B%20%C3%87ay&");
    }

    /**
     * Metrics and traces get the path only (#811). The query holds the user's search text and,
     * with a near point, the area of the map they are looking at; Spring's default convention
     * would put all of it in the {@code uri} tag of {@code http.client.requests} and in the span's
     * {@code http.url}.
     */
    @Test
    void tracesAndMetricsRecordThePathButNotTheSearchTextOrTheNearPoint() {
        responseBody = "[]";
        List<Observation.Context> stopped = new CopyOnWriteArrayList<>();
        ObservationRegistry registry = ObservationRegistry.create();
        registry.observationConfig().observationHandler(new ObservationHandler<>() {
            @Override
            public boolean supportsContext(Observation.Context context) {
                return true;
            }

            @Override
            public void onStop(Observation.Context context) {
                stopped.add(context);
            }
        });
        // As Spring Boot configures the injected builder: a registry and the default convention.
        RestClient.Builder builder = Jackson2RestClientBuilder.builder()
                .observationRegistry(registry)
                .observationConvention(new DefaultClientRequestObservationConvention());

        provider(builder).search("Konak Pier", 10, new GeocodeNear(38.4, 27.1));

        assertThat(stopped).hasSize(1);
        Observation.Context context = stopped.get(0);
        assertThat(context.getName()).isEqualTo("http.client.requests");
        assertThat(context.getLowCardinalityKeyValue("uri").getValue()).isEqualTo("/search");
        assertThat(context.getHighCardinalityKeyValue("http.url").getValue()).isEqualTo(baseUrl() + "/search");
        for (KeyValue keyValue : context.getAllKeyValues()) {
            assertThat(keyValue.getValue())
                    .as(keyValue.getKey())
                    .doesNotContain("?")
                    .doesNotContain("Konak")
                    .doesNotContain("viewbox");
        }
    }

    // --- near point (#811) ---

    @Test
    void nearPointBecomesAViewboxOfAbout50KmThatTheProviderPrefersButDoesNotRestrictTo() {
        responseBody = "[]";

        provider().search("Konak Pier", 10, new GeocodeNear(38.42, 27.14));

        Map<String, String> params = params(recordedQuery.get());
        // Prefer, do not restrict: places outside the box are still returned.
        assertThat(params).containsEntry("bounded", "0");
        // The country and language settings still apply.
        assertThat(params).containsEntry("countrycodes", "tr").containsEntry("accept-language", "tr");

        // Nominatim's order: left (west), top (north), right (east), bottom (south).
        double[] box = viewbox(params);
        double west = box[0];
        double north = box[1];
        double east = box[2];
        double south = box[3];
        assertThat(west).isLessThan(27.14);
        assertThat(east).isGreaterThan(27.14);
        assertThat(south).isLessThan(38.42);
        assertThat(north).isGreaterThan(38.42);
        // About 50 km from the point to each edge.
        assertThat(kmBetween(38.42, 27.14, north, 27.14)).isCloseTo(50.0, within(1.0));
        assertThat(kmBetween(38.42, 27.14, south, 27.14)).isCloseTo(50.0, within(1.0));
        assertThat(kmBetween(38.42, 27.14, 38.42, east)).isCloseTo(50.0, within(1.0));
        assertThat(kmBetween(38.42, 27.14, 38.42, west)).isCloseTo(50.0, within(1.0));
    }

    @Test
    void viewboxWritesDecimalsWithADotUnderATurkishDefaultLocale() {
        responseBody = "[]";
        Locale previous = Locale.getDefault();
        Locale.setDefault(Locale.forLanguageTag("tr-TR"));
        try {
            provider().search("Kızılay", 5, new GeocodeNear(39.92, 32.85));
        } finally {
            Locale.setDefault(previous);
        }

        String viewbox = params(recordedQuery.get()).get("viewbox");
        assertThat(viewbox).matches("-?\\d+\\.\\d+,-?\\d+\\.\\d+,-?\\d+\\.\\d+,-?\\d+\\.\\d+");
    }

    @Test
    void viewboxStaysWithinValidCoordinatesAtTheEdgesOfTheMap() {
        responseBody = "[]";

        provider().search("Edge", 5, new GeocodeNear(90.0, 180.0));

        double[] box = viewbox(params(recordedQuery.get()));
        for (int i = 0; i < 4; i += 2) {
            assertThat(box[i]).isBetween(-180.0, 180.0);
            assertThat(box[i + 1]).isBetween(-90.0, 90.0);
        }
    }

    private static Map<String, String> params(String query) {
        Map<String, String> params = new LinkedHashMap<>();
        for (String pair : query.split("&")) {
            int eq = pair.indexOf('=');
            params.put(pair.substring(0, eq), pair.substring(eq + 1));
        }
        return params;
    }

    private static double[] viewbox(Map<String, String> params) {
        String raw = params.get("viewbox");
        assertThat(raw).as("viewbox").isNotNull();
        String[] parts = raw.split(",");
        assertThat(parts).hasSize(4);
        double[] box = new double[4];
        for (int i = 0; i < 4; i++) {
            box[i] = Double.parseDouble(parts[i]);
        }
        return box;
    }

    /** Great-circle distance (haversine), in km. */
    private static double kmBetween(double lat1, double lng1, double lat2, double lng2) {
        double dLat = Math.toRadians(lat2 - lat1);
        double dLng = Math.toRadians(lng2 - lng1);
        double a = Math.sin(dLat / 2) * Math.sin(dLat / 2)
                + Math.cos(Math.toRadians(lat1)) * Math.cos(Math.toRadians(lat2))
                * Math.sin(dLng / 2) * Math.sin(dLng / 2);
        return 2 * 6371.0088 * Math.asin(Math.sqrt(a));
    }
}
