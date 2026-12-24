package com.parkio.parking.infrastructure.persistence.municipal;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doAnswer;

import com.parkio.parking.application.LinkReviewApplicationService;
import com.parkio.parking.application.MunicipalFacilityIngestWriter;
import com.parkio.parking.application.port.MunicipalDataSourceRepository;
import com.parkio.parking.application.port.MunicipalFacilityRepository;
import com.parkio.parking.application.port.MunicipalSourceLinkRepository;
import com.parkio.parking.application.port.MunicipalSourceSyncRunRepository;
import com.parkio.parking.application.port.RegistryPersistencePort;
import com.parkio.parking.externalsource.MunicipalAccessClassification;
import com.parkio.parking.externalsource.MunicipalFacilityType;
import com.parkio.parking.externalsource.MunicipalOccupancyFreshness;
import com.parkio.parking.externalsource.MunicipalTimestampProvenance;
import com.parkio.parking.externalsource.NormalizedMunicipalFacility;
import com.parkio.parking.externalsource.NormalizedMunicipalOccupancy;
import com.parkio.parking.infrastructure.izum.IzumMunicipalParkingAdapter;
import com.parkio.parking.infrastructure.osm.OsmGeofabrikSourceKeys;
import com.parkio.parking.testsupport.PostgisTestImages;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

/**
 * A reviewer accepts a link candidate while the sync of one of its records is writing that record, in either order.
 * Both must complete, the record's link must end on the chosen facility with the other one superseded, and the sync
 * must not add a facility of its own. A reopen takes the links in the same order. Also what a sync writes to a car
 * park that several sources are linked to, and which decisions an accepted pair still takes.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest
class LinkReviewIngestRacePostgresIT {

    private static final String SYNCED_RECORD = "izum-race-1";
    private static final String CHOSEN_RECORD = "osm-race-1";
    private static final String ACCEPTED_FIRST_SYNCED = "izum-race-2";
    private static final String ACCEPTED_FIRST_CHOSEN = "osm-race-2";
    private static final String REOPENED_SYNCED = "izum-race-3";
    private static final String REOPENED_CHOSEN = "osm-race-3";
    private static final String UNCHANGED_SYNCED = "izum-race-4";
    private static final String UNCHANGED_CHOSEN = "osm-race-4";

    @Container
    static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>(PostgisTestImages.dockerImageName())
            .withDatabaseName("parkio_link_review_race_it")
            .withUsername("parkio")
            .withPassword("parkio");

    @Autowired MunicipalFacilityIngestWriter ingestWriter;
    @Autowired LinkReviewApplicationService review;
    @Autowired MunicipalDataSourceRepository sources;
    @Autowired MunicipalFacilityRepository facilities;
    @Autowired MunicipalSourceSyncRunRepository runs;
    @Autowired JdbcTemplate jdbc;
    @MockitoSpyBean MunicipalSourceLinkRepository links;
    @MockitoSpyBean RegistryPersistencePort persistence;

    @DynamicPropertySource
    static void properties(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        registry.add("spring.datasource.username", POSTGRES::getUsername);
        registry.add("spring.datasource.password", POSTGRES::getPassword);
        registry.add("spring.datasource.driver-class-name", POSTGRES::getDriverClassName);
        registry.add("spring.jpa.hibernate.ddl-auto", () -> "validate");
        registry.add("spring.flyway.enabled", () -> "true");
        registry.add("parkio.kafka.provision-topics", () -> "false");
        registry.add("parkio.kafka.relay.enabled", () -> "false");
        registry.add("parkio.kafka.moderation-consumer.enabled", () -> "false");
        registry.add("parkio.kafka.ai-validation-consumer.enabled", () -> "false");
        registry.add("parkio.lifecycle.parking-expiry.enabled", () -> "false");
        registry.add("parkio.lifecycle.moderation-timeout.enabled", () -> "false");
        registry.add("parkio.lifecycle.retention.outbox-enabled", () -> "false");
        registry.add("parkio.lifecycle.retention.inbox-enabled", () -> "false");
        registry.add("parkio.municipal.enabled", () -> "true");
        registry.add("parkio.municipal.registry.review-api-enabled", () -> "true");
        registry.add("parkio.municipal.registry.reviewed-linking-enabled", () -> "true");
    }

    @Test
    @Timeout(value = 90, unit = TimeUnit.SECONDS)
    void anAcceptDuringTheSyncOfOneOfItsRecordsKeepsTheLinkOnTheChosenFacility() throws Exception {
        UUID izumSource = sources.requireBySourceKey(IzumMunicipalParkingAdapter.SOURCE_KEY).id();
        UUID osmSource = sources.requireBySourceKey(OsmGeofabrikSourceKeys.SOURCE_KEY).id();
        UUID synced = seed(izumSource, record(SYNCED_RECORD, "Race Otopark", "hash-1"));
        UUID chosen = seed(osmSource, record(CHOSEN_RECORD, "Race Otopark", "hash-osm"));
        UUID candidate = candidate(synced, SYNCED_RECORD, chosen, CHOSEN_RECORD);

        AtomicBoolean armed = new AtomicBoolean(true);
        CountDownLatch ingestPaused = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        doAnswer(invocation -> {
            NormalizedMunicipalFacility facility = invocation.getArgument(2);
            if (SYNCED_RECORD.equals(facility.externalId()) && armed.getAndSet(false)) {
                ingestPaused.countDown();
                assertThat(release.await(30, TimeUnit.SECONDS)).isTrue();
            }
            return invocation.callRealMethod();
        }).when(links).upsert(any(), any(), any(), any());

        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            Future<?> ingest = pool.submit(() -> ingestWriter.persistLiveAdapterFacility(
                    izumSource, null, IzumMunicipalParkingAdapter.SOURCE_KEY,
                    record(SYNCED_RECORD, "Race Otopark Updated", "hash-2"), null, Instant.now()));
            assertThat(ingestPaused.await(30, TimeUnit.SECONDS)).isTrue();

            Future<?> accept = pool.submit(() -> review.accept(candidate, 0L, chosen, "reviewer"));
            awaitASessionWaitingOnALock("the accept never waited on the sync's locks");
            release.countDown();

            ingest.get(30, TimeUnit.SECONDS);
            accept.get(30, TimeUnit.SECONDS);
        } finally {
            release.countDown();
            pool.shutdownNow();
        }

        assertThat(jdbc.queryForObject("SELECT facility_id FROM municipal_facility_source_links "
                + "WHERE source_id=? AND external_id=?", UUID.class, izumSource, SYNCED_RECORD)).isEqualTo(chosen);
        assertThat(jdbc.queryForMap("SELECT lifecycle_state, active FROM municipal_parking_facilities WHERE id=?",
                synced)).containsEntry("lifecycle_state", "SUPERSEDED").containsEntry("active", false);
        assertThat(jdbc.queryForObject("SELECT review_state FROM municipal_link_candidates WHERE id=?",
                String.class, candidate)).isEqualTo("ACCEPTED");
    }

    @Test
    @Timeout(value = 90, unit = TimeUnit.SECONDS)
    void aSyncThatWaitsForAnAcceptFollowsTheLinkWithoutANewFacility() throws Exception {
        UUID izumSource = sources.requireBySourceKey(IzumMunicipalParkingAdapter.SOURCE_KEY).id();
        UUID osmSource = sources.requireBySourceKey(OsmGeofabrikSourceKeys.SOURCE_KEY).id();
        UUID synced = seed(izumSource, record(ACCEPTED_FIRST_SYNCED, "Race Otopark", "hash-1"));
        UUID chosen = seed(osmSource, record(ACCEPTED_FIRST_CHOSEN, "Race Otopark", "hash-osm"));
        UUID candidate = candidate(synced, ACCEPTED_FIRST_SYNCED, chosen, ACCEPTED_FIRST_CHOSEN);
        int facilitiesBefore = facilityCount();

        AtomicBoolean armed = new AtomicBoolean(true);
        CountDownLatch acceptHoldsLinks = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        doAnswer(invocation -> {
            Object result = invocation.callRealMethod();
            if (armed.getAndSet(false)) {
                acceptHoldsLinks.countDown();
                assertThat(release.await(30, TimeUnit.SECONDS)).isTrue();
            }
            return result;
        }).when(persistence).attachSourceLinksAndSupersede(any(), any(), any(), any());

        ExecutorService pool = Executors.newFixedThreadPool(2);
        MunicipalFacilityIngestWriter.FacilityPersistResult persisted;
        try {
            Future<?> accept = pool.submit(() -> review.accept(candidate, 0L, chosen, "reviewer"));
            assertThat(acceptHoldsLinks.await(30, TimeUnit.SECONDS)).isTrue();

            Future<MunicipalFacilityIngestWriter.FacilityPersistResult> ingest = pool.submit(() ->
                    ingestWriter.persistLiveAdapterFacility(izumSource, null, IzumMunicipalParkingAdapter.SOURCE_KEY,
                            record(ACCEPTED_FIRST_SYNCED, "Race Otopark Updated", "hash-2"), null, Instant.now()));
            awaitASessionWaitingOnALock("the sync never waited on the accept's locks");
            release.countDown();

            accept.get(30, TimeUnit.SECONDS);
            persisted = ingest.get(30, TimeUnit.SECONDS);
        } finally {
            release.countDown();
            pool.shutdownNow();
        }

        assertThat(jdbc.queryForObject("SELECT facility_id FROM municipal_facility_source_links "
                + "WHERE source_id=? AND external_id=?", UUID.class, izumSource, ACCEPTED_FIRST_SYNCED))
                .isEqualTo(chosen);
        assertThat(persisted.facilityId()).isEqualTo(chosen);
        assertThat(persisted.inserted()).as("the waiting sync inserted a facility of its own").isFalse();
        assertThat(facilityCount()).isEqualTo(facilitiesBefore);
    }

    /** The records whose car park shows their values already are written together, under the same locks. */
    @Test
    @Timeout(value = 90, unit = TimeUnit.SECONDS)
    void aRunThatWaitsForAnAcceptStoresTheReadingOfAnUnchangedRecordUnderTheChosenFacility() throws Exception {
        UUID izumSource = sources.requireBySourceKey(IzumMunicipalParkingAdapter.SOURCE_KEY).id();
        UUID osmSource = sources.requireBySourceKey(OsmGeofabrikSourceKeys.SOURCE_KEY).id();
        NormalizedMunicipalFacility unchanged = record(UNCHANGED_SYNCED, "Race Otopark", "hash-1");
        UUID synced = seed(izumSource, unchanged);
        UUID chosen = seed(osmSource, record(UNCHANGED_CHOSEN, "Race Otopark", "hash-osm"));
        UUID candidate = candidate(synced, UNCHANGED_SYNCED, chosen, UNCHANGED_CHOSEN);
        Instant now = Instant.now();
        UUID run = runs.tryStart(izumSource, "race", now).orElseThrow();
        NormalizedMunicipalOccupancy reading = new NormalizedMunicipalOccupancy(UNCHANGED_SYNCED, null, now,
                MunicipalTimestampProvenance.FETCH, 100, 40, 60, MunicipalOccupancyFreshness.LIVE, "hash-1");

        AtomicBoolean armed = new AtomicBoolean(true);
        CountDownLatch acceptHoldsLinks = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        doAnswer(invocation -> {
            Object result = invocation.callRealMethod();
            if (armed.getAndSet(false)) {
                acceptHoldsLinks.countDown();
                assertThat(release.await(30, TimeUnit.SECONDS)).isTrue();
            }
            return result;
        }).when(persistence).attachSourceLinksAndSupersede(any(), any(), any(), any());

        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            Future<?> accept = pool.submit(() -> review.accept(candidate, 0L, chosen, "reviewer"));
            assertThat(acceptHoldsLinks.await(30, TimeUnit.SECONDS)).isTrue();

            Future<Map<String, MunicipalFacilityIngestWriter.FacilityPersistResult>> ingest = pool.submit(() ->
                    ingestWriter.persistUnchangedFacilities(izumSource, run, IzumMunicipalParkingAdapter.SOURCE_KEY,
                            List.of(unchanged), Map.of(UNCHANGED_SYNCED, reading), now));
            awaitASessionWaitingOnALock("the run never waited on the accept's locks");
            release.countDown();

            accept.get(30, TimeUnit.SECONDS);
            assertThat(ingest.get(30, TimeUnit.SECONDS)).containsExactly(Map.entry(UNCHANGED_SYNCED,
                    new MunicipalFacilityIngestWriter.FacilityPersistResult(chosen, false, false, true)));
        } finally {
            release.countDown();
            pool.shutdownNow();
        }

        assertThat(jdbc.queryForList("SELECT facility_id FROM municipal_occupancy_snapshots WHERE sync_run_id=?",
                UUID.class, run)).containsExactly(chosen);
        assertThat(linkedFacility(izumSource, UNCHANGED_SYNCED)).isEqualTo(chosen);
    }

    /** The run takes the links of its records in id order too: see the reopen below. */
    @Test
    @Timeout(value = 90, unit = TimeUnit.SECONDS)
    void aRunThatWaitsForOneLinkDoesNotHoldOneBehindIt() throws Exception {
        UUID izumSource = sources.requireBySourceKey(IzumMunicipalParkingAdapter.SOURCE_KEY).id();
        List<NormalizedMunicipalFacility> feed = List.of(
                record("izum-order-1", "Order Otopark 1", "hash-1"), record("izum-order-2", "Order Otopark 2", "hash-2"));
        feed.forEach(facility -> seed(izumSource, facility));
        // The record that is stored first gets the higher id.
        setLinkId(izumSource, "izum-order-1", "ffffffff-0000-4000-8000-000000000005");
        setLinkId(izumSource, "izum-order-2", "00000000-0000-4000-8000-000000000005");

        ExecutorService pool = Executors.newSingleThreadExecutor();
        try (Connection other = POSTGRES.createConnection("")) {
            other.setAutoCommit(false);
            lockLink(other, izumSource, "izum-order-2", "FOR UPDATE");
            Future<Map<String, MunicipalFacilityIngestWriter.FacilityPersistResult>> ingest = pool.submit(() ->
                    ingestWriter.persistUnchangedFacilities(izumSource, null, IzumMunicipalParkingAdapter.SOURCE_KEY,
                            feed, Map.of(), Instant.now()));
            awaitASessionWaitingOnALock("the run never waited on the held link");

            assertThatCode(() -> lockLink(other, izumSource, "izum-order-1", "FOR UPDATE NOWAIT"))
                    .as("the waiting run holds the other link")
                    .doesNotThrowAnyException();

            other.commit();
            assertThat(ingest.get(30, TimeUnit.SECONDS)).containsOnlyKeys("izum-order-1", "izum-order-2");
        } finally {
            pool.shutdownNow();
        }
    }

    /**
     * A reopen takes both links in id order before it moves them, as an accept does. While it waits for the first
     * one it must hold neither: a session that holds that link and wants the other one would wait for the reopen,
     * and the reopen for it.
     */
    @Test
    @Timeout(value = 90, unit = TimeUnit.SECONDS)
    void aReopenThatWaitsForOneLinkDoesNotHoldTheOther() throws Exception {
        UUID izumSource = sources.requireBySourceKey(IzumMunicipalParkingAdapter.SOURCE_KEY).id();
        UUID osmSource = sources.requireBySourceKey(OsmGeofabrikSourceKeys.SOURCE_KEY).id();
        UUID synced = seed(izumSource, record(REOPENED_SYNCED, "Race Otopark", "hash-1"));
        UUID chosen = seed(osmSource, record(REOPENED_CHOSEN, "Race Otopark", "hash-osm"));
        UUID candidate = candidate(synced, REOPENED_SYNCED, chosen, REOPENED_CHOSEN);
        long acceptedVersion = review.accept(candidate, 0L, chosen, "reviewer").version();
        // The reopen moves the candidate's first link (the synced one) first, so that one gets the higher id.
        setLinkId(izumSource, REOPENED_SYNCED, "ffffffff-0000-4000-8000-000000000003");
        setLinkId(osmSource, REOPENED_CHOSEN, "00000000-0000-4000-8000-000000000003");

        ExecutorService pool = Executors.newSingleThreadExecutor();
        try (Connection other = POSTGRES.createConnection("")) {
            other.setAutoCommit(false);
            lockLink(other, osmSource, REOPENED_CHOSEN, "FOR UPDATE");
            Future<?> reopen =
                    pool.submit(() -> review.reopen(candidate, acceptedVersion, "not the same place", "reviewer"));
            awaitASessionWaitingOnALock("the reopen never waited on the held link");

            assertThatCode(() -> lockLink(other, izumSource, REOPENED_SYNCED, "FOR UPDATE NOWAIT"))
                    .as("the waiting reopen holds the other link")
                    .doesNotThrowAnyException();

            other.commit();
            reopen.get(30, TimeUnit.SECONDS);
        } finally {
            pool.shutdownNow();
        }

        assertThat(linkedFacility(izumSource, REOPENED_SYNCED)).isEqualTo(synced);
        assertThat(linkedFacility(osmSource, REOPENED_CHOSEN)).isEqualTo(chosen);
        assertThat(jdbc.queryForMap("SELECT lifecycle_state, active FROM municipal_parking_facilities WHERE id=?",
                synced)).containsEntry("lifecycle_state", "ACTIVE").containsEntry("active", true);
        assertThat(jdbc.queryForObject("SELECT review_state FROM municipal_link_candidates WHERE id=?",
                String.class, candidate)).isEqualTo("REOPENED");
    }

    @Test
    void anAcceptedPairStaysAsItIsUntilItIsReopened() {
        UUID izumSource = sources.requireBySourceKey(IzumMunicipalParkingAdapter.SOURCE_KEY).id();
        UUID osmSource = sources.requireBySourceKey(OsmGeofabrikSourceKeys.SOURCE_KEY).id();
        UUID kept = seed(izumSource, record("izum-decided", "Decided Otopark", "hash-1"));
        UUID merged = seed(osmSource, record("osm-decided", "Decided Otopark", "hash-osm"));
        UUID candidate = candidate(kept, "izum-decided", merged, "osm-decided");
        long version = review.accept(candidate, 0L, kept, "reviewer").version();

        assertThatThrownBy(() -> review.reject(candidate, version, "wrong accept", "reviewer"))
                .isInstanceOf(IllegalStateException.class);
        assertThatThrownBy(() -> review.accept(candidate, version, merged, "reviewer"))
                .isInstanceOf(IllegalStateException.class);
        assertThat(jdbc.queryForMap("SELECT lifecycle_state, active FROM municipal_parking_facilities WHERE id=?",
                kept)).containsEntry("lifecycle_state", "ACTIVE").containsEntry("active", true);
        assertThat(linkedFacility(osmSource, "osm-decided")).isEqualTo(kept);

        long reopened = review.reopen(candidate, version, "wrong accept", "reviewer").version();
        review.reject(candidate, reopened, "not the same place", "reviewer");
        assertThat(linkedFacility(osmSource, "osm-decided")).isEqualTo(merged);
        assertThat(jdbc.queryForMap("SELECT lifecycle_state, active FROM municipal_parking_facilities WHERE id=?",
                merged)).containsEntry("lifecycle_state", "ACTIVE").containsEntry("active", true);
    }

    /** A changed name or position stores a second candidate for the same two car parks. */
    @Test
    void anotherCandidateOfAMergedPairCannotHideBothCarParks() {
        UUID izumSource = sources.requireBySourceKey(IzumMunicipalParkingAdapter.SOURCE_KEY).id();
        UUID osmSource = sources.requireBySourceKey(OsmGeofabrikSourceKeys.SOURCE_KEY).id();
        UUID kept = seed(izumSource, record("izum-twice", "Twice Otopark", "hash-1"));
        UUID merged = seed(osmSource, record("osm-twice", "Twice Otopark", "hash-osm"));
        UUID first = candidate(kept, "izum-twice", merged, "osm-twice");
        jdbc.update("UPDATE municipal_link_candidates SET source_version_a='v0' WHERE id=?", first);
        UUID second = candidate(kept, "izum-twice", merged, "osm-twice");
        review.accept(first, 0L, kept, "reviewer");

        assertThatThrownBy(() -> review.accept(second, 0L, merged, "reviewer"))
                .isInstanceOf(IllegalStateException.class).hasMessageContaining("merged by another candidate");

        assertThat(jdbc.queryForMap("SELECT lifecycle_state, active FROM municipal_parking_facilities WHERE id=?",
                kept)).containsEntry("lifecycle_state", "ACTIVE").containsEntry("active", true);
        assertThat(jdbc.queryForObject("SELECT review_state FROM municipal_link_candidates WHERE id=?",
                String.class, second)).isEqualTo("PENDING");
        assertThat(jdbc.queryForObject("SELECT count(*) FROM municipal_link_review_audit WHERE candidate_id=?",
                Integer.class, second)).isZero();
    }

    @Test
    void anOsmImportDoesNotWriteOverTheMunicipalValuesOfALinkedCarPark() {
        UUID izumSource = sources.requireBySourceKey(IzumMunicipalParkingAdapter.SOURCE_KEY).id();
        UUID osmSource = sources.requireBySourceKey(OsmGeofabrikSourceKeys.SOURCE_KEY).id();
        NormalizedMunicipalFacility izum = new NormalizedMunicipalFacility(
                "izum-kept", "Izmir Belediyesi", MunicipalFacilityType.OFF_STREET, "Kept Otopark", "Ataturk Cd. 1",
                38.4237, 27.1428, 100, MunicipalAccessClassification.PUBLIC, Map.of(), "hash-1");
        UUID kept = ingestWriter.persistLiveAdapterFacility(izumSource, null, IzumMunicipalParkingAdapter.SOURCE_KEY,
                izum, null, Instant.now()).facilityId();
        UUID merged = seed(osmSource, osm("osm-merged", "yes", MunicipalAccessClassification.PUBLIC));
        review.accept(candidate(kept, "izum-kept", merged, "osm-merged"), 0L, kept, "reviewer");
        Map<String, Object> before = sharedColumns(kept);

        var imported = ingestWriter.persistOsmFacility(
                osmSource, osm("osm-merged", "yes", MunicipalAccessClassification.PUBLIC), true, Instant.now());

        assertThat(imported.facilityId()).isEqualTo(kept);
        assertThat(sharedColumns(kept)).isEqualTo(before);
        assertThat(before).containsEntry("display_name", "Kept Otopark").containsEntry("address_text", "Ataturk Cd. 1");
        assertThat(jdbc.queryForObject("SELECT count(*) FROM municipal_facility_field_provenance "
                + "WHERE facility_id=? AND source_key=?", Integer.class, kept, OsmGeofabrikSourceKeys.SOURCE_KEY))
                .as("OSM claims a field that shows the municipal value").isZero();

        // The stricter access wins, whichever source writes last, and goes when OSM no longer says it.
        ingestWriter.persistOsmFacility(
                osmSource, osm("osm-merged", "private", MunicipalAccessClassification.PRIVATE), true, Instant.now());
        assertThat(sharedColumns(kept)).containsEntry("access_classification", "PRIVATE")
                .containsEntry("display_name", "Kept Otopark");
        ingestWriter.persistLiveAdapterFacility(
                izumSource, null, IzumMunicipalParkingAdapter.SOURCE_KEY, izum, null, Instant.now());
        assertThat(sharedColumns(kept)).containsEntry("access_classification", "PRIVATE");
        ingestWriter.persistOsmFacility(
                osmSource, osm("osm-merged", "yes", MunicipalAccessClassification.PUBLIC), true, Instant.now());
        ingestWriter.persistLiveAdapterFacility(
                izumSource, null, IzumMunicipalParkingAdapter.SOURCE_KEY, izum, null, Instant.now());
        assertThat(sharedColumns(kept)).isEqualTo(before);

        // A municipal record that is gone holds nothing back.
        jdbc.update("UPDATE municipal_facility_source_links SET active=false WHERE source_id=? AND external_id=?",
                izumSource, "izum-kept");
        ingestWriter.persistOsmFacility(
                osmSource, osm("osm-merged", "yes", MunicipalAccessClassification.PUBLIC), true, Instant.now());
        assertThat(sharedColumns(kept)).containsEntry("display_name", "Osm Adi").containsEntry("capacity_total", 12);
    }

    @Test
    void aMunicipalSyncWritesItsValuesOverThoseOfALinkedOsmCarPark() {
        UUID izumSource = sources.requireBySourceKey(IzumMunicipalParkingAdapter.SOURCE_KEY).id();
        UUID osmSource = sources.requireBySourceKey(OsmGeofabrikSourceKeys.SOURCE_KEY).id();
        NormalizedMunicipalFacility osm = osm("osm-kept", "yes", MunicipalAccessClassification.PUBLIC);
        UUID merged = seed(izumSource, record("izum-joins", "Municipal Otopark", "hash-1"));
        UUID kept = ingestWriter.persistOsmFacility(osmSource, osm, true, Instant.now()).facilityId();
        assertThat(fieldOwners(kept)).containsOnly(OsmGeofabrikSourceKeys.SOURCE_KEY);
        UUID candidate = candidate(merged, "izum-joins", kept, "osm-kept");
        long version = review.accept(candidate, 0L, kept, "reviewer").version();

        // Without a count İZUM has no capacity, and the car park shows none: OSM must not claim that field.
        ingestWriter.persistLiveAdapterFacility(izumSource, null, IzumMunicipalParkingAdapter.SOURCE_KEY,
                new NormalizedMunicipalFacility("izum-joins", "Izmir Belediyesi", MunicipalFacilityType.OFF_STREET,
                        "Municipal Otopark", null, 38.4237, 27.1428, null, MunicipalAccessClassification.PUBLIC,
                        Map.of(), "hash-2"), null, Instant.now());

        assertThat(sharedColumns(kept)).containsEntry("display_name", "Municipal Otopark")
                .containsEntry("capacity_total", null);
        assertThat(fieldOwners(kept)).containsOnly(IzumMunicipalParkingAdapter.SOURCE_KEY);
        ingestWriter.persistOsmFacility(osmSource, osm, true, Instant.now());
        assertThat(fieldOwners(kept)).containsOnly(IzumMunicipalParkingAdapter.SOURCE_KEY);

        // Taken apart again, the car park shows OSM's values under OSM's name.
        review.reopen(candidate, version, "not the same place", "reviewer");
        ingestWriter.persistOsmFacility(osmSource, osm, true, Instant.now());
        assertThat(sharedColumns(kept)).containsEntry("display_name", "Osm Adi");
        assertThat(fieldOwners(kept)).containsOnly(OsmGeofabrikSourceKeys.SOURCE_KEY);
    }

    private List<String> fieldOwners(UUID facility) {
        return jdbc.queryForList("SELECT source_key FROM municipal_facility_field_provenance WHERE facility_id=?",
                String.class, facility);
    }

    private Map<String, Object> sharedColumns(UUID facility) {
        return jdbc.queryForMap("""
                SELECT operator_name, facility_type, display_name, address_text, latitude, longitude,
                       capacity_total, access_classification
                FROM municipal_parking_facilities WHERE id=?
                """, facility);
    }

    private static NormalizedMunicipalFacility osm(
            String externalId, String accessTag, MunicipalAccessClassification access) {
        return new NormalizedMunicipalFacility(
                externalId, "Osm Isletme", MunicipalFacilityType.UNKNOWN, "Osm Adi", null, 38.4239, 27.1431, 12, access,
                Map.of("tags", Map.of("amenity", "parking", "access", accessTag)), "hash-" + accessTag);
    }

    private UUID linkedFacility(UUID sourceId, String externalId) {
        return jdbc.queryForObject("SELECT facility_id FROM municipal_facility_source_links "
                + "WHERE source_id=? AND external_id=?", UUID.class, sourceId, externalId);
    }

    private void setLinkId(UUID sourceId, String externalId, String id) {
        assertThat(jdbc.update("UPDATE municipal_facility_source_links SET id=? WHERE source_id=? AND external_id=?",
                UUID.fromString(id), sourceId, externalId)).isEqualTo(1);
    }

    private static void lockLink(Connection connection, UUID sourceId, String externalId, String lock)
            throws SQLException {
        try (PreparedStatement statement = connection.prepareStatement("SELECT id FROM "
                + "municipal_facility_source_links WHERE source_id=? AND external_id=? " + lock)) {
            statement.setObject(1, sourceId);
            statement.setString(2, externalId);
            try (ResultSet row = statement.executeQuery()) {
                assertThat(row.next()).isTrue();
            }
        }
    }

    private int facilityCount() {
        return jdbc.queryForObject("SELECT count(*) FROM municipal_parking_facilities", Integer.class);
    }

    private void awaitASessionWaitingOnALock(String failure) throws InterruptedException {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(30);
        while (System.nanoTime() < deadline) {
            Integer waiting = jdbc.queryForObject("SELECT count(*) FROM pg_stat_activity "
                    + "WHERE datname = current_database() AND wait_event_type = 'Lock'", Integer.class);
            if (waiting != null && waiting > 0) {
                return;
            }
            Thread.sleep(50);
        }
        throw new AssertionError(failure);
    }

    private UUID seed(UUID sourceId, NormalizedMunicipalFacility facility) {
        Instant now = Instant.now();
        UUID id = facilities.upsert(sourceId, facility, now).id();
        links.upsert(id, sourceId, facility, now);
        return id;
    }

    private UUID candidate(UUID synced, String syncedRecord, UUID chosen, String chosenRecord) {
        UUID id = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO municipal_link_candidates(
                  id,facility_a_id,facility_b_id,source_key_a,external_id_a,source_key_b,external_id_b,
                  source_family_pair,total_score,generated_at,source_version_a,source_version_b,
                  algorithm_version,created_at,updated_at)
                VALUES (?,?,?,?,?,?,?,'IZUM_OSM',0.9,now(),'v1','v1','registry-link-candidate-v1',now(),now())
                """, id, synced, chosen, IzumMunicipalParkingAdapter.SOURCE_KEY, syncedRecord,
                OsmGeofabrikSourceKeys.SOURCE_KEY, chosenRecord);
        return id;
    }

    private static NormalizedMunicipalFacility record(String externalId, String name, String hash) {
        return new NormalizedMunicipalFacility(
                externalId, "Izmir Belediyesi", MunicipalFacilityType.OFF_STREET, name, null,
                38.4237, 27.1428, 100, MunicipalAccessClassification.PUBLIC, Map.of(), hash);
    }
}
