package com.parkio.parking.externalsource.discovery;

import com.parkio.parking.externalsource.MunicipalOccupancyFreshness;
import com.parkio.parking.externalsource.MunicipalSourceIdentity;
import com.parkio.parking.externalsource.osm.ConflationPolicy;
import com.parkio.parking.externalsource.registry.LinkCandidatePolicy;
import com.parkio.parking.externalsource.registry.LinkCandidateScore;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;

/**
 * Query-time nearby duplicate-presentation policy (DATA-WP-07).
 *
 * <p>Matching reuses {@link LinkCandidatePolicy} hard-conflict and multi-signal rules.
 * Winner selection is a separate decision and never writes registry state.
 */
public final class DiscoveryDuplicatePresentationPolicy {
    public static final String POLICY_VERSION = "discovery-duplicate-presentation-v1";
    public static final String PAIR_IZUM_OSM = "IZUM_OSM";
    public static final String PAIR_IZELMAN_OSM = "IZELMAN_OSM";
    /** Counted only: the reviewed list pairs these two, the rule never compares them. */
    public static final String PAIR_IZELMAN_IZUM = "IZELMAN_IZUM";

    public enum Family {
        IZUM,
        IZELMAN,
        OSM,
        OTHER
    }

    public enum Outcome {
        KEEP,
        SUPPRESS,
        SKIP_UNSUPPORTED_PAIR,
        DISTANCE_ONLY,
        NAME_ONLY,
        HARD_CONFLICT,
        INSUFFICIENT_SIGNALS,
        BELOW_THRESHOLD,
        OUTSIDE_RADIUS
    }

    public record Candidate(
            UUID id,
            Family family,
            String displayName,
            String operatorName,
            String addressText,
            double latitude,
            double longitude,
            Integer capacityTotal,
            com.parkio.parking.externalsource.MunicipalFacilityType facilityType,
            com.parkio.parking.externalsource.MunicipalAccessClassification access,
            MunicipalOccupancyFreshness freshness,
            Object payload) {}

    public record PairDecision(Outcome outcome, String reasonCategory, String sourceFamilyPair) {}

    public enum Event {
        STRONG_DUPLICATE,
        SUPPRESSED,
        HARD_CONFLICT,
        DISTANCE_ONLY,
        NAME_ONLY
    }

    public record Count(String sourceFamilyPair, Event event) {}

    public record ApplyResult<T>(
            List<T> kept, int considered, Map<Count, Integer> counts, boolean overfetchExhausted) {
        public int strongDuplicates() {
            return total(Event.STRONG_DUPLICATE);
        }

        public int suppressed() {
            return total(Event.SUPPRESSED);
        }

        private int total(Event event) {
            return counts.entrySet().stream()
                    .filter(count -> count.getKey().event() == event).mapToInt(Map.Entry::getValue).sum();
        }
    }

    private final double comparisonRadiusMeters;
    private final Set<String> supportedPairs;

    public DiscoveryDuplicatePresentationPolicy(double comparisonRadiusMeters) {
        this(comparisonRadiusMeters, supportedPairsDefault());
    }

    public DiscoveryDuplicatePresentationPolicy(double comparisonRadiusMeters, Set<String> supportedPairs) {
        if (!Double.isFinite(comparisonRadiusMeters) || comparisonRadiusMeters <= 0) {
            throw new IllegalArgumentException("comparisonRadiusMeters must be positive");
        }
        this.comparisonRadiusMeters = comparisonRadiusMeters;
        this.supportedPairs = supportedPairs == null || supportedPairs.isEmpty()
                ? supportedPairsDefault()
                : Set.copyOf(supportedPairs.stream()
                        .filter(Objects::nonNull)
                        .map(value -> value.trim().toUpperCase(Locale.ROOT))
                        .filter(value -> !value.isEmpty())
                        .toList());
    }

    public static Family familyOf(Set<String> linkedSourceKeys, String primarySourceKey) {
        Set<String> keys = MunicipalSourceIdentity.normalizeKeys(linkedSourceKeys);
        if (keys.isEmpty() && primarySourceKey != null && !primarySourceKey.isBlank()) {
            keys = Set.of(primarySourceKey.trim());
        }
        if (keys.stream().anyMatch(MunicipalSourceIdentity::isIzum)) {
            return Family.IZUM;
        }
        if (keys.stream().anyMatch(MunicipalSourceIdentity::isOsm)) {
            return Family.OSM;
        }
        if (keys.stream().anyMatch(MunicipalSourceIdentity::isIzelmanFacilityInventory)) {
            return Family.IZELMAN;
        }
        return Family.OTHER;
    }

    public static boolean supportedPair(Family a, Family b) {
        return (a == Family.OSM && ofTheCity(b)) || (b == Family.OSM && ofTheCity(a));
    }

    private static boolean ofTheCity(Family family) {
        return family == Family.IZUM || family == Family.IZELMAN;
    }

    public PairDecision classify(Candidate left, Candidate right) {
        Objects.requireNonNull(left, "left");
        Objects.requireNonNull(right, "right");
        String pair = pairLabel(left, right);
        if (!supportedPair(left.family(), right.family()) || !this.supportedPairs.contains(pair)) {
            return new PairDecision(Outcome.SKIP_UNSUPPORTED_PAIR, "unsupported_pair", pair);
        }
        // Before the names are compared: nearly every pair of a list is far apart.
        if (ConflationPolicy.haversineMeters(left.latitude(), left.longitude(), right.latitude(), right.longitude())
                > comparisonRadiusMeters) {
            return new PairDecision(Outcome.OUTSIDE_RADIUS, "outside_radius", pair);
        }
        LinkCandidateScore score = LinkCandidatePolicy.evaluate(
                DiscoveryPresentationEvidenceFactory.fromCandidates(left, right));
        if (!score.hardConflicts().isEmpty()) {
            return new PairDecision(Outcome.HARD_CONFLICT, "hard_conflict", pair);
        }
        String reason = score.reasonCategory();
        if ("distance_only".equals(reason)) {
            return new PairDecision(Outcome.DISTANCE_ONLY, reason, pair);
        }
        if ("name_only".equals(reason)) {
            return new PairDecision(Outcome.NAME_ONLY, reason, pair);
        }
        if (score.candidate()) {
            return new PairDecision(Outcome.SUPPRESS, "presentation_duplicate", pair);
        }
        if ("insufficient_signals".equals(reason)) {
            return new PairDecision(Outcome.INSUFFICIENT_SIGNALS, reason, pair);
        }
        return new PairDecision(Outcome.BELOW_THRESHOLD, reason, pair);
    }

    /**
     * Prefer publishable IZUM with LIVE/AGING occupancy, then STALE/missing IZUM, then the city's lists,
     * then OSM, then stable facility-ID order.
     */
    public static Candidate selectWinner(Candidate a, Candidate b) {
        int rankA = winnerRank(a);
        int rankB = winnerRank(b);
        if (rankA != rankB) {
            return rankA < rankB ? a : b;
        }
        return a.id().compareTo(b.id()) <= 0 ? a : b;
    }

    private static int winnerRank(Candidate candidate) {
        if (candidate.family() == Family.IZUM) {
            MunicipalOccupancyFreshness freshness = candidate.freshness();
            if (freshness == MunicipalOccupancyFreshness.LIVE
                    || freshness == MunicipalOccupancyFreshness.AGING) {
                return 1;
            }
            return 2;
        }
        if (candidate.family() == Family.IZELMAN) {
            return 3;
        }
        if (candidate.family() == Family.OSM) {
            return 4;
        }
        return 5;
    }

    public <T> ApplyResult<T> apply(List<Candidate> ordered, int requestedLimit) {
        return apply(ordered, Set.of(), requestedLimit);
    }

    /** The {@code withheld} rows are compared like the others and then left out: they still hide their OSM row. */
    public <T> ApplyResult<T> apply(List<Candidate> ordered, Set<UUID> withheld, int requestedLimit) {
        Objects.requireNonNull(ordered, "ordered");
        if (requestedLimit <= 0) {
            throw new IllegalArgumentException("requestedLimit must be positive");
        }
        Map<Count, Integer> counts = new HashMap<>();
        List<Candidate> kept = new ArrayList<>();
        Set<UUID> suppressed = new HashSet<>();

        for (Candidate candidate : ordered) {
            if (suppressed.contains(candidate.id())) {
                continue;
            }
            boolean dropped = false;
            // Entries never compared with each other (two OSM pins) can all be duplicates of this candidate.
            List<Candidate> replaced = new ArrayList<>();
            for (Candidate existing : kept) {
                PairDecision decision = classify(existing, candidate);
                String pair = decision.sourceFamilyPair();
                switch (decision.outcome()) {
                    case HARD_CONFLICT -> count(counts, pair, Event.HARD_CONFLICT);
                    case DISTANCE_ONLY -> count(counts, pair, Event.DISTANCE_ONLY);
                    case NAME_ONLY -> count(counts, pair, Event.NAME_ONLY);
                    case SUPPRESS -> {
                        count(counts, pair, Event.STRONG_DUPLICATE);
                        Candidate winner = selectWinner(existing, candidate);
                        if (winner.id().equals(existing.id())) {
                            suppressed.add(candidate.id());
                            count(counts, pair, Event.SUPPRESSED);
                            dropped = true;
                        } else {
                            replaced.add(existing);
                        }
                    }
                    default -> {
                        // keep both
                    }
                }
                if (dropped) {
                    break;
                }
            }
            if (dropped) {
                continue;
            }
            if (replaced.isEmpty()) {
                kept.add(candidate);
                continue;
            }
            // The winner takes the place of the nearest entry it replaces.
            kept.set(kept.indexOf(replaced.getFirst()), candidate);
            kept.removeAll(replaced);
            for (Candidate loser : replaced) {
                suppressed.add(loser.id());
                count(counts, pairLabel(loser, candidate), Event.SUPPRESSED);
            }
        }

        for (Candidate candidate : List.copyOf(kept)) {
            if (withheld.contains(candidate.id())) {
                kept.remove(candidate);
                suppressed.add(candidate.id());
                count(counts, PAIR_IZELMAN_IZUM, Event.SUPPRESSED);
            }
        }

        List<T> page = new ArrayList<>(Math.min(requestedLimit, kept.size()));
        for (Candidate candidate : kept) {
            if (page.size() >= requestedLimit) {
                break;
            }
            @SuppressWarnings("unchecked")
            T payload = (T) candidate.payload();
            page.add(payload);
        }
        boolean exhausted = kept.size() <= requestedLimit;
        return new ApplyResult<>(
                page,
                ordered.size(),
                counts,
                exhausted && !suppressed.isEmpty() && page.size() < requestedLimit);
    }

    private static void count(Map<Count, Integer> counts, String pair, Event event) {
        counts.merge(new Count(pair, event), 1, Integer::sum);
    }

    public static int boundedFetchLimit(int requestedLimit, int overfetchFactor, int absoluteMax) {
        if (requestedLimit <= 0 || overfetchFactor < 1 || absoluteMax < 1) {
            throw new IllegalArgumentException("invalid overfetch bounds");
        }
        long scaled = (long) requestedLimit * (long) overfetchFactor;
        return (int) Math.min(absoluteMax, Math.max(requestedLimit, scaled));
    }

    private static String pairLabel(Candidate a, Candidate b) {
        String left = a.family().name();
        String right = b.family().name();
        return left.compareTo(right) <= 0
                ? left + "_" + right
                : right + "_" + left;
    }

    public static Set<String> supportedPairsDefault() {
        return Set.of(PAIR_IZUM_OSM, PAIR_IZELMAN_OSM);
    }

    public static boolean allowlistContains(Set<String> allowlist, String pair) {
        if (allowlist == null || allowlist.isEmpty()) {
            return PAIR_IZUM_OSM.equals(pair);
        }
        return allowlist.stream()
                .map(value -> value == null ? "" : value.trim().toUpperCase(Locale.ROOT))
                .anyMatch(pair::equals);
    }

    public static Comparator<Candidate> stableOrder() {
        return Comparator.comparing(Candidate::id);
    }
}
