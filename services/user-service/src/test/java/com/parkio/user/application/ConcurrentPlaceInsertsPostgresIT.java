package com.parkio.user.application;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.catchThrowable;
import static org.awaitility.Awaitility.await;

import com.parkio.user.application.port.FavouriteDestinationRepository;
import com.parkio.user.application.port.FavouriteParkingRepository;
import com.parkio.user.domain.exception.UserErrorCode;
import com.parkio.user.domain.exception.UserException;
import com.parkio.user.domain.place.FavouriteDestination;
import com.parkio.user.domain.place.FavouriteParking;
import com.parkio.user.domain.place.FavouriteParkingTargetKind;
import com.parkio.user.domain.place.PlaceDestinationSource;
import com.parkio.user.domain.place.PlaceIdentity;
import com.parkio.user.domain.place.RecentDestination;
import com.parkio.user.domain.place.RecentParking;
import com.parkio.user.domain.place.RecentParkingTargetKind;
import com.parkio.user.domain.place.SavedPlace;
import java.time.Duration;
import java.time.Instant;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.function.Supplier;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

/**
 * Two identical requests that both find no row and both insert it (double tap, two devices), with real
 * transactions: the first has inserted and not committed yet when the second inserts. Before, the second request's
 * unique violation surfaced at the flush, outside its catch block, so it failed with 500 instead of returning the
 * winner's row. Now the second insert waits, inserts nothing after the commit, and the request answers with the
 * stored row. Changes of favourites take turns per user as well (the list lock), so there the first request is played
 * by an instance of the version before that lock, which can run beside this one during a release.
 *
 * <p>Two different requests of one user at the same time: neither passes a limit.
 */
@Tag("integration")
@SpringBootTest
@Testcontainers(disabledWithoutDocker = true)
@Timeout(60)
class ConcurrentPlaceInsertsPostgresIT {

    @Container
    static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>("postgres:16-alpine");

    @DynamicPropertySource
    static void properties(DynamicPropertyRegistry r) {
        r.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        r.add("spring.datasource.username", POSTGRES::getUsername);
        r.add("spring.datasource.password", POSTGRES::getPassword);
        r.add("spring.datasource.driver-class-name", POSTGRES::getDriverClassName);
        r.add("spring.jpa.hibernate.ddl-auto", () -> "validate");
        r.add("spring.flyway.enabled", () -> "true");
    }

    private static final UUID AUTH_USER = UUID.fromString("00000000-0000-4000-8000-00000000e0a1");
    private static final UUID PROFILE = UUID.fromString("00000000-0000-4000-8000-00000000e0b1");
    private static final UUID FACILITY = UUID.fromString("00000000-0000-4000-8000-00000000e0c1");

    @Autowired
    FavouriteParkingApplicationService favourites;

    @Autowired
    RecentParkingApplicationService recents;

    @Autowired
    FavouriteDestinationApplicationService favouriteDestinations;

    @Autowired
    RecentDestinationApplicationService recentDestinations;

    @Autowired
    SavedPlaceApplicationService savedPlaces;

    @Autowired
    FavouriteParkingRepository favouriteParkingRows;

    @Autowired
    FavouriteDestinationRepository favouriteDestinationRows;

    @Autowired
    JdbcTemplate jdbc;

    @Autowired
    PlatformTransactionManager transactionManager;

    @BeforeEach
    void oneUser() {
        jdbc.execute("TRUNCATE user_profiles CASCADE");
        jdbc.update("INSERT INTO user_profiles (id, auth_user_id, display_name, status) VALUES (?, ?, 'Synthetic', 'ACTIVE')",
                PROFILE, AUTH_USER);
        // A HOME place is mirrored into the Smart Return settings, so the user has them.
        jdbc.update("""
                INSERT INTO user_preferences (id, user_profile_id, notifications_enabled, smart_return_enabled)
                VALUES (?, ?, true, false)
                """, UUID.randomUUID(), PROFILE);
    }

    @Test
    void theSecondOfTwoIdenticalFavouritesReturnsTheFirst() throws Exception {
        FavouriteParking[] winner = new FavouriteParking[1];
        FavouriteParking loser = whileAnotherTransactionInsertsFirst(
                () -> {
                    winner[0] = FavouriteParking.create(
                            PROFILE, FavouriteParkingTargetKind.MUNICIPAL_FACILITY, FACILITY, Instant.now());
                    favouriteParkingRows.insertIfAbsent(winner[0]);
                },
                () -> favourites.addMunicipalFacility(AUTH_USER, FACILITY));

        assertThat(loser.id()).isEqualTo(winner[0].id());
        assertThat(count("favourite_parking")).isEqualTo(1);
    }

    @Test
    void theSecondOfTwoIdenticalRecentsCountsAsAnotherUse() throws Exception {
        RecentParking loser = whileAnotherTransactionInsertsFirst(
                () -> recents.record(AUTH_USER, RecentParkingTargetKind.MUNICIPAL_FACILITY, FACILITY),
                () -> recents.record(AUTH_USER, RecentParkingTargetKind.MUNICIPAL_FACILITY, FACILITY));

        assertThat(loser.useCount()).isEqualTo(2);
        assertThat(count("recent_parking")).isEqualTo(1);
    }

    @Test
    void theSecondOfTwoHomeWritesReplacesTheFirst() throws Exception {
        SavedPlace loser = whileAnotherTransactionInsertsFirst(
                () -> savedPlaces.upsertHome(AUTH_USER, 38.40, 27.10, null, PlaceDestinationSource.MAP_PIN, null, null),
                () -> savedPlaces.upsertHome(AUTH_USER, 38.45, 27.15, "Ev", PlaceDestinationSource.MAP_PIN, null, null));

        assertThat(loser.latitude()).isEqualTo(38.45);
        assertThat(count("saved_places")).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT label FROM saved_places", String.class)).isEqualTo("Ev");
    }

    @Test
    void theSecondOfTwoIdenticalFavouriteDestinationsReturnsTheFirst() throws Exception {
        PlaceIdentity identity = PlaceIdentity.of("osm-nominatim", "N9");
        FavouriteDestination[] winner = new FavouriteDestination[1];
        FavouriteDestination loser = whileAnotherTransactionInsertsFirst(
                () -> {
                    winner[0] = FavouriteDestination.create(PROFILE, "Kordon", 38.43, 27.14,
                            PlaceDestinationSource.GEOCODING, identity, null, Instant.now());
                    favouriteDestinationRows.insertIfAbsent(winner[0]);
                },
                () -> favouriteDestinations.add(AUTH_USER, "Kordon", 38.43, 27.14,
                        PlaceDestinationSource.GEOCODING, identity, null));

        assertThat(loser.id()).isEqualTo(winner[0].id());
        assertThat(count("favourite_destinations")).isEqualTo(1);
    }

    @Test
    void theSecondOfTwoIdenticalRecentDestinationsCountsAsAnotherUse() throws Exception {
        RecentDestination loser = whileAnotherTransactionInsertsFirst(
                () -> recentDestinations.confirm(AUTH_USER, "Kordon", 38.43, 27.14, PlaceDestinationSource.MAP_PIN,
                        null, null),
                () -> recentDestinations.confirm(AUTH_USER, "Kordon", 38.43, 27.14, PlaceDestinationSource.MAP_PIN,
                        null, null));

        assertThat(loser.useCount()).isEqualTo(2);
        assertThat(count("recent_destinations")).isEqualTo(1);
    }

    /** Two requests at once while the person is one below a limit: one gets the last place, the other the refusal. */
    @Test
    void twoCustomPlacesAtOnceDoNotPassTheLimit() throws Exception {
        for (int i = 1; i < SavedPlace.MAX_CUSTOM_PLACES_PER_USER; i++) {
            custom("Yer " + i);
        }

        assertThat(errorOf(() -> whileAnotherTransactionIsOpen(() -> custom("Birinci"), () -> custom("Ikinci"))))
                .isEqualTo(UserErrorCode.SAVED_PLACE_LIMIT_EXCEEDED);
        assertThat(count("saved_places")).isEqualTo(SavedPlace.MAX_CUSTOM_PLACES_PER_USER);
    }

    @Test
    void twoFavouriteDestinationsAtOnceDoNotPassTheLimit() throws Exception {
        for (int i = 1; i < FavouriteDestination.MAX_PER_USER; i++) {
            favouriteDestination(i);
        }

        assertThat(errorOf(() -> whileAnotherTransactionIsOpen(
                () -> favouriteDestination(900), () -> favouriteDestination(901))))
                .isEqualTo(UserErrorCode.FAVOURITE_LIMIT_EXCEEDED);
        assertThat(count("favourite_destinations")).isEqualTo(FavouriteDestination.MAX_PER_USER);
    }

    @Test
    void twoFavouriteCarParksAtOnceDoNotPassTheLimit() throws Exception {
        for (int i = 1; i < FavouriteParking.MAX_PER_USER; i++) {
            favourites.addMunicipalFacility(AUTH_USER, facility(i));
        }

        assertThat(errorOf(() -> whileAnotherTransactionIsOpen(
                () -> favourites.addMunicipalFacility(AUTH_USER, facility(900)),
                () -> favourites.addMunicipalFacility(AUTH_USER, facility(901)))))
                .isEqualTo(UserErrorCode.FAVOURITE_LIMIT_EXCEEDED);
        assertThat(count("favourite_parking")).isEqualTo(FavouriteParking.MAX_PER_USER);
    }

    /**
     * A change of a list takes its turn behind other changes only. If the turn were taken on the erasure fence, it
     * would wait for every open request of the person, and two changes at once would wait for each other.
     */
    @Test
    void aListChangeDoesNotWaitForAnOpenRequestThatOnlyReads() {
        ExecutorService executor = Executors.newSingleThreadExecutor();
        try {
            new TransactionTemplate(transactionManager).executeWithoutResult(status -> {
                savedPlaces.list(AUTH_USER);
                assertThat(executor.submit(() -> custom("Yer"))).succeedsWithin(Duration.ofSeconds(15));
            });
        } finally {
            executor.shutdownNow();
        }
        assertThat(count("saved_places")).isEqualTo(1);
    }

    private SavedPlace custom(String label) {
        return savedPlaces.createCustom(AUTH_USER, label, 38.43, 27.14, PlaceDestinationSource.MAP_PIN, null, null);
    }

    private FavouriteDestination favouriteDestination(int number) {
        return favouriteDestinations.add(AUTH_USER, "Yer " + number, 38.43, 27.14, PlaceDestinationSource.GEOCODING,
                PlaceIdentity.of("osm-nominatim", "N" + number), null);
    }

    private static UUID facility(int number) {
        return new UUID(0x4000L, number);
    }

    private static UserErrorCode errorOf(Callable<?> request) {
        Throwable failure = catchThrowable(request::call);
        assertThat(failure).isInstanceOf(ExecutionException.class).cause().isInstanceOf(UserException.class);
        return ((UserException) failure.getCause()).errorCode();
    }

    private long count(String table) {
        return jdbc.queryForObject("SELECT count(*) FROM " + table, Long.class);
    }

    /**
     * Runs {@code winner} in a transaction that stays open, starts {@code loser} in its own transaction, waits until
     * the loser is blocked on the winner's uncommitted row, then commits the winner.
     */
    private <T> T whileAnotherTransactionInsertsFirst(Runnable winner, Supplier<T> loser) throws Exception {
        return whileAnotherTransactionIsOpen(winner, loser, false);
    }

    /** The same, but a second request that does not wait for the first is let through to show its result. */
    private <T> T whileAnotherTransactionIsOpen(Runnable first, Supplier<T> second) throws Exception {
        return whileAnotherTransactionIsOpen(first, second, true);
    }

    private <T> T whileAnotherTransactionIsOpen(Runnable winner, Supplier<T> loser, boolean mayFinishEarly)
            throws Exception {
        CountDownLatch inserted = new CountDownLatch(1);
        CountDownLatch commit = new CountDownLatch(1);
        ExecutorService executor = Executors.newFixedThreadPool(2);
        try {
            Future<?> winning = executor.submit(() -> new TransactionTemplate(transactionManager).executeWithoutResult(
                    status -> {
                        winner.run();
                        inserted.countDown();
                        try {
                            assertThat(commit.await(20, TimeUnit.SECONDS)).isTrue();
                        } catch (InterruptedException e) {
                            Thread.currentThread().interrupt();
                            throw new IllegalStateException(e);
                        }
                    }));
            assertThat(inserted.await(20, TimeUnit.SECONDS)).isTrue();
            Future<T> losing = executor.submit((Callable<T>) loser::get);
            await().atMost(Duration.ofSeconds(20)).until(() -> mayFinishEarly && losing.isDone()
                    || jdbc.queryForObject("SELECT count(*) FROM pg_locks WHERE NOT granted", Long.class) > 0);
            commit.countDown();
            winning.get(20, TimeUnit.SECONDS);
            return losing.get(20, TimeUnit.SECONDS);
        } finally {
            commit.countDown();
            executor.shutdownNow();
        }
    }
}
