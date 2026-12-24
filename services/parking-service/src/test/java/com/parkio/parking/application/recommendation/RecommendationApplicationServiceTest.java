package com.parkio.parking.application.recommendation;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTimeoutPreemptively;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.ArgumentMatchers.anyDouble;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoMoreInteractions;
import static org.mockito.Mockito.when;

import com.parkio.parking.application.MunicipalFacilityQueryService;
import com.parkio.parking.application.MunicipalFacilityQueryService.FacilityView;
import com.parkio.parking.application.ParkingApplicationService;
import com.parkio.parking.application.command.SearchNearbyQuery;
import com.parkio.parking.application.port.FavouriteFacilityLookupPort;
import com.parkio.parking.application.recommendation.ranking.DeterministicParkingCandidateRanker;
import com.parkio.parking.application.recommendation.ranking.RankingMetrics;
import com.parkio.parking.application.recommendation.ranking.RankingProperties;
import com.parkio.parking.application.recommendation.ranking.RankingStatus;
import com.parkio.parking.application.recommendation.ranking.RankingVersion;
import com.parkio.parking.application.recommendation.ranking.evaluation.RankingEvaluationService;
import com.parkio.parking.application.recommendation.ranking.shadow.BoundedShadowEvaluationStore;
import com.parkio.parking.application.recommendation.ranking.shadow.FakeShadowParkingRanker;
import com.parkio.parking.application.recommendation.ranking.shadow.ShadowRankingMetrics;
import com.parkio.parking.application.recommendation.ranking.shadow.ShadowRankingOrchestrator;
import com.parkio.parking.application.recommendation.ranking.shadow.ShadowRankingProperties;
import com.parkio.parking.application.recommendation.ranking.shadow.ShadowRankingStatus;
import com.parkio.parking.domain.LegalStatus;
import com.parkio.parking.domain.ParkingContext;
import com.parkio.parking.domain.ParkingSpot;
import com.parkio.parking.domain.ParkingSpotStatus;
import com.parkio.parking.domain.VehicleType;
import com.parkio.parking.domain.exception.ParkingErrorCode;
import com.parkio.parking.domain.exception.ParkingException;
import com.parkio.parking.domain.place.Destination;
import com.parkio.parking.domain.place.DestinationSource;
import com.parkio.parking.externalsource.MunicipalAccessClassification;
import com.parkio.parking.externalsource.MunicipalFacilityType;
import com.parkio.parking.externalsource.MunicipalHoursAndFees;
import com.parkio.parking.externalsource.MunicipalOccupancyFreshness;
import com.parkio.parking.externalsource.MunicipalOpenState;
import com.parkio.parking.externalsource.MunicipalSourceFacts;
import com.parkio.parking.externalsource.MunicipalSourceIdentity;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Collections;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executor;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.stream.Stream;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.ArgumentCaptor;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.TransactionStatus;
import org.springframework.transaction.support.SimpleTransactionStatus;
import org.springframework.transaction.support.TransactionOperations;

class RecommendationApplicationServiceTest {

    private static final UUID USER = UUID.fromString("11111111-1111-1111-1111-111111111111");
    private static final Instant NOW = Instant.parse("2026-08-06T12:00:00Z");
    private static final Destination DEST = Destination.of(
            "Forum Bornova", 38.45, 27.2, DestinationSource.GEOCODING);

    private ParkingApplicationService community;
    private MunicipalFacilityQueryService municipal;
    private FavouriteFacilityLookupPort favourites;
    private RankingProperties rankingProperties;
    private RecommendationApplicationService service;
    private Clock clock;

    @BeforeEach
    void setUp() {
        community = mock(ParkingApplicationService.class);
        municipal = mock(MunicipalFacilityQueryService.class);
        favourites = mock(FavouriteFacilityLookupPort.class);
        rankingProperties = new RankingProperties();
        rankingProperties.validate();
        clock = Clock.fixed(NOW, ZoneOffset.UTC);
        Executor sync = Runnable::run;
        service = new RecommendationApplicationService(
                community,
                municipal,
                favourites,
                new DeterministicParkingCandidateRanker(clock),
                rankingProperties,
                new RankingMetrics(new SimpleMeterRegistry()),
                disabledShadowOrchestrator(),
                null,
                clock,
                new RecommendationMetrics(new SimpleMeterRegistry()),
                sync);
    }

    @Test
    void rankingOnWithShadowReverseChallengerDoesNotChangePublicOrder() {
        rankingProperties.setEnabled(true);
        rankingProperties.validate();
        UUID municipalId = UUID.fromString("cccccccc-cccc-cccc-cccc-cccccccccccc");
        when(favourites.favouritedMunicipalFacilityIds(eq(USER), anyCollection()))
                .thenReturn(Set.of());
        when(community.searchNearby(any())).thenReturn(List.of(
                spot("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", 38.45005, 27.20005, "Close community"),
                spot("bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb", 38.4515, 27.2015, "Far community")));
        when(municipal.nearby(anyDouble(), anyDouble(), anyInt(), anyInt())).thenReturn(List.of(
                facility(municipalId.toString(), "Live municipal", 38.4508, 27.2008,
                        MunicipalOccupancyFreshness.LIVE, 40, 80)));

        RecommendationResult withoutShadow = service.recommend(query(true, true, 10));

        ShadowRankingProperties shadowProps = new ShadowRankingProperties();
        shadowProps.setEnabled(true);
        shadowProps.setSampleRate(1.0);
        shadowProps.setTimeoutMs(500L);
        BoundedShadowEvaluationStore store = new BoundedShadowEvaluationStore();
        ShadowRankingOrchestrator reverseShadow = new ShadowRankingOrchestrator(
                shadowProps,
                new FakeShadowParkingRanker(FakeShadowParkingRanker.Mode.REVERSE),
                new ShadowRankingMetrics(new SimpleMeterRegistry()),
                store,
                null,
                clock);
        RecommendationApplicationService withShadow = new RecommendationApplicationService(
                community,
                municipal,
                favourites,
                new DeterministicParkingCandidateRanker(clock),
                rankingProperties,
                new RankingMetrics(new SimpleMeterRegistry()),
                reverseShadow,
                null,
                clock,
                new RecommendationMetrics(new SimpleMeterRegistry()),
                Runnable::run);

        RecommendationResult withShadowOn = withShadow.recommend(query(true, true, 10));

        assertEquals(RankingStatus.APPLIED, withShadowOn.rankingStatus());
        assertEquals(withoutShadow.rankingVersion(), withShadowOn.rankingVersion());
        assertEquals(withoutShadow.candidates().size(), withShadowOn.candidates().size());
        for (int i = 0; i < withoutShadow.candidates().size(); i++) {
            assertEquals(
                    withoutShadow.candidates().get(i).id(),
                    withShadowOn.candidates().get(i).id());
            assertEquals(
                    withoutShadow.candidates().get(i).score(),
                    withShadowOn.candidates().get(i).score());
            assertEquals(
                    withoutShadow.candidates().get(i).reasons(),
                    withShadowOn.candidates().get(i).reasons());
            assertEquals(
                    withoutShadow.candidates().get(i).rankingVersion(),
                    withShadowOn.candidates().get(i).rankingVersion());
        }
        assertTrue(store.snapshot().stream().anyMatch(r -> r.status() == ShadowRankingStatus.SUCCESS));
    }

    private ShadowRankingOrchestrator disabledShadowOrchestrator() {
        ShadowRankingProperties shadowProps = new ShadowRankingProperties();
        shadowProps.setEnabled(false);
        shadowProps.setSampleRate(0.0);
        return new ShadowRankingOrchestrator(
                shadowProps,
                new FakeShadowParkingRanker(FakeShadowParkingRanker.Mode.IDENTITY),
                new ShadowRankingMetrics(new SimpleMeterRegistry()),
                new BoundedShadowEvaluationStore(),
                null,
                clock);
    }

    @Test
    void ordersByDistanceAscendingWithStableTieBreak() {
        when(community.searchNearby(any(SearchNearbyQuery.class))).thenReturn(List.of(
                spot("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", 38.4502, 27.2002, "Farther"),
                spot("bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb", 38.45005, 27.20005, "Closer")));
        when(municipal.nearby(anyDouble(), anyDouble(), anyInt(), anyInt())).thenReturn(List.of(
                facility("cccccccc-cccc-cccc-cccc-cccccccccccc", "Municipal", 38.4501, 27.2001,
                        MunicipalOccupancyFreshness.LIVE, 10, 100)));

        RecommendationResult result = service.recommend(query(true, true, 10));

        assertFalse(result.partial());
        assertEquals(3, result.candidates().size());
        assertEquals(RankingStatus.DISABLED, result.rankingStatus());
        assertEquals(RankingVersion.DISTANCE_BASELINE_V1, result.rankingVersion());
        assertEquals(0, result.candidates().get(0).baselineOrder());
        assertTrue(result.candidates().get(0).distanceMeters()
                <= result.candidates().get(1).distanceMeters());
        assertTrue(result.candidates().get(1).distanceMeters()
                <= result.candidates().get(2).distanceMeters());
        assertEquals(InventoryChannelStatus.AVAILABLE, result.communityStatus());
        assertEquals(InventoryChannelStatus.AVAILABLE, result.municipalStatus());
        verify(favourites, never()).favouritedMunicipalFacilityIds(any(), anyCollection());
    }

    @Test
    void rankingOnReordersByScoreAndLooksUpFavourites() {
        rankingProperties.setEnabled(true);
        rankingProperties.validate();
        UUID municipalId = UUID.fromString("cccccccc-cccc-cccc-cccc-cccccccccccc");
        when(favourites.favouritedMunicipalFacilityIds(eq(USER), anyCollection()))
                .thenReturn(Set.of(municipalId));
        when(community.searchNearby(any())).thenReturn(List.of(
                spot("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", 38.45005, 27.20005, "Close community")));
        when(municipal.nearby(anyDouble(), anyDouble(), anyInt(), anyInt())).thenReturn(List.of(
                facility(municipalId.toString(), "Favourite live", 38.451, 27.201,
                        MunicipalOccupancyFreshness.LIVE, 80, 100)));

        RecommendationResult result = service.recommend(query(true, true, 10));

        assertEquals(RankingStatus.APPLIED, result.rankingStatus());
        assertEquals(RankingVersion.DETERMINISTIC_V1, result.rankingVersion());
        assertEquals(ParkingCandidateChannel.MUNICIPAL_FACILITY, result.candidates().getFirst().channel());
        assertTrue(result.candidates().getFirst().score() != null
                && result.candidates().getFirst().score()
                        > result.candidates().get(1).score());
        assertTrue(result.candidates().getFirst().reasons().stream()
                .anyMatch(r -> r.code() == RecommendationReasonCode.FAVOURITE));
        verify(favourites).favouritedMunicipalFacilityIds(eq(USER), anyCollection());
    }

    @Test
    void fullLiveFacilityIsNeitherFirstNorExplainedAsAvailable() {
        rankingProperties.setEnabled(true);
        rankingProperties.validate();
        when(favourites.favouritedMunicipalFacilityIds(eq(USER), anyCollection())).thenReturn(Set.of());
        when(community.searchNearby(any())).thenReturn(List.of());
        when(municipal.nearby(anyDouble(), anyDouble(), anyInt(), anyInt())).thenReturn(List.of(
                facility("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", "Full and near", 38.4509, 27.2,
                        MunicipalOccupancyFreshness.LIVE, 0, 350),
                facility("bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb", "Free and farther", 38.4545, 27.2,
                        MunicipalOccupancyFreshness.LIVE, 200, 400)));

        RecommendationResult result = service.recommend(query(true, true, 10));

        assertEquals(RankingStatus.APPLIED, result.rankingStatus());
        assertEquals("Free and farther", result.candidates().getFirst().title());
        ParkingCandidate full = result.candidates().getLast();
        assertEquals("Full and near", full.title());
        assertTrue(full.reasons().stream().noneMatch(r -> r.code() == RecommendationReasonCode.LIVE_AVAILABILITY
                || r.code() == RecommendationReasonCode.HIGH_CONFIDENCE
                || r.code() == RecommendationReasonCode.HIGH_CAPACITY));
    }

    @Test
    void rankingFallbackDoesNotCallFarCandidatesClose() {
        RecommendationApplicationService failing = new RecommendationApplicationService(
                community,
                municipal,
                favourites,
                context -> {
                    throw new IllegalStateException("ranker failed");
                },
                rankingProperties,
                new RankingMetrics(new SimpleMeterRegistry()),
                disabledShadowOrchestrator(),
                null,
                clock,
                new RecommendationMetrics(new SimpleMeterRegistry()),
                Runnable::run);
        when(community.searchNearby(any())).thenReturn(List.of(
                spot("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", 38.49, 27.2, "Far community")));
        when(municipal.nearby(anyDouble(), anyDouble(), anyInt(), anyInt())).thenReturn(List.of());

        RecommendationResult result = failing.recommend(
                new RecommendationQuery(USER, DEST, 5000, 10, true, true));

        assertEquals(RankingStatus.FALLBACK, result.rankingStatus());
        assertTrue(result.candidates().getFirst().reasons().stream()
                .noneMatch(r -> r.code() == RecommendationReasonCode.CLOSE_TO_DESTINATION));
    }

    @Test
    void communityLookupAroundTheDestinationIsNotStoredAsASearch() {
        when(community.searchNearby(any())).thenReturn(List.of());
        when(municipal.nearby(anyDouble(), anyDouble(), anyInt(), anyInt())).thenReturn(List.of());

        service.recommend(query(true, true, 10));

        ArgumentCaptor<SearchNearbyQuery> captor = ArgumentCaptor.forClass(SearchNearbyQuery.class);
        verify(community).searchNearby(captor.capture());
        assertFalse(captor.getValue().logSearch());
    }

    @Test
    void aChannelThatNeverAnswersIsDegradedWithinTheBudget() {
        CountDownLatch release = new CountDownLatch(1);
        ExecutorService threads = Executors.newVirtualThreadPerTaskExecutor();
        try {
            RecommendationApplicationService bounded = new RecommendationApplicationService(
                    community,
                    municipal,
                    favourites,
                    new DeterministicParkingCandidateRanker(clock),
                    rankingProperties,
                    new RankingMetrics(new SimpleMeterRegistry()),
                    disabledShadowOrchestrator(),
                    null,
                    clock,
                    new RecommendationMetrics(new SimpleMeterRegistry()),
                    threads);
            when(community.searchNearby(any())).thenAnswer(invocation -> {
                release.await();
                return List.of();
            });
            when(municipal.nearby(anyDouble(), anyDouble(), anyInt(), anyInt())).thenReturn(List.of(
                    facility("cccccccc-cccc-cccc-cccc-cccccccccccc", "C", 38.4501, 27.2001,
                            MunicipalOccupancyFreshness.LIVE, 5, 40)));

            RecommendationResult result = assertTimeoutPreemptively(
                    Duration.ofSeconds(10), () -> bounded.recommend(query(true, true, 10)));

            assertTrue(result.partial());
            assertEquals(InventoryChannelStatus.DEGRADED, result.communityStatus());
            assertEquals(InventoryChannelStatus.AVAILABLE, result.municipalStatus());
            assertEquals(1, result.candidates().size());
        } finally {
            release.countDown();
            threads.shutdownNow();
        }
    }

    @Test
    void abandonedChannelWorkIsCappedAndFurtherRequestsDegradeAtOnce() throws Exception {
        int cap = RecommendationApplicationService.DEFAULT_CHANNEL_MAX_IN_FLIGHT;
        CountDownLatch release = new CountDownLatch(1);
        CountDownLatch capReached = new CountDownLatch(cap);
        CountDownLatch municipalAsked = new CountDownLatch(cap);
        AtomicInteger inFlight = new AtomicInteger();
        AtomicInteger maxInFlight = new AtomicInteger();
        ExecutorService threads = Executors.newVirtualThreadPerTaskExecutor();
        try {
            RecommendationApplicationService bounded = new RecommendationApplicationService(
                    community,
                    municipal,
                    favourites,
                    new DeterministicParkingCandidateRanker(clock),
                    rankingProperties,
                    new RankingMetrics(new SimpleMeterRegistry()),
                    disabledShadowOrchestrator(),
                    null,
                    clock,
                    new RecommendationMetrics(new SimpleMeterRegistry()),
                    threads);
            when(community.searchNearby(any())).thenAnswer(invocation -> {
                maxInFlight.accumulateAndGet(inFlight.incrementAndGet(), Math::max);
                capReached.countDown();
                try {
                    release.await();
                } finally {
                    inFlight.decrementAndGet();
                }
                return List.of();
            });
            when(municipal.nearby(anyDouble(), anyDouble(), anyInt(), anyInt())).thenAnswer(invocation -> {
                municipalAsked.countDown();
                return List.of(facility("cccccccc-cccc-cccc-cccc-cccccccccccc", "C", 38.4501, 27.2001,
                        MunicipalOccupancyFreshness.LIVE, 5, 40));
            });

            List<Future<RecommendationResult>> stuck = new java.util.ArrayList<>();
            for (int i = 0; i < cap; i++) {
                stuck.add(threads.submit(() -> bounded.recommend(query(true, true, 10))));
            }
            assertTrue(capReached.await(5, TimeUnit.SECONDS));
            // Only the community work may stay stuck: a municipal task of those requests that still runs holds
            // one of the municipal permits, and the next request would then be refused on both channels.
            assertTrue(municipalAsked.await(5, TimeUnit.SECONDS));
            awaitAllPermitsFree(bounded, ParkingCandidateChannel.MUNICIPAL_FACILITY, cap);

            long started = System.nanoTime();
            RecommendationResult overCap = assertTimeoutPreemptively(
                    Duration.ofSeconds(2), () -> bounded.recommend(query(true, true, 10)));

            assertTrue(Duration.ofNanos(System.nanoTime() - started).toMillis() < 1000);
            assertEquals(InventoryChannelStatus.DEGRADED, overCap.communityStatus());
            assertEquals(InventoryChannelStatus.AVAILABLE, overCap.municipalStatus());
            assertEquals(cap, maxInFlight.get());
            for (Future<RecommendationResult> request : stuck) {
                assertEquals(InventoryChannelStatus.DEGRADED, request.get(10, TimeUnit.SECONDS).communityStatus());
            }
            assertEquals(cap, maxInFlight.get());

            release.countDown();
            awaitAllPermitsFree(bounded, ParkingCandidateChannel.COMMUNITY_SPOT, cap);
            when(community.searchNearby(any())).thenReturn(List.of());
            assertEquals(InventoryChannelStatus.EMPTY, bounded.recommend(query(true, true, 10)).communityStatus());
        } finally {
            release.countDown();
            threads.shutdownNow();
        }
    }

    private static void awaitAllPermitsFree(
            RecommendationApplicationService service, ParkingCandidateChannel channel, int cap) {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
        while (service.availablePermits(channel) < cap && System.nanoTime() < deadline) {
            Thread.onSpinWait();
        }
        assertEquals(cap, service.availablePermits(channel));
    }

    @Test
    void aTaskThatTimedOutBeforeItStartedStillReturnsItsPermit() {
        List<Runnable> queued = new java.util.ArrayList<>();
        RecommendationApplicationService bounded = new RecommendationApplicationService(
                community,
                municipal,
                favourites,
                new DeterministicParkingCandidateRanker(clock),
                rankingProperties,
                new RankingMetrics(new SimpleMeterRegistry()),
                disabledShadowOrchestrator(),
                null,
                clock,
                new RecommendationMetrics(new SimpleMeterRegistry()),
                queued::add,
                Duration.ofMillis(20),
                2,
                TransactionOperations.withoutTransaction());
        when(community.searchNearby(any())).thenReturn(List.of());

        ParkingException ex = assertThrows(
                ParkingException.class, () -> bounded.recommend(query(true, false, 10)));
        assertEquals(ParkingErrorCode.RECOMMENDATION_INVENTORIES_UNAVAILABLE, ex.errorCode());
        assertEquals(1, bounded.availablePermits(ParkingCandidateChannel.COMMUNITY_SPOT));

        queued.forEach(Runnable::run);

        assertEquals(2, bounded.availablePermits(ParkingCandidateChannel.COMMUNITY_SPOT));
    }

    @Test
    void eachChannelReadsInOneReadOnlyTransactionWithADeadline() {
        RecordingTransactionManager transactions = new RecordingTransactionManager();
        RecommendationApplicationService bounded = new RecommendationApplicationService(
                community,
                municipal,
                favourites,
                new DeterministicParkingCandidateRanker(clock),
                rankingProperties,
                new RankingMetrics(new SimpleMeterRegistry()),
                disabledShadowOrchestrator(),
                null,
                clock,
                new RecommendationMetrics(new SimpleMeterRegistry()),
                Runnable::run,
                RecommendationApplicationService.CHANNEL_BUDGET,
                2,
                RecommendationApplicationService.boundedReads(transactions, Duration.ofMillis(1500)));
        when(community.searchNearby(any())).thenAnswer(invocation -> {
            assertTrue(transactions.open);
            return List.of();
        });
        when(municipal.nearby(anyDouble(), anyDouble(), anyInt(), anyInt())).thenAnswer(invocation -> {
            assertTrue(transactions.open);
            throw new IllegalStateException("query cancelled at the deadline");
        });

        RecommendationResult result = bounded.recommend(query(true, true, 10));

        assertEquals(InventoryChannelStatus.EMPTY, result.communityStatus());
        assertEquals(InventoryChannelStatus.DEGRADED, result.municipalStatus());
        assertEquals(2, transactions.begun.size());
        for (TransactionDefinition definition : transactions.begun) {
            assertTrue(definition.isReadOnly());
            assertEquals(3, definition.getTimeout(), "1.5 s rounded up, and one second for the rounding of each query");
        }
        assertFalse(transactions.open);
        assertEquals(2, bounded.availablePermits(ParkingCandidateChannel.COMMUNITY_SPOT));
        assertEquals(2, bounded.availablePermits(ParkingCandidateChannel.MUNICIPAL_FACILITY));
    }

    @Test
    void aQueryTimeoutThatWouldSwitchTheDeadlineOffIsRefused() {
        RecordingTransactionManager transactions = new RecordingTransactionManager();
        assertThrows(
                IllegalArgumentException.class,
                () -> RecommendationApplicationService.boundedReads(transactions, Duration.ZERO));
        assertThrows(
                IllegalArgumentException.class,
                () -> RecommendationApplicationService.boundedReads(transactions, Duration.ofSeconds(-1)));
    }

    @Test
    void shadowAndEvaluationGetTheDistanceCapOfTheRanking() {
        rankingProperties.setEnabled(true);
        rankingProperties.setDistanceCapMeters(2400);
        rankingProperties.validate();
        ShadowRankingOrchestrator shadow = mock(ShadowRankingOrchestrator.class);
        RankingEvaluationService evaluations = mock(RankingEvaluationService.class);
        RecommendationApplicationService observed = new RecommendationApplicationService(
                community,
                municipal,
                favourites,
                new DeterministicParkingCandidateRanker(clock),
                rankingProperties,
                new RankingMetrics(new SimpleMeterRegistry()),
                shadow,
                evaluations,
                clock,
                new RecommendationMetrics(new SimpleMeterRegistry()),
                Runnable::run);
        when(community.searchNearby(any())).thenReturn(List.of(
                spot("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", 38.4501, 27.2001, "A")));
        when(municipal.nearby(anyDouble(), anyDouble(), anyInt(), anyInt())).thenReturn(List.of());

        observed.recommend(query(true, true, 10));

        verify(evaluations).maybeCreateEvaluation(any(), any(), any(), eq(false), eq(1500), eq(2400), eq(USER));
        verify(shadow).maybeEvaluateAsync(any(), any(), any(), eq(false), eq(1500), eq(2400), any(), any());
    }

    /** Records what each transaction asked for; there is no database behind it. */
    private static final class RecordingTransactionManager implements PlatformTransactionManager {
        private final List<TransactionDefinition> begun = new java.util.ArrayList<>();
        private boolean open;

        @Override
        public TransactionStatus getTransaction(TransactionDefinition definition) {
            begun.add(definition);
            open = true;
            return new SimpleTransactionStatus();
        }

        @Override
        public void commit(TransactionStatus status) {
            open = false;
        }

        @Override
        public void rollback(TransactionStatus status) {
            open = false;
        }
    }

    @Test
    void favouriteLookupFailureDoesNotDegradeInventory() {
        rankingProperties.setEnabled(true);
        rankingProperties.validate();
        when(favourites.favouritedMunicipalFacilityIds(eq(USER), anyCollection())).thenReturn(Set.of());
        when(community.searchNearby(any())).thenReturn(List.of());
        when(municipal.nearby(anyDouble(), anyDouble(), anyInt(), anyInt())).thenReturn(List.of(
                facility("cccccccc-cccc-cccc-cccc-cccccccccccc", "C", 38.4501, 27.2001,
                        MunicipalOccupancyFreshness.LIVE, 5, 40)));

        RecommendationResult result = service.recommend(query(true, true, 10));
        assertFalse(result.partial());
        assertEquals(InventoryChannelStatus.EMPTY, result.communityStatus());
        assertEquals(InventoryChannelStatus.AVAILABLE, result.municipalStatus());
        assertEquals(RankingStatus.APPLIED, result.rankingStatus());
    }

    @Test
    void appliesGlobalLimitAfterMerge() {
        when(community.searchNearby(any())).thenReturn(List.of(
                spot("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", 38.4501, 27.2001, "A"),
                spot("bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb", 38.4502, 27.2002, "B")));
        when(municipal.nearby(anyDouble(), anyDouble(), anyInt(), anyInt())).thenReturn(List.of(
                facility("cccccccc-cccc-cccc-cccc-cccccccccccc", "C", 38.4503, 27.2003,
                        MunicipalOccupancyFreshness.UNAVAILABLE, null, 200)));

        RecommendationResult result = service.recommend(query(true, true, 2));
        assertEquals(2, result.candidates().size());
    }

    @Test
    void communityFailureIsPartialNotTotalFailure() {
        when(community.searchNearby(any())).thenThrow(new RuntimeException("boom"));
        when(municipal.nearby(anyDouble(), anyDouble(), anyInt(), anyInt())).thenReturn(List.of(
                facility("cccccccc-cccc-cccc-cccc-cccccccccccc", "C", 38.4501, 27.2001,
                        MunicipalOccupancyFreshness.LIVE, 5, 40)));

        RecommendationResult result = service.recommend(query(true, true, 10));
        assertTrue(result.partial());
        assertEquals(InventoryChannelStatus.DEGRADED, result.communityStatus());
        assertEquals(InventoryChannelStatus.AVAILABLE, result.municipalStatus());
        assertEquals(1, result.candidates().size());
        assertEquals(RecommendationReasonCode.INVENTORY_DEGRADED, result.warnings().getFirst().code());
    }

    @Test
    void municipalFailureIsPartial() {
        when(community.searchNearby(any())).thenReturn(List.of(
                spot("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", 38.4501, 27.2001, "A")));
        when(municipal.nearby(anyDouble(), anyDouble(), anyInt(), anyInt()))
                .thenThrow(new RuntimeException("municipal down"));

        RecommendationResult result = service.recommend(query(true, true, 10));
        assertTrue(result.partial());
        assertEquals(InventoryChannelStatus.AVAILABLE, result.communityStatus());
        assertEquals(InventoryChannelStatus.DEGRADED, result.municipalStatus());
    }

    @Test
    void bothFailuresThrowUnavailable() {
        when(community.searchNearby(any())).thenThrow(new RuntimeException("c"));
        when(municipal.nearby(anyDouble(), anyDouble(), anyInt(), anyInt()))
                .thenThrow(new RuntimeException("m"));

        ParkingException ex = assertThrows(
                ParkingException.class, () -> service.recommend(query(true, true, 10)));
        assertEquals(ParkingErrorCode.RECOMMENDATION_INVENTORIES_UNAVAILABLE, ex.errorCode());
    }

    @Test
    void disabledChannelIsDisabledNotDegraded() {
        when(municipal.nearby(anyDouble(), anyDouble(), anyInt(), anyInt())).thenReturn(List.of());

        RecommendationResult result = service.recommend(query(false, true, 10));
        assertEquals(InventoryChannelStatus.DISABLED, result.communityStatus());
        assertEquals(InventoryChannelStatus.EMPTY, result.municipalStatus());
        assertFalse(result.partial());
    }

    @Test
    void rejectsNoInventorySelected() {
        ParkingException ex = assertThrows(
                ParkingException.class, () -> service.recommend(query(false, false, 10)));
        assertEquals(ParkingErrorCode.INVENTORY_SELECTION_REQUIRED, ex.errorCode());
    }

    @Test
    void rejectsOversizedRadius() {
        ParkingException ex = assertThrows(
                ParkingException.class,
                () -> service.recommend(new RecommendationQuery(
                        USER, DEST, 5001, 10, true, true)));
        assertEquals(ParkingErrorCode.INVALID_RECOMMENDATION_RADIUS, ex.errorCode());
    }

    @Test
    void rejectsOversizedLimit() {
        ParkingException ex = assertThrows(
                ParkingException.class,
                () -> service.recommend(new RecommendationQuery(
                        USER, DEST, 1500, 51, true, true)));
        assertEquals(ParkingErrorCode.INVALID_RECOMMENDATION_LIMIT, ex.errorCode());
    }

    @Test
    void aCarParkThatIsClosedNowIsNotRecommended() {
        municipalAnswers(
                carPark("Closed, places counted", 38.4501, MunicipalOccupancyFreshness.LIVE, 80, MunicipalOpenState.CLOSED),
                carPark("Closed", 38.4502, MunicipalOccupancyFreshness.UNAVAILABLE, null, MunicipalOpenState.CLOSED),
                carPark("Open", 38.4503, MunicipalOccupancyFreshness.LIVE, 10, MunicipalOpenState.OPEN),
                carPark("Closed at an old reading", 38.4504, MunicipalOccupancyFreshness.STALE, null, null),
                carPark("City says nothing", 38.4505, MunicipalOccupancyFreshness.UNAVAILABLE, null, null));

        RecommendationResult result = service.recommend(query(true, true, 10));

        assertEquals(List.of("Open", "Closed at an old reading", "City says nothing"), titles(result));
        assertEquals(InventoryChannelStatus.AVAILABLE, result.municipalStatus());
        assertFalse(result.partial());
    }

    @ParameterizedTest
    @ValueSource(booleans = {false, true})
    void closedCarParksDoNotTakeThePlaceOfAnOpenOneInAShortList(boolean ranked) {
        rankingProperties.setEnabled(ranked);
        rankingProperties.validate();
        municipalAnswers(
                carPark("Closed 1", 38.4501, MunicipalOccupancyFreshness.LIVE, 80, MunicipalOpenState.CLOSED),
                carPark("Closed 2", 38.4502, MunicipalOccupancyFreshness.LIVE, 80, MunicipalOpenState.CLOSED),
                carPark("Closed 3", 38.4503, MunicipalOccupancyFreshness.LIVE, 80, MunicipalOpenState.CLOSED),
                carPark("Open", 38.4504, MunicipalOccupancyFreshness.LIVE, 10, MunicipalOpenState.OPEN));

        RecommendationResult result = service.recommend(query(true, true, 1));

        assertEquals(List.of("Open"), titles(result));
        verify(municipal).nearby(anyDouble(), anyDouble(), eq(1500), eq(2));
        verify(municipal).nearby(anyDouble(), anyDouble(), eq(1500), eq(100));
        verifyNoMoreInteractions(municipal);
    }

    /** The answer has no word for who may use a car park, so nobody would see that the barrier stays shut. */
    @ParameterizedTest
    @CsvSource({
        "PUBLIC,     true",
        "PERMISSIVE, true",
        "CUSTOMERS,  true",
        "UNKNOWN,    true",
        "RESTRICTED, false",
        "RESIDENTS,  false",
        "PRIVATE,    false",
    })
    void aCarParkThatOthersMayNotUseIsNotRecommended(MunicipalAccessClassification access, boolean recommended) {
        municipalAnswers(
                carPark("First", 38.4501, access),
                carPark("Second", 38.4502, access),
                carPark("Everybody's", 38.4503, MunicipalAccessClassification.PUBLIC));

        assertEquals(List.of(recommended ? "First" : "Everybody's"), titles(service.recommend(query(true, true, 1))));
        assertEquals(recommended ? List.of("First", "Second", "Everybody's") : List.of("Everybody's"),
                titles(service.recommend(query(true, true, 10))));
    }

    /** The second look fills the places of closed car parks; it gives the ranking no wider choice. */
    @Test
    void theRankingStillChoosesAmongTheNearestUsableCarParks() {
        rankingProperties.setEnabled(true);
        rankingProperties.validate();
        municipalAnswers(
                carPark("Closed", 38.4501, MunicipalOccupancyFreshness.LIVE, 80, MunicipalOpenState.CLOSED),
                carPark("Nearest", 38.4502, MunicipalOccupancyFreshness.UNAVAILABLE, null, null),
                carPark("Second", 38.4503, MunicipalOccupancyFreshness.UNAVAILABLE, null, null),
                carPark("Third, many free places", 38.4504, MunicipalOccupancyFreshness.LIVE, 95, MunicipalOpenState.OPEN));

        assertEquals(List.of("Nearest"), titles(service.recommend(query(true, true, 1))));
    }

    @Test
    void aSecondLookIsTakenOnlyWhereItCanFindMore() {
        FacilityView closed =
                carPark("Closed", 38.4501, MunicipalOccupancyFreshness.LIVE, 80, MunicipalOpenState.CLOSED);
        FacilityView open = carPark("Open", 38.4502, MunicipalOccupancyFreshness.LIVE, 10, MunicipalOpenState.OPEN);

        // A full page without a closed one.
        municipalAnswers(open, open);
        service.recommend(query(true, true, 1));
        verify(municipal).nearby(anyDouble(), anyDouble(), eq(1500), eq(2));

        // Every car park in reach is on the first page.
        municipalAnswers(closed, open);
        service.recommend(query(true, true, 10));
        verify(municipal).nearby(anyDouble(), anyDouble(), eq(1500), eq(20));

        // The first page is the largest one already.
        municipalAnswers(Collections.nCopies(100, closed).toArray(FacilityView[]::new));
        service.recommend(query(true, true, 50));
        verify(municipal).nearby(anyDouble(), anyDouble(), eq(1500), eq(100));

        verifyNoMoreInteractions(municipal);
    }

    @Test
    void whereEveryCarParkIsClosedOnlyTheSpotsOfDriversAreLeft() {
        when(community.searchNearby(any())).thenReturn(List.of(
                spot("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", 38.4501, 27.2001, "Spot")));
        municipalAnswers(
                carPark("Closed 1", 38.4501, MunicipalOccupancyFreshness.LIVE, 80, MunicipalOpenState.CLOSED),
                carPark("Closed 2", 38.4502, MunicipalOccupancyFreshness.UNAVAILABLE, null, MunicipalOpenState.CLOSED));

        RecommendationResult both = service.recommend(query(true, true, 10));
        RecommendationResult carParksOnly = service.recommend(query(false, true, 10));

        assertEquals(List.of("Spot"), titles(both));
        assertEquals(InventoryChannelStatus.EMPTY, both.municipalStatus());
        assertFalse(both.partial());
        assertTrue(both.warnings().isEmpty());
        assertEquals(List.of(), titles(carParksOnly));
        assertEquals(InventoryChannelStatus.EMPTY, carParksOnly.municipalStatus());
        assertFalse(carParksOnly.partial());
    }

    @Test
    @SuppressWarnings("unchecked")
    void aClosedCarParkReachesNeitherTheShadowRankingNorTheEvaluation() {
        rankingProperties.setEnabled(true);
        rankingProperties.validate();
        ShadowRankingOrchestrator shadow = mock(ShadowRankingOrchestrator.class);
        RankingEvaluationService evaluations = mock(RankingEvaluationService.class);
        RecommendationApplicationService observed = new RecommendationApplicationService(
                community,
                municipal,
                favourites,
                new DeterministicParkingCandidateRanker(clock),
                rankingProperties,
                new RankingMetrics(new SimpleMeterRegistry()),
                shadow,
                evaluations,
                clock,
                new RecommendationMetrics(new SimpleMeterRegistry()),
                Runnable::run);
        FacilityView open = carPark("Open", 38.4502, MunicipalOccupancyFreshness.LIVE, 10, MunicipalOpenState.OPEN);
        municipalAnswers(
                carPark("Closed", 38.4501, MunicipalOccupancyFreshness.LIVE, 80, MunicipalOpenState.CLOSED), open);

        observed.recommend(query(true, true, 10));

        ArgumentCaptor<List<ParkingCandidate>> evaluated = ArgumentCaptor.forClass(List.class);
        ArgumentCaptor<List<ParkingCandidate>> shadowed = ArgumentCaptor.forClass(List.class);
        verify(evaluations).maybeCreateEvaluation(evaluated.capture(), any(), any(), anyBoolean(), anyInt(), anyInt(), any());
        verify(shadow).maybeEvaluateAsync(any(), any(), shadowed.capture(), anyBoolean(), anyInt(), anyInt(), any(), any());
        assertEquals(List.of("Open"), evaluated.getValue().stream().map(ParkingCandidate::title).toList());
        assertEquals(List.of("Open"), shadowed.getValue().stream().map(ParkingCandidate::title).toList());
        verify(favourites).favouritedMunicipalFacilityIds(USER, Set.of(open.id()));
    }

    @Test
    void channelFetchLimitScalesAndCaps() {
        assertEquals(20, RecommendationApplicationService.channelFetchLimit(10, 50));
        assertEquals(50, RecommendationApplicationService.channelFetchLimit(40, 50));
        assertEquals(100, RecommendationApplicationService.channelFetchLimit(50, 100));
    }

    private RecommendationQuery query(boolean community, boolean municipal, int limit) {
        return new RecommendationQuery(USER, DEST, 1500, limit, community, municipal);
    }

    /** Like the real lookup: the nearest first, and no more than asked for. */
    private void municipalAnswers(FacilityView... nearestFirst) {
        when(municipal.nearby(anyDouble(), anyDouble(), anyInt(), anyInt())).thenAnswer(invocation ->
                Stream.of(nearestFirst).limit(invocation.<Integer>getArgument(3)).toList());
    }

    private static List<String> titles(RecommendationResult result) {
        return result.candidates().stream().map(ParkingCandidate::title).toList();
    }

    private static FacilityView carPark(String name, double lat, MunicipalAccessClassification access) {
        return carPark(name, lat, MunicipalOccupancyFreshness.UNAVAILABLE, null, null, access);
    }

    private static FacilityView carPark(
            String name, double lat, MunicipalOccupancyFreshness freshness, Integer available,
            MunicipalOpenState openState) {
        return carPark(name, lat, freshness, available, openState, MunicipalAccessClassification.PUBLIC);
    }

    private static FacilityView carPark(
            String name, double lat, MunicipalOccupancyFreshness freshness, Integer available,
            MunicipalOpenState openState, MunicipalAccessClassification access) {
        FacilityView view = facility(
                UUID.nameUUIDFromBytes(name.getBytes(StandardCharsets.UTF_8)).toString(),
                name, lat, 27.2, freshness, available, 100);
        return new FacilityView(
                view.id(), view.displayName(), view.operatorName(), view.facilityType(), view.addressText(),
                view.latitude(), view.longitude(), view.capacityTotal(), view.availableSpaces(),
                view.occupiedSpaces(), view.freshness(), view.attribution(), view.sourceLabel(),
                view.lastUpdatedAt(), view.availabilitySource(), access,
                new MunicipalSourceFacts(openState, null, MunicipalHoursAndFees.NONE));
    }

    private static ParkingSpot spot(String id, double lat, double lng, String address) {
        Instant now = NOW;
        return new ParkingSpot(
                UUID.fromString(id),
                USER,
                UUID.fromString("dddddddd-dddd-dddd-dddd-dddddddddddd"),
                lat,
                lng,
                address,
                null,
                false,
                Set.of(VehicleType.SEDAN),
                ParkingContext.STREET_PARKING,
                LegalStatus.LEGAL,
                Set.of(),
                ParkingSpotStatus.VERIFIED,
                1.0,
                1,
                0,
                now.plusSeconds(600),
                now,
                now,
                0L,
                now,
                now.plusSeconds(86400),
                0,
                null,
                null,
                null);
    }

    private static FacilityView facility(
            String id,
            String name,
            double lat,
            double lng,
            MunicipalOccupancyFreshness freshness,
            Integer available,
            Integer capacity) {
        return new FacilityView(
                UUID.fromString(id),
                name,
                "Operator",
                MunicipalFacilityType.OFF_STREET,
                "Addr",
                lat,
                lng,
                capacity,
                available,
                available == null || capacity == null ? null : capacity - available,
                freshness,
                "attr",
                freshness == MunicipalOccupancyFreshness.LIVE ? "IZUM" : "OSM",
                NOW,
                freshness == MunicipalOccupancyFreshness.LIVE ? MunicipalSourceIdentity.IZUM : null,
                MunicipalAccessClassification.PUBLIC);
    }
}
