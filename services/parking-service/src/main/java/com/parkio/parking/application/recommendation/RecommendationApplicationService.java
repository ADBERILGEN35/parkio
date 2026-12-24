package com.parkio.parking.application.recommendation;

import com.parkio.parking.application.MunicipalFacilityQueryService;
import com.parkio.parking.application.MunicipalFacilityQueryService.FacilityView;
import com.parkio.parking.application.ParkingApplicationService;
import com.parkio.parking.application.command.SearchNearbyQuery;
import com.parkio.parking.application.port.FavouriteFacilityLookupPort;
import com.parkio.parking.application.recommendation.ranking.DeterministicParkingCandidateRanker;
import com.parkio.parking.application.recommendation.ranking.ParkingCandidateRanker;
import com.parkio.parking.application.recommendation.ranking.RankingContext;
import com.parkio.parking.application.recommendation.ranking.RankingMetrics;
import com.parkio.parking.application.recommendation.ranking.RankingProperties;
import com.parkio.parking.application.recommendation.ranking.RankingStatus;
import com.parkio.parking.application.recommendation.ranking.RankingVersion;
import com.parkio.parking.application.recommendation.ranking.shadow.ShadowRankingOrchestrator;
import com.parkio.parking.application.recommendation.ranking.evaluation.RankingEvaluationService;
import com.parkio.parking.domain.ParkingSpot;
import com.parkio.parking.domain.exception.ParkingErrorCode;
import com.parkio.parking.domain.exception.ParkingException;
import com.parkio.parking.domain.place.Destination;
import com.parkio.parking.externalsource.MunicipalOpenState;
import com.parkio.parking.externalsource.registry.CanonicalFieldPrecedencePolicy;
import java.time.Clock;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionException;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Executor;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.Supplier;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionOperations;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Dual-inventory recommendation orchestration (WP-SPA-05 / WP-SPA-06).
 *
 * <p>Composes community and municipal nearby paths into {@link ParkingCandidate}
 * views, then applies deterministic ranking when enabled. Ranking does not own
 * inventory fetching. Favourite lookup is fail-open and never marks inventory
 * degraded.
 */
@Service
public class RecommendationApplicationService {

    private static final Logger log = LoggerFactory.getLogger(RecommendationApplicationService.class);

    /** Per-channel overfetch so neither inventory starves the merge. */
    static final int CHANNEL_FETCH_MULTIPLIER = 2;
    static final int MAX_COMMUNITY_FETCH = 50;
    static final int MAX_MUNICIPAL_FETCH = 100;

    /**
     * Both inventory channels share this budget. A channel still running at the deadline counts as
     * DEGRADED so a slow query or a pool wait cannot hold the request (and its caller) without
     * limit; the pool's own connection timeout is 2 s.
     */
    static final Duration CHANNEL_BUDGET = Duration.ofSeconds(3);

    /**
     * Default of {@code parkio.spa.recommendations.channel-max-in-flight}. Channel work abandoned at
     * the deadline cannot be interrupted and keeps its pooled connection until its query ends. At
     * most this many tasks per channel may run (abandoned ones included); beyond it the channel is
     * DEGRADED at once, so both channels together hold at most 4 of the 8 pooled connections. What to
     * settle before the flag goes on is listed in docs/architecture/wp-spa-05-recommendations-api.md.
     */
    static final int DEFAULT_CHANNEL_MAX_IN_FLIGHT = 2;

    /**
     * Default of {@code parkio.spa.recommendations.query-timeout}: how long the inventory queries of one
     * channel may at least run in the database, counted from the moment they have a connection. Equal to
     * {@link #CHANNEL_BUDGET}, so {@link #boundedReads} cuts off only work whose request has already given
     * up on it, and frees that work's connection and permit.
     */
    static final String DEFAULT_QUERY_TIMEOUT = "3s";

    private static final Duration CAPACITY_LOG_INTERVAL = Duration.ofMinutes(1);

    private final Duration channelBudget;
    private final int channelMaxInFlight;
    private final Semaphore communityPermits;
    private final Semaphore municipalPermits;
    private final CapacityRefusals communityRefusals = new CapacityRefusals("community");
    private final CapacityRefusals municipalRefusals = new CapacityRefusals("municipal");

    private static final Comparator<ParkingCandidate> BASELINE_ORDER =
            Comparator.comparingInt(ParkingCandidate::distanceMeters)
                    .thenComparing(c -> c.channel().name())
                    .thenComparing(ParkingCandidate::refId);

    private final ParkingApplicationService communityParking;
    private final MunicipalFacilityQueryService municipalFacilities;
    private final FavouriteFacilityLookupPort favouriteLookup;
    private final ParkingCandidateRanker ranker;
    private final RankingProperties rankingProperties;
    private final RankingMetrics rankingMetrics;
    private final ShadowRankingOrchestrator shadowRankingOrchestrator;
    private final RankingEvaluationService rankingEvaluationService;
    private final Clock clock;
    private final RecommendationMetrics metrics;
    private final Executor executor;
    private final TransactionOperations inventoryReads;

    @Autowired
    public RecommendationApplicationService(
            ParkingApplicationService communityParking,
            MunicipalFacilityQueryService municipalFacilities,
            FavouriteFacilityLookupPort favouriteLookup,
            ParkingCandidateRanker ranker,
            RankingProperties rankingProperties,
            RankingMetrics rankingMetrics,
            ShadowRankingOrchestrator shadowRankingOrchestrator,
            RankingEvaluationService rankingEvaluationService,
            Clock clock,
            RecommendationMetrics metrics,
            PlatformTransactionManager transactionManager,
            @Value("${parkio.spa.recommendations.channel-max-in-flight:" + DEFAULT_CHANNEL_MAX_IN_FLIGHT + "}")
                    int channelMaxInFlight,
            @Value("${parkio.spa.recommendations.query-timeout:" + DEFAULT_QUERY_TIMEOUT + "}")
                    Duration queryTimeout) {
        this(
                communityParking,
                municipalFacilities,
                favouriteLookup,
                ranker,
                rankingProperties,
                rankingMetrics,
                shadowRankingOrchestrator,
                rankingEvaluationService,
                clock,
                metrics,
                Executors.newVirtualThreadPerTaskExecutor(),
                CHANNEL_BUDGET,
                channelMaxInFlight,
                boundedReads(transactionManager, queryTimeout));
    }

    RecommendationApplicationService(
            ParkingApplicationService communityParking,
            MunicipalFacilityQueryService municipalFacilities,
            FavouriteFacilityLookupPort favouriteLookup,
            ParkingCandidateRanker ranker,
            RankingProperties rankingProperties,
            RankingMetrics rankingMetrics,
            ShadowRankingOrchestrator shadowRankingOrchestrator,
            RankingEvaluationService rankingEvaluationService,
            Clock clock,
            RecommendationMetrics metrics,
            Executor executor) {
        this(
                communityParking,
                municipalFacilities,
                favouriteLookup,
                ranker,
                rankingProperties,
                rankingMetrics,
                shadowRankingOrchestrator,
                rankingEvaluationService,
                clock,
                metrics,
                executor,
                CHANNEL_BUDGET,
                DEFAULT_CHANNEL_MAX_IN_FLIGHT,
                TransactionOperations.withoutTransaction());
    }

    RecommendationApplicationService(
            ParkingApplicationService communityParking,
            MunicipalFacilityQueryService municipalFacilities,
            FavouriteFacilityLookupPort favouriteLookup,
            ParkingCandidateRanker ranker,
            RankingProperties rankingProperties,
            RankingMetrics rankingMetrics,
            ShadowRankingOrchestrator shadowRankingOrchestrator,
            RankingEvaluationService rankingEvaluationService,
            Clock clock,
            RecommendationMetrics metrics,
            Executor executor,
            Duration channelBudget,
            int channelMaxInFlight,
            TransactionOperations inventoryReads) {
        if (channelMaxInFlight < 1) {
            throw new IllegalArgumentException("parkio.spa.recommendations.channel-max-in-flight must be at least 1");
        }
        this.channelBudget = channelBudget;
        this.channelMaxInFlight = channelMaxInFlight;
        this.communityPermits = new Semaphore(channelMaxInFlight);
        this.municipalPermits = new Semaphore(channelMaxInFlight);
        this.communityParking = communityParking;
        this.municipalFacilities = municipalFacilities;
        this.favouriteLookup = favouriteLookup;
        this.ranker = ranker;
        this.rankingProperties = rankingProperties;
        this.rankingMetrics = rankingMetrics;
        this.shadowRankingOrchestrator = shadowRankingOrchestrator;
        this.rankingEvaluationService = rankingEvaluationService;
        this.clock = clock;
        this.metrics = metrics;
        this.executor = executor;
        this.inventoryReads = inventoryReads;
    }

    /**
     * One read-only transaction per channel with a deadline. The deadline covers every query in it, JPA
     * and JDBC alike: each statement gets the time that is left, and PostgreSQL cancels the one that
     * exceeds it.
     *
     * <p>Every statement gets the time that is left in whole seconds, and for a JPA query that starts
     * later in the transaction it can be rounded down: 1.3 s become 1 s. Neither channel runs such a query
     * today. The transaction still gets one second more than the timeout, so that whatever a channel runs,
     * a query that ends within the timeout is never cancelled. One that does not is cancelled less than two
     * seconds after it, counted from the moment the channel has its connection.
     *
     * <p>A JPA query that starts in the last half second of the transaction gets no limit at all, because its
     * time is rounded to 0. A channel should run its JPA query first, as the community channel does.
     */
    static TransactionOperations boundedReads(PlatformTransactionManager transactionManager, Duration queryTimeout) {
        if (queryTimeout == null || queryTimeout.isZero() || queryTimeout.isNegative()) {
            throw new IllegalArgumentException("parkio.spa.recommendations.query-timeout must be positive");
        }
        TransactionTemplate reads = new TransactionTemplate(transactionManager);
        reads.setReadOnly(true);
        reads.setTimeout(Math.toIntExact(queryTimeout.plusSeconds(1).minusNanos(1).toSeconds() + 1));
        return reads;
    }

    public RecommendationResult recommend(RecommendationQuery raw) {
        long started = System.nanoTime();
        RecommendationQuery query = normalize(raw);
        Destination destination = query.destination();

        ChannelFetch communityFetch = query.includeCommunity()
                ? fetchCommunityAsync(query)
                : ChannelFetch.disabled();
        ChannelFetch municipalFetch = query.includeMunicipal()
                ? fetchMunicipalAsync(query)
                : ChannelFetch.disabled();

        long deadline = System.nanoTime() + channelBudget.toNanos();
        communityFetch.await(deadline);
        municipalFetch.await(deadline);

        int requestedFailures = 0;
        int requestedSuccesses = 0;
        if (query.includeCommunity()) {
            if (communityFetch.failed()) {
                requestedFailures++;
            } else {
                requestedSuccesses++;
            }
        }
        if (query.includeMunicipal()) {
            if (municipalFetch.failed()) {
                requestedFailures++;
            } else {
                requestedSuccesses++;
            }
        }

        if (requestedFailures > 0 && requestedSuccesses == 0) {
            metrics.record(
                    true,
                    true,
                    0,
                    0,
                    0,
                    query.radiusMeters(),
                    query.limit(),
                    System.nanoTime() - started);
            log.warn(
                    "recommendation both inventories unavailable radiusBucket={} limitBucket={}",
                    RecommendationMetrics.radiusBucket(query.radiusMeters()),
                    RecommendationMetrics.limitBucket(query.limit()));
            throw new ParkingException(
                    ParkingErrorCode.RECOMMENDATION_INVENTORIES_UNAVAILABLE,
                    "Parking inventories are temporarily unavailable.");
        }

        List<ParkingCandidate> merged = new ArrayList<>();
        merged.addAll(communityFetch.candidates());
        merged.addAll(municipalFetch.candidates());
        merged.sort(BASELINE_ORDER);

        List<ParkingCandidate> withBaseline = new ArrayList<>(merged.size());
        for (int i = 0; i < merged.size(); i++) {
            withBaseline.add(ParkingCandidateMapper.withBaselineOrder(merged.get(i), i));
        }

        RankingProperties.RankingConfiguration config = rankingProperties.snapshot();
        Set<UUID> favouriteIds = lookupFavourites(query, withBaseline, config);

        ParkingCandidateRanker.RankingOutcome outcome = applyRanking(
                destination, query, withBaseline, favouriteIds, config);

        List<ParkingCandidate> limited = outcome.ranked().stream()
                .limit(query.limit())
                .toList();

        boolean partial = requestedFailures > 0;
        List<RecommendationReason> warnings = partial
                ? List.of(RecommendationReason.of(RecommendationReasonCode.INVENTORY_DEGRADED))
                : List.of();

        RecommendationResult result = new RecommendationResult(
                destination,
                clock.instant(),
                partial,
                communityFetch.status(),
                municipalFetch.status(),
                limited,
                warnings,
                outcome.version(),
                outcome.status(),
                null);

        UUID evaluationId = null;
        if (rankingEvaluationService != null) {
            evaluationId = rankingEvaluationService.maybeCreateEvaluation(
                    limited,
                    outcome.version(),
                    outcome.status(),
                    partial,
                    query.radiusMeters(),
                    config.distanceCapMeters(),
                    query.requesterUserId());
            if (evaluationId != null) {
                result = new RecommendationResult(
                        result.destination(),
                        result.generatedAt(),
                        result.partial(),
                        result.communityStatus(),
                        result.municipalStatus(),
                        result.candidates(),
                        result.warnings(),
                        result.rankingVersion(),
                        result.rankingStatus(),
                        evaluationId);
            }
        }

        metrics.record(
                partial,
                false,
                communityFetch.candidates().size(),
                municipalFetch.candidates().size(),
                limited.size(),
                query.radiusMeters(),
                query.limit(),
                System.nanoTime() - started);

        if (!limited.isEmpty()) {
            rankingMetrics.recordTopChannel(limited.getFirst().channel().name());
            if (limited.getFirst().score() != null) {
                rankingMetrics.recordScoreBucket(limited.getFirst().score());
            }
        }

        // WP-SPA-14: async shadow only — never blocks the public response path.
        if (shadowRankingOrchestrator != null) {
            shadowRankingOrchestrator.maybeEvaluateAsync(
                    outcome.status(),
                    outcome.version(),
                    limited,
                    partial,
                    query.radiusMeters(),
                    config.distanceCapMeters(),
                    evaluationId,
                    executor);
        }

        log.info(
                "recommendation complete partial={} community={} municipal={} results={} ranking={} radiusBucket={} limitBucket={}",
                partial,
                communityFetch.status(),
                municipalFetch.status(),
                limited.size(),
                outcome.status(),
                RecommendationMetrics.radiusBucket(query.radiusMeters()),
                RecommendationMetrics.limitBucket(query.limit()));

        return result;
    }

    private Set<UUID> lookupFavourites(
            RecommendationQuery query,
            List<ParkingCandidate> candidates,
            RankingProperties.RankingConfiguration config) {
        if (!config.enabled() || !config.favouritesEnabled()) {
            return Set.of();
        }
        Set<UUID> municipalIds = new HashSet<>();
        for (ParkingCandidate candidate : candidates) {
            if (candidate.channel() != ParkingCandidateChannel.MUNICIPAL_FACILITY) {
                continue;
            }
            try {
                municipalIds.add(UUID.fromString(candidate.refId()));
            } catch (IllegalArgumentException ignored) {
                // skip malformed ref
            }
        }
        if (municipalIds.isEmpty()) {
            return Set.of();
        }
        return favouriteLookup.favouritedMunicipalFacilityIds(query.requesterUserId(), municipalIds);
    }

    private ParkingCandidateRanker.RankingOutcome applyRanking(
            Destination destination,
            RecommendationQuery query,
            List<ParkingCandidate> withBaseline,
            Set<UUID> favouriteIds,
            RankingProperties.RankingConfiguration config) {
        long rankingStarted = System.nanoTime();
        RankingContext context = new RankingContext(
                destination,
                query.requesterUserId(),
                query.radiusMeters(),
                withBaseline,
                favouriteIds,
                config);
        try {
            ParkingCandidateRanker.RankingOutcome outcome = ranker.rank(context);
            if (outcome.status() == RankingStatus.APPLIED) {
                recordShadow(withBaseline, outcome.ranked());
            }
            rankingMetrics.recordApplied(
                    outcome.version(), outcome.status(), System.nanoTime() - rankingStarted);
            return outcome;
        } catch (RuntimeException ex) {
            log.warn(
                    "recommendation ranking failed; falling back to distance baseline type={}",
                    ex.getClass().getSimpleName());
            List<ParkingCandidate> fallback = DeterministicParkingCandidateRanker.baselineOrder(withBaseline)
                    .stream()
                    .map(c -> new ParkingCandidate(
                            c.id(),
                            c.channel(),
                            c.refId(),
                            c.title(),
                            c.latitude(),
                            c.longitude(),
                            c.distanceMeters(),
                            c.availability(),
                            c.sourceLabel(),
                            c.baselineOrder(),
                            c.reasons(),
                            null,
                            null,
                            RankingVersion.DISTANCE_BASELINE_V1.name()))
                    .toList();
            ParkingCandidateRanker.RankingOutcome outcome = new ParkingCandidateRanker.RankingOutcome(
                    fallback, RankingVersion.DISTANCE_BASELINE_V1, RankingStatus.FALLBACK);
            rankingMetrics.recordApplied(
                    outcome.version(), outcome.status(), System.nanoTime() - rankingStarted);
            return outcome;
        }
    }

    private void recordShadow(List<ParkingCandidate> baselineOrdered, List<ParkingCandidate> ranked) {
        if (baselineOrdered.isEmpty() || ranked.isEmpty()) {
            return;
        }
        boolean top1Changed = !baselineOrdered.getFirst().id().equals(ranked.getFirst().id());
        Set<String> baselineTop3 = new HashSet<>();
        Set<String> rankedTop3 = new HashSet<>();
        for (int i = 0; i < Math.min(3, baselineOrdered.size()); i++) {
            baselineTop3.add(baselineOrdered.get(i).id());
        }
        for (int i = 0; i < Math.min(3, ranked.size()); i++) {
            rankedTop3.add(ranked.get(i).id());
        }
        int overlap = 0;
        for (String id : rankedTop3) {
            if (baselineTop3.contains(id)) {
                overlap++;
            }
        }
        rankingMetrics.recordShadow(top1Changed, overlap);
    }

    static RecommendationQuery normalize(RecommendationQuery raw) {
        if (raw == null) {
            throw new ParkingException(ParkingErrorCode.INVALID_DESTINATION, "Destination is required.");
        }
        if (raw.destination() == null) {
            throw new ParkingException(ParkingErrorCode.INVALID_DESTINATION, "Destination is required.");
        }
        int radius = raw.radiusMeters() <= 0
                ? RecommendationQuery.DEFAULT_RADIUS_METERS
                : raw.radiusMeters();
        if (radius < RecommendationQuery.MIN_RADIUS_METERS
                || radius > RecommendationQuery.MAX_RADIUS_METERS) {
            throw new ParkingException(
                    ParkingErrorCode.INVALID_RECOMMENDATION_RADIUS,
                    "radiusMeters must be between "
                            + RecommendationQuery.MIN_RADIUS_METERS
                            + " and "
                            + RecommendationQuery.MAX_RADIUS_METERS);
        }
        int limit = raw.limit() <= 0 ? RecommendationQuery.DEFAULT_LIMIT : raw.limit();
        if (limit < RecommendationQuery.MIN_LIMIT || limit > RecommendationQuery.MAX_LIMIT) {
            throw new ParkingException(
                    ParkingErrorCode.INVALID_RECOMMENDATION_LIMIT,
                    "limit must be between "
                            + RecommendationQuery.MIN_LIMIT
                            + " and "
                            + RecommendationQuery.MAX_LIMIT);
        }
        if (!raw.includeCommunity() && !raw.includeMunicipal()) {
            throw new ParkingException(
                    ParkingErrorCode.INVENTORY_SELECTION_REQUIRED,
                    "At least one inventory channel must be enabled.");
        }
        return new RecommendationQuery(
                raw.requesterUserId(),
                raw.destination(),
                radius,
                limit,
                raw.includeCommunity(),
                raw.includeMunicipal());
    }

    static int channelFetchLimit(int globalLimit, int max) {
        long scaled = (long) globalLimit * CHANNEL_FETCH_MULTIPLIER;
        return (int) Math.min(Math.max(scaled, globalLimit), max);
    }

    private ChannelFetch fetchCommunityAsync(RecommendationQuery query) {
        return startCapped(communityPermits, communityRefusals, () -> {
                    int fetchLimit = channelFetchLimit(query.limit(), MAX_COMMUNITY_FETCH);
                    SearchNearbyQuery nearby = SearchNearbyQuery.destinationLookup(
                            query.requesterUserId(),
                            query.destination().latitude(),
                            query.destination().longitude(),
                            (double) query.radiusMeters(),
                            fetchLimit);
                    List<ParkingSpot> spots = communityParking.searchNearby(nearby);
                    return spots.stream()
                            .map(spot -> ParkingCandidateMapper.fromCommunity(
                                    spot,
                                    query.destination().latitude(),
                                    query.destination().longitude()))
                            .toList();
                });
    }

    private ChannelFetch fetchMunicipalAsync(RecommendationQuery query) {
        return startCapped(municipalPermits, municipalRefusals, () -> nearestUsableCarParks(query).stream()
                .map(facility -> ParkingCandidateMapper.fromMunicipal(
                        facility,
                        query.destination().latitude(),
                        query.destination().longitude()))
                .toList());
    }

    /**
     * Unusable car parks on a full page may hide usable ones a little farther away, so the lookup then runs once
     * more with the largest page.
     */
    private List<FacilityView> nearestUsableCarParks(RecommendationQuery query) {
        int wanted = channelFetchLimit(query.limit(), MAX_MUNICIPAL_FETCH);
        List<FacilityView> nearest = nearestCarParks(query, wanted);
        List<FacilityView> usable = usable(nearest);
        if (nearest.size() == wanted && usable.size() < wanted && wanted < MAX_MUNICIPAL_FETCH) {
            usable = usable(nearestCarParks(query, MAX_MUNICIPAL_FETCH));
        }
        return usable.stream().limit(wanted).toList();
    }

    private List<FacilityView> nearestCarParks(RecommendationQuery query, int limit) {
        return municipalFacilities.nearby(
                query.destination().latitude(), query.destination().longitude(), query.radiusMeters(), limit);
    }

    /**
     * Without the car parks that the city calls closed now (an old reading does not say so any more) and those for
     * others only: the answer has no word for who may use a car park.
     */
    private static List<FacilityView> usable(List<FacilityView> carParks) {
        return carParks.stream()
                .filter(carPark -> carPark.facts().openState() != MunicipalOpenState.CLOSED)
                .filter(carPark -> !CanonicalFieldPrecedencePolicy.isRestrictive(carPark.accessClassification()))
                .toList();
    }

    private ChannelFetch startCapped(
            Semaphore permits, CapacityRefusals refusals, Supplier<List<ParkingCandidate>> work) {
        if (!permits.tryAcquire()) {
            refusals.record(channelMaxInFlight);
            return ChannelFetch.unavailable();
        }
        try {
            // The permit is released when the work really ends, not at the request deadline. The
            // future is never cancelled: a cancelled task that had not started would never run its
            // finally block, and the permit would be lost.
            return ChannelFetch.pending(CompletableFuture.supplyAsync(() -> {
                try {
                    return inventoryReads.execute(status -> work.get());
                } finally {
                    permits.release();
                }
            }, executor));
        } catch (RuntimeException ex) {
            permits.release();
            throw ex;
        }
    }

    int availablePermits(ParkingCandidateChannel channel) {
        return channel == ParkingCandidateChannel.COMMUNITY_SPOT
                ? communityPermits.availablePermits()
                : municipalPermits.availablePermits();
    }

    /** Refused channel starts, logged at most once a minute per channel with the count since the last line. */
    private static final class CapacityRefusals {
        private final String channel;
        private final AtomicLong refusedSinceLog = new AtomicLong();
        private final AtomicLong nextLogAtNanos = new AtomicLong(System.nanoTime());

        CapacityRefusals(String channel) {
            this.channel = channel;
        }

        void record(int maxInFlight) {
            refusedSinceLog.incrementAndGet();
            long now = System.nanoTime();
            long next = nextLogAtNanos.get();
            if (now - next >= 0 && nextLogAtNanos.compareAndSet(next, now + CAPACITY_LOG_INTERVAL.toNanos())) {
                log.warn(
                        "recommendation inventory channel at capacity channel={} maxInFlight={} refused={}",
                        channel,
                        maxInFlight,
                        refusedSinceLog.getAndSet(0));
            }
        }
    }

    private static final class ChannelFetch {
        private final InventoryChannelStatus disabledStatus;
        private final CompletableFuture<List<ParkingCandidate>> future;
        private InventoryChannelStatus status;
        private List<ParkingCandidate> candidates = List.of();
        private boolean failed;

        private ChannelFetch(
                InventoryChannelStatus disabledStatus, CompletableFuture<List<ParkingCandidate>> future) {
            this.disabledStatus = disabledStatus;
            this.future = future;
            this.status = disabledStatus != null ? disabledStatus : InventoryChannelStatus.EMPTY;
        }

        static ChannelFetch unavailable() {
            ChannelFetch fetch = new ChannelFetch(null, null);
            fetch.degrade();
            return fetch;
        }

        static ChannelFetch disabled() {
            return new ChannelFetch(InventoryChannelStatus.DISABLED, null);
        }

        static ChannelFetch pending(CompletableFuture<List<ParkingCandidate>> future) {
            return new ChannelFetch(null, future);
        }

        void await(long deadlineNanos) {
            if (future == null) {
                return;
            }
            try {
                long remaining = Math.max(0L, deadlineNanos - System.nanoTime());
                List<ParkingCandidate> result = future.get(remaining, TimeUnit.NANOSECONDS);
                this.candidates = result == null ? List.of() : List.copyOf(result);
                this.status = candidates.isEmpty()
                        ? InventoryChannelStatus.EMPTY
                        : InventoryChannelStatus.AVAILABLE;
                this.failed = false;
            } catch (TimeoutException ex) {
                log.warn("recommendation inventory channel timed out");
                degrade();
            } catch (InterruptedException ex) {
                Thread.currentThread().interrupt();
                degrade();
            } catch (ExecutionException | RuntimeException ex) {
                Throwable cause = (ex instanceof ExecutionException || ex instanceof CompletionException)
                                && ex.getCause() != null
                        ? ex.getCause()
                        : ex;
                log.warn(
                        "recommendation inventory channel failed type={}",
                        cause.getClass().getSimpleName());
                degrade();
            }
        }

        private void degrade() {
            this.candidates = List.of();
            this.status = InventoryChannelStatus.DEGRADED;
            this.failed = true;
        }

        InventoryChannelStatus status() {
            return status;
        }

        List<ParkingCandidate> candidates() {
            return candidates;
        }

        boolean failed() {
            return failed;
        }
    }
}
