package com.parkio.parking.infrastructure.config;

import com.parkio.parking.application.DecisionAuthoritySettings;
import com.parkio.parking.application.DecisionShadowOrchestrator;
import com.parkio.parking.application.ExposureShadowSettings;
import com.parkio.parking.application.ParkingSearchSettings;
import com.parkio.parking.application.MunicipalFacilityQueryService;
import com.parkio.parking.application.MunicipalFacilitySyncService;
import com.parkio.parking.application.MunicipalSourceHealthService;
import com.parkio.parking.application.MunicipalSourceSlaPolicy;
import com.parkio.parking.application.MunicipalTwins;
import com.parkio.parking.application.port.MunicipalDataSourceRepository;
import com.parkio.parking.application.port.MunicipalFacilityRepository;
import com.parkio.parking.application.port.MunicipalOccupancySnapshotRepository;
import com.parkio.parking.application.port.MunicipalSourceSyncRunRepository;
import com.parkio.parking.application.port.MunicipalTwinRepository;
import com.parkio.parking.application.port.OsmImportSupportRepository;
import com.parkio.parking.application.port.ParkingSpotRepository;
import com.parkio.parking.application.port.DecisionAuditWriteObserver;
import com.parkio.parking.application.port.DecisionShadowObserverPort;
import com.parkio.parking.externalsource.MunicipalParkingSourceAdapter;
import com.parkio.parking.externalsource.provider.ParkingProviderRegistry;
import com.parkio.parking.infrastructure.fake.FakeTestMunicipalParkingAdapter;
import com.parkio.parking.infrastructure.izum.IzumMunicipalParkingAdapter;
import com.parkio.parking.infrastructure.metrics.DiscoveryDuplicatePresentationMetrics;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.parking.decision.application.EvidenceCollectionService;
import com.parkio.parking.decision.policy.DecisionEngine;
import com.parkio.parking.decision.port.DecisionAuditPort;
import com.parkio.parking.decision.port.EvidenceCollectionPort;
import com.parkio.parking.domain.ModerationPolicy;
import com.parkio.parking.domain.ParkingSessionStalePolicy;
import java.time.Clock;
import java.util.List;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.scheduling.annotation.EnableScheduling;

/**
 * Infrastructure wiring: a system-UTC {@link Clock}, the application's
 * {@link ParkingSearchSettings} derived from properties (so the application layer
 * stays free of Spring config types), and scheduling for the outbox relay poller.
 */
@Configuration
@EnableConfigurationProperties({
        ParkingProperties.class, GeocodingProperties.class, MunicipalSourceProperties.class,
        RegistryProperties.class, PublicExploreProperties.class,
        com.parkio.parking.application.recommendation.ranking.RankingProperties.class,
        com.parkio.parking.application.recommendation.ranking.shadow.ShadowRankingProperties.class,
        com.parkio.parking.application.recommendation.ranking.evaluation.RankingEvaluationProperties.class
})
@EnableScheduling
public class ParkingInfrastructureConfig {

    @Bean
    public Clock clock() {
        return Clock.systemUTC();
    }

    @Bean
    public ParkingProviderRegistry parkingProviderRegistry(List<MunicipalParkingSourceAdapter> adapters) {
        return new ParkingProviderRegistry(adapters);
    }

    @Bean
    @ConditionalOnProperty(prefix = "parkio.municipal.fake-test", name = "enabled", havingValue = "true")
    public FakeTestMunicipalParkingAdapter fakeTestMunicipalParkingAdapter(ObjectMapper objectMapper) {
        return new FakeTestMunicipalParkingAdapter(objectMapper);
    }

    @Bean
    public MunicipalFacilitySyncService municipalFacilitySyncService(
            List<MunicipalParkingSourceAdapter> adapters,
            MunicipalDataSourceRepository sources,
            MunicipalSourceSyncRunRepository runs,
            com.parkio.parking.application.MunicipalFacilityIngestWriter ingestWriter,
            OsmImportSupportRepository setReconciliation,
            Clock clock,
            MunicipalSourceProperties properties) {
        return new MunicipalFacilitySyncService(
                adapters, sources, runs, ingestWriter, setReconciliation, clock,
                new com.parkio.parking.application.StableRejectedRecords(
                        properties.getSync().getStableRejectedRuns(),
                        properties.getSync().getStableRejectedMaxShare()),
                com.parkio.parking.application.KnownFeedAbsences.parse(properties.getIzum().getKnownAbsences()));
    }

    @Bean
    public com.parkio.parking.application.MunicipalSyncRunRecoveryService municipalSyncRunRecoveryService(
            MunicipalSourceSyncRunRepository runs,
            MunicipalSourceProperties properties,
            com.parkio.parking.infrastructure.metrics.MunicipalSourceMetrics metrics,
            Clock clock) {
        return new com.parkio.parking.application.MunicipalSyncRunRecoveryService(
                runs, properties, metrics, clock);
    }

    @Bean
    public MunicipalSourceHealthService municipalSourceHealthService(
            MunicipalDataSourceRepository sources,
            MunicipalSourceSyncRunRepository runs,
            MunicipalOccupancySnapshotRepository occupancySnapshots,
            Clock clock,
            MunicipalSourceProperties properties) {
        MunicipalSourceProperties.Sla sla = properties.getSla();
        MunicipalSourceSlaPolicy.Thresholds thresholds = new MunicipalSourceSlaPolicy.Thresholds(
                sla.getWarningConsecutiveFailures(),
                sla.getCriticalConsecutiveFailures(),
                sla.getWarningSecondsSinceSuccess(),
                sla.getCriticalSecondsSinceSuccess(),
                sla.getStaleRunningAfterSeconds(),
                sla.getRecoveringWindowSeconds());
        return new MunicipalSourceHealthService(
                sources,
                runs,
                occupancySnapshots,
                clock,
                thresholds,
                properties,
                properties.isEnabled(),
                properties.getIzum().isEnabled(),
                properties.getIzum().isSchedulerEnabled(),
                IzumMunicipalParkingAdapter.SOURCE_KEY);
    }

    @Bean
    public MunicipalTwins municipalTwins(
            MunicipalTwinRepository twins, MunicipalSourceProperties municipalSourceProperties) {
        return new MunicipalTwins(twins, municipalSourceProperties.getDiscovery());
    }

    @Bean
    public MunicipalFacilityQueryService municipalFacilityQueryService(
            MunicipalFacilityRepository facilities,
            MunicipalOccupancySnapshotRepository snapshots,
            MunicipalTwins twins,
            com.parkio.parking.application.port.RoadsideDiscoveryQueryPort roadside,
            MunicipalSourceProperties municipalSourceProperties,
            IzelmanProperties izelmanProperties,
            DiscoveryDuplicatePresentationMetrics discoveryDuplicatePresentationMetrics,
            Clock clock) {
        return new MunicipalFacilityQueryService(
                facilities,
                snapshots,
                twins,
                roadside,
                municipalSourceProperties,
                izelmanProperties,
                discoveryDuplicatePresentationMetrics,
                clock);
    }

    /**
     * Roadside segments reach anonymous Explore only while roadside publication is on: turning it off hides
     * the segments stored as published at once, as it does on the signed-in roadside endpoint.
     */
    @Bean
    @ConditionalOnProperty(prefix = "parkio.public-explore", name = "enabled", havingValue = "true")
    public com.parkio.parking.application.PublicExploreQueryService publicExploreQueryService(
            MunicipalFacilityRepository facilities,
            MunicipalOccupancySnapshotRepository snapshots,
            com.parkio.parking.application.port.RoadsideDiscoveryQueryPort roadside,
            MunicipalTwins twins,
            PublicExploreProperties properties,
            IzelmanProperties izelman,
            Clock clock) {
        return new com.parkio.parking.application.PublicExploreQueryService(
                facilities, snapshots,
                izelman.isRoadsidePublicationEnabled() ? roadside : NO_PUBLISHED_ROADSIDE,
                twins, properties, clock);
    }

    private static final com.parkio.parking.application.port.RoadsideDiscoveryQueryPort NO_PUBLISHED_ROADSIDE =
            new com.parkio.parking.application.port.RoadsideDiscoveryQueryPort() {
                @Override
                public long countNearby(
                        double lat, double lng, int radiusMeters, java.util.Set<java.util.UUID> withheldIds) {
                    return 0L;
                }

                @Override
                public java.util.List<RoadsideSegment> nearby(
                        double lat, double lng, int radiusMeters, int limit,
                        java.util.Set<java.util.UUID> withheldIds) {
                    return java.util.List.of();
                }

                @Override
                public java.util.Optional<RoadsideSegment> published(java.util.UUID id) {
                    return java.util.Optional.empty();
                }
            };

    @Bean
    public ParkingSearchSettings parkingSearchSettings(ParkingProperties properties) {
        return new ParkingSearchSettings(
                properties.getSearch().getDefaultRadiusMeters(),
                properties.getSearch().getDefaultResultLimit(),
                properties.getSearch().getMaxRadiusMeters(),
                properties.getSearch().getMaxResultLimit());
    }

    @Bean
    public com.parkio.parking.application.SpotRuleSettings spotRuleSettings(ParkingProperties properties) {
        return new com.parkio.parking.application.SpotRuleSettings(
                properties.getVerification().isSingleReportHides(),
                properties.getClaim().getUndoWindow(),
                properties.getSuspension().isEndOpenSpots(),
                properties.getModeration().isConfirmRejectionAfterEnd());
    }

    @Bean
    public ModerationPolicy moderationPolicy(ParkingProperties properties) {
        ParkingProperties.Moderation moderation = properties.getModeration();
        return new ModerationPolicy(
                moderation.getActiveDuration(),
                moderation.getValidationTimeout(),
                moderation.getValidationRetryBackoff(),
                moderation.getMaxValidationAttempts(),
                moderation.getReviewTimeout(),
                moderation.getMaxPublishableAge());
    }

    @Bean
    public ParkingSessionStalePolicy parkingSessionStalePolicy(ParkingProperties properties) {
        ParkingProperties.Session session = properties.getSession();
        return new ParkingSessionStalePolicy(
                session.getConfirmAfter(),
                session.getReminder2After(),
                session.getAutoCompleteAfter());
    }

    /**
     * Pure Decision Engine + fail-safe shadow orchestrator. Enabled only when
     * {@code parkio.parking.decision.shadow-enabled=true} (default false).
     * Successful evaluations append immutable audit snapshots via {@link DecisionAuditPort}.
     */
    @Bean
    public DecisionShadowOrchestrator decisionShadowOrchestrator(
            ParkingProperties properties,
            DecisionShadowObserverPort observer,
            DecisionAuditPort auditPort,
            DecisionAuditWriteObserver auditWriteObserver) {
        return new DecisionShadowOrchestrator(
                properties.getDecision().isShadowEnabled(),
                new DecisionEngine(),
                new EvidenceCollectionService(),
                observer,
                auditPort,
                auditWriteObserver);
    }

    /**
     * Validated WP-05.8 authority settings. Defaults disabled / 0% canary.
     * Unsupported policy versions fail startup safely.
     */
    @Bean
    public DecisionAuthoritySettings decisionAuthoritySettings(ParkingProperties properties) {
        ParkingProperties.Authority authority = properties.getDecision().getAuthority();
        return new DecisionAuthoritySettings(
                authority.isEnabled(),
                authority.getCanaryPercentage(),
                authority.getPolicyVersion());
    }

    @Bean
    public DecisionEngine decisionEngine() {
        return new DecisionEngine();
    }

    @Bean
    public EvidenceCollectionPort evidenceCollectionPort() {
        return new EvidenceCollectionService();
    }

    @Bean
    public ExposureShadowSettings exposureShadowSettings(ParkingProperties properties) {
        ParkingProperties.ExposureShadow exposure = properties.getExposureShadow();
        return new ExposureShadowSettings(
                exposure.isEnabled(),
                exposure.getSamplePercent(),
                exposure.getTimeBudgetMillis());
    }
}
