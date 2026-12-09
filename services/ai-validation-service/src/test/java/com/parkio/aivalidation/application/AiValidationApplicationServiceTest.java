package com.parkio.aivalidation.application;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.parkio.aivalidation.application.event.MediaUploadedEvent;
import com.parkio.aivalidation.application.event.ParkingSpotCreatedEvent;
import com.parkio.aivalidation.application.event.ParkingSpotModerationRetryRequestedEvent;
import com.parkio.aivalidation.application.port.AiValidationOwnerFence;
import com.parkio.aivalidation.application.port.AiValidationResultRepository;
import com.parkio.aivalidation.application.port.InboxEventRepository;
import com.parkio.aivalidation.application.port.OutboxEventAppender;
import com.parkio.aivalidation.domain.AiValidationResult;
import com.parkio.aivalidation.domain.AiValidationStatus;
import com.parkio.aivalidation.domain.ContentClassification;
import com.parkio.aivalidation.domain.ContentRiskClassifier;
import com.parkio.aivalidation.domain.DeterministicAiValidator;
import com.parkio.aivalidation.domain.event.AiValidationCompletedEvent;
import com.parkio.aivalidation.domain.exception.AiValidationException;
import com.parkio.aivalidation.infrastructure.config.VisionProperties;
import com.parkio.aivalidation.infrastructure.vision.ClaimedRegion;
import com.parkio.aivalidation.infrastructure.vision.MediaContentException;
import com.parkio.aivalidation.infrastructure.vision.MediaContentFetcher;
import com.parkio.aivalidation.infrastructure.vision.VisionContentRiskClassifier;
import com.parkio.aivalidation.infrastructure.vision.VisionMetrics;
import com.parkio.aivalidation.infrastructure.vision.VisionProviderClient;
import com.parkio.aivalidation.infrastructure.vision.VisionProviderException;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.TransactionException;
import org.springframework.transaction.support.AbstractPlatformTransactionManager;
import org.springframework.transaction.support.DefaultTransactionStatus;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Behavioural unit tests for {@link AiValidationApplicationService} using in-memory
 * fake ports and the real (deterministic) placeholder validator — no Spring, no DB.
 */
class AiValidationApplicationServiceTest {

    private static final Instant NOW = Instant.parse("2026-06-08T12:00:00Z");

    private FakeResultRepository results;
    private FakeInbox inbox;
    private FakeOutbox outbox;
    private AiValidationApplicationService service;
    private TransactionTemplate transactionTemplate;

    @BeforeEach
    void setUp() {
        results = new FakeResultRepository();
        inbox = new FakeInbox();
        outbox = new FakeOutbox();
        transactionTemplate = new TransactionTemplate(new NoopTransactionManager());
        service = new AiValidationApplicationService(results, inbox, outbox,
                new DeterministicAiValidator(), new AiValidationOwnerFence() {
                    @Override public boolean admitWrite(java.util.UUID userId) { return true; }
                    @Override public void holdForErasure(java.util.UUID userId) {}
                }, Clock.fixed(NOW, ZoneOffset.UTC), transactionTemplate);
    }

    @Test
    void mediaUploadedEventCreatesValidationResult() {
        UUID mediaId = UUID.randomUUID();

        service.handleMediaUploaded(new MediaUploadedEvent(
                UUID.randomUUID(), mediaId, UUID.randomUUID(), "image/jpeg", 1024, "abc", NOW));

        assertThat(results.byId).hasSize(1);
        AiValidationResult result = results.byId.values().iterator().next();
        assertThat(result.mediaId()).isEqualTo(mediaId);
        assertThat(result.parkingSpotId()).isEmpty();
    }

    @Test
    void parkingSpotCreatedEventCreatesResultLinkedToSpot() {
        UUID mediaId = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();

        service.handleParkingSpotCreated(new ParkingSpotCreatedEvent(
                UUID.randomUUID(), spotId, UUID.randomUUID(), mediaId, 41.0, 29.0, "ACTIVE", NOW));

        assertThat(results.byId).hasSize(1);
        AiValidationResult result = results.byId.values().iterator().next();
        assertThat(result.mediaId()).isEqualTo(mediaId);
        assertThat(result.parkingSpotId()).contains(spotId);
    }

    @Test
    void duplicateEventIsSkippedViaInbox() {
        MediaUploadedEvent event = new MediaUploadedEvent(
                UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(), "image/png", 2048, "xyz", NOW);

        service.handleMediaUploaded(event);
        service.handleMediaUploaded(event); // redelivery

        assertThat(results.byId).hasSize(1);
    }

    @Test
    void completionEventIsEmittedWithDerivedStatus() {
        UUID mediaId = UUID.randomUUID();

        service.handleMediaUploaded(new MediaUploadedEvent(
                UUID.randomUUID(), mediaId, UUID.randomUUID(), "image/jpeg", 1024, "abc", NOW));

        assertThat(outbox.events).hasSize(1);
        AiValidationCompletedEvent emitted = outbox.events.get(0);
        assertThat(emitted.mediaId()).isEqualTo(mediaId);
        // Fail-closed default classifier → WARNING until a vision adapter is wired.
        assertThat(emitted.status()).isEqualTo(com.parkio.aivalidation.domain.AiValidationStatus.WARNING);
        assertThat(emitted.occurredAt()).isEqualTo(NOW);
    }

    @Test
    void resultStoresVehicleFitEstimatesAndFindings() {
        service.handleMediaUploaded(new MediaUploadedEvent(
                UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(), "image/jpeg", 1024, "abc", NOW));

        AiValidationResult result = results.byId.values().iterator().next();
        assertThat(result.vehicleFitEstimates()).isNotEmpty();
        assertThat(result.findings()).isNotEmpty();
        assertThat(result.vehicleFitEstimates()).allSatisfy(v ->
                assertThat(v.fitScore()).isBetween(0, 100));
    }

    @Test
    void manualValidationStoresResultAndRecordsRequester() {
        UUID mediaId = UUID.randomUUID();
        UUID moderator = UUID.randomUUID();

        AiValidationResult result = service.createManualValidation(mediaId, moderator);

        assertThat(results.byId).containsKey(result.id());
        assertThat(result.requestedByUserId()).contains(moderator);
        assertThat(outbox.events).hasSize(1);
    }

    @Test
    void manualValidationNeverNamesASpotForConsumersToAct() {
        UUID mediaId = UUID.randomUUID();
        useClassifier(new AtomicReference<>(
                ContentClassification.semantic(ContentRiskClassifier.Verdict.LIKELY_PARKING, "CLEAR_USABLE_SPACE")));

        AiValidationResult result = service.createManualValidation(mediaId, UUID.randomUUID());

        assertThat(result.parkingSpotId()).isEmpty();
        assertThat(outbox.events).singleElement().satisfies(event -> {
            assertThat(event.mediaId()).isEqualTo(mediaId);
            assertThat(event.parkingSpotId()).isNull();
        });
    }

    @Test
    void transientProviderFailureOnSpotCreationEmitsNothingSoParkingRetries() {
        AtomicReference<ContentClassification> next =
                new AtomicReference<>(ContentClassification.infrastructure("timeout"));
        useClassifier(next);
        UUID mediaId = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();
        UUID createdEventId = UUID.randomUUID();

        service.handleParkingSpotCreated(new ParkingSpotCreatedEvent(
                createdEventId, spotId, UUID.randomUUID(), mediaId, 41.0, 29.0, "ACTIVE", NOW));

        assertThat(outbox.events).isEmpty();
        assertThat(results.findByParkingSpotId(spotId)).hasSize(1);
        assertThat(inbox.alreadyProcessed(createdEventId)).isTrue();

        next.set(ContentClassification.semantic(ContentRiskClassifier.Verdict.LIKELY_PARKING, "CLEAR_USABLE_SPACE"));
        service.handleModerationRetryRequested(new ParkingSpotModerationRetryRequestedEvent(
                UUID.randomUUID(), spotId, UUID.randomUUID(), mediaId, 1, NOW.plusSeconds(300), NOW));

        assertThat(outbox.events).singleElement().satisfies(event -> {
            assertThat(event.parkingSpotId()).isEqualTo(spotId);
            assertThat(event.status()).isEqualTo(AiValidationStatus.PASSED);
        });
    }

    @Test
    void retryAfterAStoredTemporaryFailureAsksTheProviderAgainAndSendsItsAnswer() {
        AtomicInteger providerCalls = new AtomicInteger();
        AtomicReference<RuntimeException> providerFailure = new AtomicReference<>(
                new VisionProviderException(VisionProviderException.Category.TIMEOUT, "timeout"));
        VisionProviderClient provider = new VisionProviderClient() {
            @Override
            public String providerId() {
                return "claude";
            }

            @Override
            public String modelId() {
                return "test-model";
            }

            @Override
            public VisionAnalysis analyze(byte[] imageBytes, String contentType, ClaimedRegion claimedRegion) {
                providerCalls.incrementAndGet();
                RuntimeException failure = providerFailure.get();
                if (failure != null) {
                    throw failure;
                }
                return new VisionAnalysis("LIKELY_PARKING", 0.92, "CLEAR_USABLE_SPACE");
            }
        };
        MediaContentFetcher fetcher = mediaId -> new MediaContentFetcher.MediaContent(
                new byte[] {(byte) 0xFF, (byte) 0xD8, (byte) 0xFF, 1}, "image/jpeg");
        useRealVisionClassifier(fetcher, provider);
        UUID mediaId = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();

        service.handleParkingSpotCreated(new ParkingSpotCreatedEvent(
                UUID.randomUUID(), spotId, UUID.randomUUID(), mediaId, 41.0, 29.0, "ACTIVE", NOW));

        assertThat(outbox.events).isEmpty();
        assertThat(results.findByParkingSpotId(spotId)).singleElement()
                .satisfies(stored -> assertThat(stored.status()).isEqualTo(AiValidationStatus.WARNING));

        providerFailure.set(null);
        service.handleModerationRetryRequested(new ParkingSpotModerationRetryRequestedEvent(
                UUID.randomUUID(), spotId, UUID.randomUUID(), mediaId, 1, NOW.plusSeconds(300), NOW));

        assertThat(providerCalls.get()).isEqualTo(2);
        assertThat(outbox.events).singleElement().satisfies(event -> {
            assertThat(event.parkingSpotId()).isEqualTo(spotId);
            assertThat(event.status()).isEqualTo(AiValidationStatus.PASSED);
        });
    }

    @Test
    void anUndecodablePhotoOnSpotCreationIsAnsweredAtOnce() {
        AtomicInteger providerCalls = new AtomicInteger();
        VisionProviderClient provider = new VisionProviderClient() {
            @Override
            public String providerId() {
                return "claude";
            }

            @Override
            public String modelId() {
                return "test-model";
            }

            @Override
            public VisionAnalysis analyze(byte[] imageBytes, String contentType, ClaimedRegion claimedRegion) {
                providerCalls.incrementAndGet();
                return new VisionAnalysis("LIKELY_PARKING", 0.92, "CLEAR_USABLE_SPACE");
            }
        };
        MediaContentFetcher fetcher = mediaId -> {
            throw new MediaContentException(MediaContentException.Reason.UNDECODABLE, "unable to decode image");
        };
        useRealVisionClassifier(fetcher, provider);
        UUID spotId = UUID.randomUUID();

        service.handleParkingSpotCreated(new ParkingSpotCreatedEvent(
                UUID.randomUUID(), spotId, UUID.randomUUID(), UUID.randomUUID(), 41.0, 29.0, "ACTIVE", NOW));

        assertThat(providerCalls.get()).isZero();
        assertThat(outbox.events).singleElement().satisfies(event -> {
            assertThat(event.parkingSpotId()).isEqualTo(spotId);
            assertThat(event.status()).isEqualTo(AiValidationStatus.WARNING);
        });
    }

    @Test
    void transientProviderFailureOnRetryIsStillAnsweredForReview() {
        useClassifier(new AtomicReference<>(ContentClassification.infrastructure("http_5xx")));
        UUID spotId = UUID.randomUUID();

        service.handleModerationRetryRequested(new ParkingSpotModerationRetryRequestedEvent(
                UUID.randomUUID(), spotId, UUID.randomUUID(), UUID.randomUUID(), 1, NOW.plusSeconds(300), NOW));

        assertThat(outbox.events).singleElement().satisfies(event -> {
            assertThat(event.parkingSpotId()).isEqualTo(spotId);
            assertThat(event.status()).isEqualTo(AiValidationStatus.WARNING);
        });
    }

    @Test
    void permanentProviderFailureOnSpotCreationIsFinal() {
        for (String reason : List.of("http_4xx", "refusal", "max_tokens", "malformed_response",
                "media_not_found", "media_too_large", "media_unsupported_type", "media_undecodable",
                "unexpected")) {
            outbox.events.clear();
            useClassifier(new AtomicReference<>(ContentClassification.infrastructure(reason)));
            UUID spotId = UUID.randomUUID();

            service.handleParkingSpotCreated(new ParkingSpotCreatedEvent(
                    UUID.randomUUID(), spotId, UUID.randomUUID(), UUID.randomUUID(), 41.0, 29.0, "ACTIVE", NOW));

            assertThat(outbox.events).as("reason %s", reason).singleElement().satisfies(event -> {
                assertThat(event.parkingSpotId()).isEqualTo(spotId);
                assertThat(event.status()).isEqualTo(AiValidationStatus.WARNING);
            });
        }
    }

    @Test
    void transientFailureOfAnUploadWithoutSpotIsStillEmitted() {
        useClassifier(new AtomicReference<>(ContentClassification.infrastructure("media_unavailable")));

        service.handleMediaUploaded(new MediaUploadedEvent(
                UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(), "image/jpeg", 1024, "abc", NOW));

        assertThat(outbox.events).singleElement()
                .satisfies(event -> assertThat(event.status()).isEqualTo(AiValidationStatus.WARNING));
    }

    @Test
    void getByIdThrowsWhenMissing() {
        assertThatThrownBy(() -> service.getById(UUID.randomUUID()))
                .isInstanceOf(AiValidationException.class);
    }

    @Test
    void providerClassifyRunsOutsideActiveDatabaseTransaction() {
        AtomicBoolean classifySawActiveTx = new AtomicBoolean(true);
        AtomicInteger classifyCalls = new AtomicInteger();
        ContentRiskClassifier classifier = mediaId -> {
            classifyCalls.incrementAndGet();
            classifySawActiveTx.set(TransactionSynchronizationManager.isActualTransactionActive());
            return ContentRiskClassifier.Verdict.LIKELY_PARKING;
        };
        service = new AiValidationApplicationService(results, inbox, outbox,
                new DeterministicAiValidator(classifier), new AiValidationOwnerFence() {
                    @Override public boolean admitWrite(java.util.UUID userId) { return true; }
                    @Override public void holdForErasure(java.util.UUID userId) {}
                }, Clock.fixed(NOW, ZoneOffset.UTC),
                transactionTemplate);

        service.handleMediaUploaded(new MediaUploadedEvent(
                UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(), "image/jpeg", 1024, "abc", NOW));

        assertThat(classifyCalls.get()).isEqualTo(1);
        assertThat(classifySawActiveTx.get()).isFalse();
        assertThat(results.byId).hasSize(1);
        assertThat(inbox.txDepthDuringClaim.get()).isGreaterThan(0);
    }

    private void useRealVisionClassifier(MediaContentFetcher fetcher, VisionProviderClient provider) {
        VisionContentRiskClassifier classifier = new VisionContentRiskClassifier(fetcher, provider, results,
                new VisionProperties(), new VisionMetrics(new SimpleMeterRegistry(), provider.providerId()),
                Clock.fixed(NOW, ZoneOffset.UTC));
        service = new AiValidationApplicationService(results, inbox, outbox,
                new DeterministicAiValidator(classifier), new AiValidationOwnerFence() {
                    @Override public boolean admitWrite(java.util.UUID userId) { return true; }
                    @Override public void holdForErasure(java.util.UUID userId) {}
                }, Clock.fixed(NOW, ZoneOffset.UTC), transactionTemplate);
    }

    private void useClassifier(AtomicReference<ContentClassification> next) {
        ContentRiskClassifier classifier = new ContentRiskClassifier() {
            @Override
            public Verdict classify(UUID mediaId) {
                return next.get().verdict();
            }

            @Override
            public ContentClassification classifyDetailed(UUID mediaId) {
                return next.get();
            }
        };
        service = new AiValidationApplicationService(results, inbox, outbox,
                new DeterministicAiValidator(classifier), new AiValidationOwnerFence() {
                    @Override public boolean admitWrite(java.util.UUID userId) { return true; }
                    @Override public void holdForErasure(java.util.UUID userId) {}
                }, Clock.fixed(NOW, ZoneOffset.UTC), transactionTemplate);
    }

    // --- fakes -------------------------------------------------------------

    private static final class FakeResultRepository implements AiValidationResultRepository {
        private final Map<UUID, AiValidationResult> byId = new HashMap<>();

        @Override
        public AiValidationResult save(AiValidationResult result) {
            byId.put(result.id(), result);
            return result;
        }

        @Override
        public Optional<AiValidationResult> findById(UUID id) {
            return Optional.ofNullable(byId.get(id));
        }

        @Override
        public List<AiValidationResult> findByMediaId(UUID mediaId) {
            return byId.values().stream().filter(r -> r.mediaId().equals(mediaId)).toList();
        }

        @Override
        public List<AiValidationResult> findByParkingSpotId(UUID parkingSpotId) {
            return byId.values().stream()
                    .filter(r -> r.parkingSpotId().map(parkingSpotId::equals).orElse(false))
                    .toList();
        }
    }

    private static final class FakeInbox implements InboxEventRepository {
        private final java.util.Set<UUID> claimed = java.util.concurrent.ConcurrentHashMap.newKeySet();
        private final AtomicInteger txDepthDuringClaim = new AtomicInteger();

        @Override
        public boolean alreadyProcessed(UUID eventId) {
            return claimed.contains(eventId);
        }

        @Override
        public boolean tryClaim(UUID eventId, String eventType, Instant processedAt) {
            if (TransactionSynchronizationManager.isActualTransactionActive()) {
                txDepthDuringClaim.incrementAndGet();
            }
            return claimed.add(eventId);
        }
    }

    private static final class FakeOutbox implements OutboxEventAppender {
        private final List<AiValidationCompletedEvent> events = new ArrayList<>();

        @Override
        public void append(AiValidationCompletedEvent event) {
            events.add(event);
        }
    }

    /** Minimal TM so TransactionTemplate marks synchronization active during Phase A/C. */
    private static final class NoopTransactionManager extends AbstractPlatformTransactionManager {
        @Override
        protected Object doGetTransaction() {
            return new Object();
        }

        @Override
        protected void doBegin(Object transaction, TransactionDefinition definition)
                throws TransactionException {
            // no-op
        }

        @Override
        protected void doCommit(DefaultTransactionStatus status) throws TransactionException {
            // no-op
        }

        @Override
        protected void doRollback(DefaultTransactionStatus status) throws TransactionException {
            // no-op
        }
    }
}
