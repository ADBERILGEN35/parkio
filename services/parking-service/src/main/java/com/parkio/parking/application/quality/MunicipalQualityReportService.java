package com.parkio.parking.application.quality;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.parking.application.MunicipalSourceHealthService;
import com.parkio.parking.application.MunicipalSourceSlaPolicy;
import com.parkio.parking.application.port.MunicipalDataSourceRepository;
import com.parkio.parking.application.port.MunicipalQualityReportQueryPort;
import com.parkio.parking.application.port.MunicipalSourceSyncRunRepository;
import com.parkio.parking.externalsource.MunicipalSourceIdentity;
import com.parkio.parking.externalsource.registry.MunicipalQualityReportPolicy;
import com.parkio.parking.infrastructure.config.MunicipalSourceProperties;
import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Assembles the operator municipal quality/coverage report (DATA-WP-15).
 *
 * <p>Read-only: never starts a sync, import, conflation or linking operation. Reports coverage
 * and freshness facts only — no aggregate quality score, trust score, linking readiness or
 * production-readiness verdict is derived here or downstream.
 */
@Service
@Transactional(readOnly = true)
public class MunicipalQualityReportService {
    private final MunicipalQualityReportQueryPort queries;
    private final MunicipalSourceHealthService healthService;
    private final MunicipalSourceProperties properties;
    private final MunicipalDataSourceRepository sources;
    private final MunicipalSourceSyncRunRepository runs;
    private final MunicipalDistrictCoverageAssembler districtCoverage;
    private final Clock clock;
    private final ObjectMapper objectMapper;

    public MunicipalQualityReportService(
            MunicipalQualityReportQueryPort queries,
            MunicipalSourceHealthService healthService,
            MunicipalSourceProperties properties,
            MunicipalDataSourceRepository sources,
            MunicipalSourceSyncRunRepository runs,
            MunicipalDistrictCoverageAssembler districtCoverage,
            Clock clock,
            ObjectMapper objectMapper) {
        this.queries = queries;
        this.healthService = healthService;
        this.properties = properties;
        this.sources = sources;
        this.runs = runs;
        this.districtCoverage = districtCoverage;
        this.clock = clock;
        this.objectMapper = objectMapper;
    }

    public MunicipalQualityReport overallReport() {
        return overallReport(MunicipalQualityReportPolicy.OCCUPANCY_SOURCE_KEYS);
    }

    /** The report with its occupancy sections in the given order; the İZUM section is found by its key. */
    MunicipalQualityReport overallReport(List<String> occupancySourceKeys) {
        Instant generatedAt = clock.instant();
        long activeFacilities = queries.countActiveFacilities();
        Thresholds izum = thresholds(MunicipalSourceIdentity.IZUM);
        List<SourceQualitySummary> summaries = MunicipalQualityReportPolicy.REPORTED_SOURCE_KEYS.stream()
                .map(sourceKey -> summary(sourceKey, activeFacilities))
                .toList();
        List<OccupancyQualitySection> occupancy = occupancySourceKeys.stream()
                .map(sourceKey -> occupancySection(sourceKey, generatedAt))
                .toList();
        return new MunicipalQualityReport(
                MunicipalQualityReportPolicy.POLICY_VERSION,
                generatedAt,
                activeFacilities,
                summaries,
                osmSection(),
                izumSection(sectionOf(occupancy, MunicipalSourceIdentity.IZUM)),
                integrity(),
                districtCoverage.assemble(generatedAt, izum.aging(), izum.stale()),
                occupancy);
    }

    public SourceQualityDetail sourceReport(String sourceKey, Integer limit) {
        if (!MunicipalQualityReportPolicy.isSupported(sourceKey)) {
            throw new UnknownQualityReportSourceException("unsupported source key: " + sourceKey);
        }
        int resolvedLimit = resolveLimit(limit);
        Instant generatedAt = clock.instant();
        long activeFacilities = queries.countActiveFacilities();
        boolean osm = MunicipalSourceIdentity.isOsm(sourceKey);
        OccupancyQualitySection occupancy = osm ? null : occupancySection(sourceKey, generatedAt);
        return new SourceQualityDetail(
                MunicipalQualityReportPolicy.POLICY_VERSION,
                generatedAt,
                summary(sourceKey, activeFacilities),
                osm ? osmSection() : null,
                MunicipalSourceIdentity.isIzum(sourceKey) ? izumSection(occupancy) : null,
                resolvedLimit,
                recentRuns(sourceKey, resolvedLimit),
                occupancy);
    }

    private int resolveLimit(Integer limit) {
        MunicipalSourceProperties.Ops ops = properties.getOps();
        if (limit == null) {
            return ops.getRecentRunLimitDefault();
        }
        int max = ops.getRecentRunLimitMax();
        if (limit < 1 || limit > max) {
            throw new IllegalArgumentException("limit must be between 1 and " + max);
        }
        return limit;
    }

    private SourceQualitySummary summary(String sourceKey, long totalActiveFacilities) {
        boolean osm = MunicipalSourceIdentity.isOsm(sourceKey);
        Switches switches = switches(sourceKey);
        boolean sourceEnabled = switches.sourceEnabled();
        boolean schedulerEnabled = switches.schedulerEnabled();
        boolean publicationEnabled = osm
                ? properties.getOsm().isPublicationEnabled()
                : true;

        MunicipalSourceHealthService.Snapshot snapshot =
                healthService.snapshot(sourceKey, sourceEnabled, schedulerEnabled);
        MunicipalSourceSlaPolicy.Evaluation evaluation = snapshot.evaluation();

        long activeFacilities = queries.countActiveFacilitiesBySourceKey(sourceKey);
        return new SourceQualitySummary(
                sourceKey,
                MunicipalSourceIdentity.familyOf(sourceKey),
                snapshot.operatingMode().name(),
                snapshot.municipalEnabled(),
                snapshot.sourceEnabled(),
                snapshot.schedulerEnabled(),
                publicationEnabled,
                snapshot.operationalState().name(),
                evaluation.lastRunStatus(),
                evaluation.lastRunAt(),
                evaluation.lastSuccessAt(),
                evaluation.secondsSinceSuccess(),
                evaluation.consecutiveFailures(),
                evaluation.failuresInWindow(),
                evaluation.staleRunningOperations(),
                evaluation.lastFailureCategory(),
                snapshot.occupancyFreshness().name(),
                activeFacilities,
                queries.countActiveLinksBySourceKey(sourceKey),
                CoverageMetric.of(activeFacilities, totalActiveFacilities),
                provenanceCoverage(sourceKey, activeFacilities));
    }

    private List<ProvenanceFieldCoverage> provenanceCoverage(String sourceKey, long activeFacilities) {
        Map<String, Long> covered = new LinkedHashMap<>();
        for (MunicipalQualityReportQueryPort.FieldCoverage row : queries.provenanceCoverageBySource(sourceKey)) {
            if (MunicipalQualityReportPolicy.ALLOWED_PROVENANCE_FIELDS.contains(row.fieldName())) {
                covered.merge(row.fieldName(), row.covered(), Long::sum);
            }
        }
        List<ProvenanceFieldCoverage> rows = new ArrayList<>();
        for (String field : MunicipalQualityReportPolicy.PROVENANCE_FIELD_ORDER) {
            rows.add(ProvenanceFieldCoverage.of(field, covered.getOrDefault(field, 0L), activeFacilities));
        }
        return List.copyOf(rows);
    }

    private OsmQualitySection osmSection() {
        long activeFacilities = queries.countActiveFacilitiesBySourceKey(MunicipalSourceIdentity.OSM);
        Map<String, Long> outcomes = labelOutcomes();
        long nameBearing = MunicipalQualityReportPolicy.NAME_BEARING_OUTCOMES.stream()
                .mapToLong(outcome -> outcomes.getOrDefault(outcome, 0L))
                .sum();
        return new OsmQualitySection(
                properties.getOsm().isImportEnabled(),
                properties.getOsm().isSchedulerEnabled(),
                properties.getOsm().isPublicationEnabled(),
                properties.getOsm().getClipVersion(),
                properties.getOsm().getLabelPolicy(),
                activeFacilities,
                CoverageMetric.of(nameBearing, activeFacilities),
                queries.technicalLabelCount(),
                queries.staleNameMismatchCount(),
                queries.countOsmOccupancy(),
                CoverageMetric.of(queries.countOsmNullAvailability(), activeFacilities),
                outcomes,
                normalizeImportReport(queries.latestOsmImportQualityReportJson()));
    }

    private Map<String, Long> labelOutcomes() {
        Map<String, Long> outcomes = new LinkedHashMap<>();
        long unknown = 0;
        for (MunicipalQualityReportQueryPort.LabelOutcomeCount row : queries.labelOutcomeHistogram()) {
            if (row.outcome() != null
                    && MunicipalQualityReportPolicy.KNOWN_LABEL_OUTCOMES.contains(row.outcome())) {
                outcomes.merge(row.outcome(), row.total(), Long::sum);
            } else {
                unknown += row.total();
            }
        }
        if (unknown > 0) {
            outcomes.put("unknown", unknown);
        }
        return Map.copyOf(outcomes);
    }

    private OccupancyQualitySection occupancySection(String sourceKey, Instant now) {
        Thresholds thresholds = thresholds(sourceKey);
        Switches switches = switches(sourceKey);
        long activeFacilities = queries.countActiveFacilitiesBySourceKey(sourceKey);
        MunicipalQualityReportQueryPort.OccupancyFreshness freshness =
                queries.countOccupancyFreshnessBuckets(sourceKey, thresholds.aging(), thresholds.stale(), now);
        return new OccupancyQualitySection(
                sourceKey,
                MunicipalSourceIdentity.familyOf(sourceKey),
                switches.sourceEnabled(),
                switches.schedulerEnabled(),
                thresholds.aging(),
                thresholds.stale(),
                activeFacilities,
                freshness.total(),
                CoverageMetric.of(freshness.live(), activeFacilities),
                CoverageMetric.of(freshness.aging(), activeFacilities),
                CoverageMetric.of(freshness.stale(), activeFacilities),
                CoverageMetric.of(freshness.availabilityExposed(), activeFacilities));
    }

    /** The section of one source, found by its key so that the order of the occupancy list does not matter. */
    static OccupancyQualitySection sectionOf(List<OccupancyQualitySection> sections, String sourceKey) {
        return sections.stream()
                .filter(section -> section.sourceKey().equals(sourceKey))
                .findFirst()
                .orElseThrow(() -> new IllegalStateException("no occupancy section for " + sourceKey));
    }

    /** The İZUM section keeps its earlier shape for readers of {@code izum}. */
    private static IzumQualitySection izumSection(OccupancyQualitySection izum) {
        return new IzumQualitySection(
                izum.enabled(),
                izum.schedulerEnabled(),
                izum.agingAfterSeconds(),
                izum.staleAfterSeconds(),
                izum.activeFacilities(),
                izum.facilitiesWithOccupancy(),
                izum.liveCoverage(),
                izum.agingCoverage(),
                izum.staleCoverage(),
                izum.availabilityExposedCoverage());
    }

    private record Thresholds(long aging, long stale) {}

    /**
     * A source's freshness thresholds come from its registry row, as public freshness does. Without a
     * row, every part of the report uses the same defaults (the İZUM section used to compute with 0 and 0
     * while district coverage used 300 and 900).
     */
    private Thresholds thresholds(String sourceKey) {
        Optional<MunicipalDataSourceRepository.Source> source = sources.findBySourceKey(sourceKey);
        return new Thresholds(
                source.map(MunicipalDataSourceRepository.Source::agingAfterSeconds)
                        .orElse(MunicipalQualityReportPolicy.DEFAULT_AGING_AFTER_SECONDS),
                source.map(MunicipalDataSourceRepository.Source::staleAfterSeconds)
                        .orElse(MunicipalQualityReportPolicy.DEFAULT_STALE_AFTER_SECONDS));
    }

    private record Switches(boolean sourceEnabled, boolean schedulerEnabled) {}

    /**
     * OSM stays "on" for ops when publication or import is enabled (hosted-beta leave-on keeps
     * import=false while publication=true). A live feed uses its own enable and scheduler flags.
     */
    private Switches switches(String sourceKey) {
        String family = MunicipalSourceIdentity.familyOf(sourceKey);
        return switch (family) {
            case MunicipalSourceIdentity.FAMILY_OSM -> new Switches(
                    properties.getOsm().isImportEnabled() || properties.getOsm().isPublicationEnabled(),
                    properties.getOsm().isSchedulerEnabled());
            case MunicipalSourceIdentity.FAMILY_ISPARK -> new Switches(
                    properties.getIspark().isEnabled(), properties.getIspark().isSchedulerEnabled());
            case MunicipalSourceIdentity.FAMILY_ANPARK -> new Switches(
                    properties.getAnpark().isEnabled(), properties.getAnpark().isSchedulerEnabled());
            case MunicipalSourceIdentity.FAMILY_KONYA -> new Switches(
                    properties.getKonya().isEnabled(), properties.getKonya().isSchedulerEnabled());
            case MunicipalSourceIdentity.FAMILY_KAYSERI -> new Switches(
                    properties.getKayseri().isEnabled(), properties.getKayseri().isSchedulerEnabled());
            default -> new Switches(
                    properties.getIzum().isEnabled(), properties.getIzum().isSchedulerEnabled());
        };
    }

    private IntegrityGuardrails integrity() {
        MunicipalQualityReportQueryPort.IntegrityCounts counts = queries.integrityCounts();
        return new IntegrityGuardrails(
                counts.duplicateSourceLinkGroups(),
                counts.duplicateProvenanceGroups(),
                counts.linkCandidates(),
                counts.pendingLinkCandidates(),
                counts.linkReviewDecisions(),
                counts.facilityAliases(),
                counts.tariffPlans(),
                counts.activeTariffAssignments(),
                counts.izelmanLinkedActiveFacilities(),
                counts.osmOccupancySnapshots());
    }

    private List<RecentSyncRunSummary> recentRuns(String sourceKey, int limit) {
        Optional<UUID> sourceId = sources.findBySourceKey(sourceKey)
                .map(MunicipalDataSourceRepository.Source::id);
        if (sourceId.isEmpty()) {
            return List.of();
        }
        return runs.findRecentCompleted(sourceId.get(), limit).stream()
                .map(run -> new RecentSyncRunSummary(
                        run.status(), run.errorCategory(), run.startedAt(), run.completedAt()))
                .toList();
    }

    /** Copies only allow-listed keys; unknown keys, oversized maps and unknown outcomes are dropped. */
    private NormalizedQualityReport normalizeImportReport(Optional<String> json) {
        if (json.isEmpty() || json.get().isBlank()) {
            return NormalizedQualityReport.empty();
        }
        JsonNode root;
        try {
            root = objectMapper.readTree(json.get());
        } catch (Exception unparseable) {
            return NormalizedQualityReport.empty();
        }
        if (root == null || !root.isObject()) {
            return NormalizedQualityReport.empty();
        }
        return new NormalizedQualityReport(
                true,
                readLong(root, "named"),
                readLong(root, "unnamed"),
                readLong(root, "capacityKnown"),
                readText(root, "clipVersion"),
                readText(root, "labelPolicyVersion"),
                readCounts(root, "rejectReasons", MunicipalQualityReportPolicy.MAX_REJECT_REASON_KEYS, false),
                readCounts(root, "labelOutcomes", MunicipalQualityReportPolicy.KNOWN_LABEL_OUTCOMES.size(), true));
    }

    private static Long readLong(JsonNode root, String key) {
        JsonNode node = allowListed(root, key);
        return node != null && node.isNumber() ? node.asLong() : null;
    }

    private static String readText(JsonNode root, String key) {
        JsonNode node = allowListed(root, key);
        if (node == null || !node.isTextual()) {
            return null;
        }
        String value = node.asText();
        return value.length() > MunicipalQualityReportPolicy.MAX_TEXT_LENGTH
                ? value.substring(0, MunicipalQualityReportPolicy.MAX_TEXT_LENGTH)
                : value;
    }

    private static Map<String, Long> readCounts(
            JsonNode root, String key, int maxKeys, boolean knownOutcomesOnly) {
        JsonNode node = allowListed(root, key);
        if (node == null || !node.isObject()) {
            return Map.of();
        }
        Map<String, Long> counts = new LinkedHashMap<>();
        Iterator<String> names = node.fieldNames();
        while (names.hasNext() && counts.size() < maxKeys) {
            String name = names.next();
            if (knownOutcomesOnly
                    && !MunicipalQualityReportPolicy.KNOWN_LABEL_OUTCOMES.contains(name)) {
                continue;
            }
            JsonNode value = node.get(name);
            if (value == null || !value.isNumber()) {
                continue;
            }
            String boundedName = name.length() > MunicipalQualityReportPolicy.MAX_TEXT_LENGTH
                    ? name.substring(0, MunicipalQualityReportPolicy.MAX_TEXT_LENGTH)
                    : name;
            counts.put(boundedName, value.asLong());
        }
        return Map.copyOf(counts);
    }

    private static JsonNode allowListed(JsonNode root, String key) {
        if (!MunicipalQualityReportPolicy.ALLOWED_QUALITY_REPORT_KEYS.contains(key)) {
            return null;
        }
        return root.get(key);
    }
}
