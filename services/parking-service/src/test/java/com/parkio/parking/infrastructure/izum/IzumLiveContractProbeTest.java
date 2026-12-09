package com.parkio.parking.infrastructure.izum;

import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.parking.externalsource.schema.SchemaFingerprint;
import com.parkio.parking.infrastructure.client.IzumParkingClient;
import com.parkio.parking.infrastructure.client.Jackson2RestClientBuilder;
import com.parkio.parking.infrastructure.config.MunicipalSourceProperties;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.time.Instant;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;

/**
 * Opt-in live contract probe against the official IZUM Open API.
 *
 * <p>The probe fetches through the production client with the production defaults: the official URL,
 * a 2 s connect timeout, a 27 s read timeout, a 30 s whole-response bound and two retries. The feed's
 * first byte took 11.6-24.9 s on 2026-11-23 (#523), so the 5 s request timeout the probe used before
 * failed against the real feed (#615). A probe against a feed that does not answer takes about 87 s.
 *
 * <p>Disabled unless {@code PARKIO_IZUM_LIVE_PROBE=true}. Never part of default CI.
 */
@Tag("live-municipal")
class IzumLiveContractProbeTest {

    @Test
    void officialEndpointReturnsJsonArrayWithRequiredKeys() {
        JsonNode feed = liveFeed();

        assertThat(feed.isArray()).as("the feed is a JSON array").isTrue();
        assertThat(feed.size()).as("records in the feed").isPositive();
        assertThat(SchemaFingerprint.fromArray(feed).fields()).contains("ufid", "lat", "lng", "occupancy");
    }

    /**
     * Run it before releasing a stricter record check: one record the adapter rejects makes every run
     * PARTIAL_SUCCESS and stops the removal of facilities that left the feed.
     */
    @Test
    void everyRecordOfTheOfficialFeedIsAccepted() {
        JsonNode feed = liveFeed();
        ObjectMapper mapper = new ObjectMapper();
        SimpleMeterRegistry registry = new SimpleMeterRegistry();
        IzumMunicipalParkingAdapter adapter = new IzumMunicipalParkingAdapter(
                null, mapper, new IzumRecordValidator(), new IzumNormalizer(mapper),
                new IzumStatusObserver(registry), new IzumRejectedRecordObserver(registry));

        // The occupancy pass names each rejected record and its reasons in the log.
        assertThat(adapter.normalizeOccupancy(feed, Instant.now())).as("accepted records").hasSize(feed.size());
    }

    private static JsonNode liveFeed() {
        assumeTrue("true".equalsIgnoreCase(System.getenv("PARKIO_IZUM_LIVE_PROBE")),
                "Set PARKIO_IZUM_LIVE_PROBE=true to run live IZUM probe");
        MunicipalSourceProperties properties = new MunicipalSourceProperties();
        properties.getIzum().setUserAgent("ParkioParkingServiceLiveProbe/1.0");
        return new IzumParkingClient(Jackson2RestClientBuilder.builder(), properties).fetch();
    }
}
