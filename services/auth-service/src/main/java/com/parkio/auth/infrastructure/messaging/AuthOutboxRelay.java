package com.parkio.auth.infrastructure.messaging;

import com.parkio.platform.messaging.EventEnvelope;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.auth.application.event.UserRestoredEvent;
import com.parkio.auth.application.event.UserSuspendedEvent;
import com.parkio.auth.domain.event.UserErasureRequestedEvent;
import com.parkio.auth.domain.event.UserErasureRestoreReplayRequestedEvent;
import com.parkio.auth.domain.event.UserRegisteredEvent;
import com.parkio.auth.domain.event.UserRegistrationRestartedEvent;
import com.parkio.auth.domain.event.UserSessionsRevokedEvent;
import com.parkio.auth.infrastructure.config.KafkaTopicsConfig;
import com.parkio.auth.infrastructure.persistence.entity.OutboxEventEntity;
import com.parkio.auth.infrastructure.persistence.jpa.OutboxEventJpaRepository;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.DistributionSummary;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Timer;
import io.opentelemetry.context.Context;
import io.opentelemetry.context.Scope;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.TimeUnit;
import org.apache.kafka.clients.producer.ProducerRecord;
import org.apache.kafka.common.errors.RetriableException;
import org.apache.kafka.common.header.Header;
import org.apache.kafka.common.header.internals.RecordHeader;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.kafka.core.KafkaProducerException;
import org.springframework.kafka.core.KafkaTemplate;
import org.springframework.kafka.support.SendResult;
import com.parkio.platform.tracing.KafkaTraceContextSupport;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

/**
 * In-process transactional-outbox relay for auth-service. Polls unpublished
 * {@code outbox_events}, wraps each in the transport envelope and publishes it to Kafka
 * keyed by the aggregate id, then marks the row published — only after the broker ack
 * (ai-context/06, kafka-transport.md). At-least-once: if the ack succeeds but the
 * transaction does not commit, the row is re-sent and the consumer deduplicates by
 * {@code eventId}. Rows are never deleted.
 *
 * <p>Auth-specific by design ({@code UserRegistered} and {@code UserSessionsRevoked} → {@code parkio.auth.user},
 * {@code UserSuspended}/{@code UserRestored} → {@code parkio.moderation.action}, erasure events →
 * {@code parkio.privacy.erasure}), but written in a reusable style. Disable with
 * {@code parkio.kafka.relay.enabled=false}.
 */
@Component
@ConditionalOnProperty(name = "parkio.kafka.relay.enabled", havingValue = "true", matchIfMissing = true)
public class AuthOutboxRelay {

    private static final Logger log = LoggerFactory.getLogger(AuthOutboxRelay.class);

    private final OutboxEventJpaRepository outbox;
    private final KafkaTemplate<String, Object> kafkaTemplate;
    private final ObjectMapper objectMapper;
    private final int batchSize;
    private final long sendTimeoutMs;
    private final int maxAttempts;
    private final Duration maxTransientDeferral;
    private final Counter publishFailedCounter;
    private final Counter deadLetteredCounter;
    private final Counter publishSuccessCounter;
    private final Timer publishTimer;
    private final DistributionSummary batchSizeSummary;
    /** Present only in the recovery-replay command context (N11). */
    private final RecoveryReplayOutboxScope recoveryScope;

    @Autowired
    public AuthOutboxRelay(OutboxEventJpaRepository outbox,
                           KafkaTemplate<String, Object> kafkaTemplate,
                           ObjectMapper objectMapper,
                           MeterRegistry registry,
                           ObjectProvider<RecoveryReplayOutboxScope> recoveryScope,
                           @Value("${parkio.kafka.relay.batch-size:100}") int batchSize,
                           @Value("${parkio.kafka.relay.send-timeout-ms:10000}") long sendTimeoutMs,
                           @Value("${parkio.kafka.relay.max-attempts:10}") int maxAttempts,
                           @Value("${parkio.kafka.relay.max-transient-deferral-ms:900000}") long maxTransientDeferralMs) {
        this(outbox, kafkaTemplate, objectMapper, registry, recoveryScope.getIfAvailable(), batchSize, sendTimeoutMs,
                maxAttempts, maxTransientDeferralMs);
    }

    public AuthOutboxRelay(OutboxEventJpaRepository outbox,
                           KafkaTemplate<String, Object> kafkaTemplate,
                           ObjectMapper objectMapper,
                           MeterRegistry registry,
                           int batchSize,
                           long sendTimeoutMs,
                           int maxAttempts,
                           long maxTransientDeferralMs) {
        this(outbox, kafkaTemplate, objectMapper, registry, (RecoveryReplayOutboxScope) null, batchSize, sendTimeoutMs,
                maxAttempts, maxTransientDeferralMs);
    }

    AuthOutboxRelay(OutboxEventJpaRepository outbox,
                           KafkaTemplate<String, Object> kafkaTemplate,
                           ObjectMapper objectMapper,
                           MeterRegistry registry,
                           RecoveryReplayOutboxScope recoveryScope,
                           int batchSize,
                           long sendTimeoutMs,
                           int maxAttempts,
                           long maxTransientDeferralMs) {
        this.outbox = outbox;
        this.recoveryScope = recoveryScope;
        this.kafkaTemplate = kafkaTemplate;
        this.objectMapper = objectMapper;
        this.batchSize = batchSize;
        this.sendTimeoutMs = sendTimeoutMs;
        this.maxAttempts = maxAttempts;
        this.maxTransientDeferral = Duration.ofMillis(maxTransientDeferralMs);
        this.publishFailedCounter = Counter.builder("parkio.outbox.publish.failed")
                .description("Outbox publish attempts that failed (per-row, all causes)")
                .register(registry);
        this.deadLetteredCounter = Counter.builder("parkio.outbox.deadlettered")
                .description("Outbox rows transitioned to dead-lettered after exhausting attempts")
                .register(registry);
        this.publishSuccessCounter = Counter.builder("parkio.outbox.publish.success")
                .description("Outbox rows successfully published to Kafka (broker-acked)")
                .register(registry);
        this.publishTimer = Timer.builder("parkio.outbox.publish.duration")
                .description("Latency from relay dispatch to broker ack, per published row")
                .register(registry);
        this.batchSizeSummary = DistributionSummary.builder("parkio.outbox.batch.size")
                .description("Outbox rows claimed per relay poll")
                .register(registry);
    }

    @Scheduled(fixedDelayString = "${parkio.kafka.relay.poll-interval-ms:1000}")
    @Transactional
    public void publishPending() {
        List<OutboxEventEntity> batch = claim();
        if (batch.isEmpty()) {
            return;
        }
        batchSizeSummary.record(batch.size());
        // Phase 1 — dispatch every send up front so the broker round-trips pipeline instead of
        // running one at a time. Unroutable (poison) rows are failed without a send.
        List<InFlight> inFlight = new ArrayList<>(batch.size());
        for (OutboxEventEntity row : batch) {
            String topic = topicFor(row.getEventType());
            if (topic == null) {
                // Unroutable row: deterministic poison, count it toward dead-lettering.
                recordFailure(row, "No topic mapping for event type " + row.getEventType());
                continue;
            }
            EventEnvelope envelope;
            ProducerRecord<String, Object> record;
            try {
                envelope = toEnvelope(row);
                record = new ProducerRecord<>(
                        topic, null, row.getAggregateId().toString(), envelope, headersFor(envelope, row.getTraceId()));
            } catch (RuntimeException e) {
                // CL-F32: an unreadable payload is a deterministic poison row. Fail only this row and
                // count it toward dead-lettering; throwing would roll back the whole batch, re-send the
                // rows already dispatched and never count this one.
                recordFailure(row, reasonOf(e));
                continue;
            }
            Context publishContext = KafkaTraceContextSupport.extractedContext(row.getTraceId());
            try (Scope ignored = publishContext.makeCurrent()) {
                inFlight.add(new InFlight(row, System.nanoTime(), kafkaTemplate.send(record)));
            } catch (RuntimeException e) {
                // CL-F32 + CL-N12/B11: send() can throw while the broker is unreachable. Stop
                // dispatching this batch (remaining rows stay pending). Transport failures do not
                // consume the dead-letter budget; poison still does via recordFailure.
                recordFailureOrDefer(row, e);
                break;
            }
        }
        // Phase 2 — await the already-dispatched acks within a single shared deadline. Because
        // the sends were fired together, the whole batch settles in ~one round-trip, so the
        // transaction (and its FOR UPDATE row locks) is held only briefly — never extended
        // across batchSize serial network calls. A row is marked published only after its broker
        // ack; a failed/timed-out row stays unpublished and is retried next poll, and consumers
        // dedupe by eventId (at-least-once). A single poison row never blocks the others.
        long deadlineNanos = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(sendTimeoutMs);
        for (InFlight f : inFlight) {
            try {
                long remainingNanos = Math.max(0L, deadlineNanos - System.nanoTime());
                f.future().get(remainingNanos, TimeUnit.NANOSECONDS);
                f.row().markPublished();
                publishSuccessCounter.increment();
                publishTimer.record(System.nanoTime() - f.startedNanos(), TimeUnit.NANOSECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new IllegalStateException("Interrupted publishing outbox row " + f.row().getId(), e);
            } catch (Exception e) {
                recordFailureOrDefer(f.row(), e);
            }
        }
    }

    /**
     * The rows this poll publishes. In the recovery-replay command context only the named
     * attempt's replay commands, and nothing before the command names it (N11).
     */
    private List<OutboxEventEntity> claim() {
        if (recoveryScope == null) {
            return outbox.findUnpublishedBatchForUpdate(batchSize);
        }
        return recoveryScope.attempt()
                .map(attempt -> outbox.findUnpublishedAttemptBatchForUpdate(
                        UserErasureRestoreReplayRequestedEvent.TYPE, attempt.toString(), batchSize))
                .orElse(List.of());
    }

    /** A dispatched send awaiting its broker ack, paired with its row and dispatch time. */
    private record InFlight(OutboxEventEntity row, long startedNanos,
                            CompletableFuture<SendResult<String, Object>> future) {
    }

    private void recordFailure(OutboxEventEntity row, String reason) {
        publishFailedCounter.increment();
        boolean deadLettered = row.recordPublishFailure(reason, Instant.now(), maxAttempts);
        if (deadLettered) {
            deadLetteredCounter.increment();
            log.error("Outbox row {} dead-lettered after {} attempts (eventId={}, type={}): {}",
                    row.getId(), row.getFailureCount(), row.getEventId(), row.getEventType(), reason);
        } else {
            log.warn("Outbox row {} publish attempt {} failed (eventId={}, type={}): {}",
                    row.getId(), row.getFailureCount(), row.getEventId(), row.getEventType(), reason);
        }
    }


    private void recordFailureOrDefer(OutboxEventEntity row, Exception e) {
        String reason = reasonOf(e);
        if (isTransientBrokerFailure(e)) {
            Instant now = Instant.now();
            if (row.hasExceededTransientDeferral(now, maxTransientDeferral)) {
                recordFailure(row, reason + " (transient deferral ceiling exceeded)");
                return;
            }
            row.recordTransientBrokerFailure(reason, now);
            publishFailedCounter.increment();
            log.warn("Outbox row {} deferred after transient broker failure (eventId={}, type={}): {}",
                    row.getId(), row.getEventId(), row.getEventType(), reason);
            return;
        }
        recordFailure(row, reason);
    }

    /**
     * Known-retriable Kafka transport failures only: {@link RetriableException},
     * {@link java.util.concurrent.TimeoutException} (future.get deadline), or
     * {@link KafkaProducerException} whose cause chain is itself retriable.
     * Message / class-name substrings are intentionally not consulted.
     */
    static boolean isTransientBrokerFailure(Throwable error) {
        Throwable cur = error;
        while (cur != null) {
            if (cur instanceof RetriableException || cur instanceof TimeoutException) {
                return true;
            }
            if (cur instanceof KafkaProducerException) {
                return isTransientBrokerFailure(cur.getCause());
            }
            cur = cur.getCause();
        }
        return false;
    }

    private static String reasonOf(Exception e) {
        Throwable cause = e.getCause() != null ? e.getCause() : e;
        return cause.getClass().getSimpleName() + ": " + cause.getMessage();
    }

    /** Maps the stored event type to its Kafka topic. */
    static String topicFor(String eventType) {
        if (UserRegisteredEvent.TYPE.equals(eventType) || UserRegistrationRestartedEvent.TYPE.equals(eventType)) {
            return KafkaTopicsConfig.AUTH_USER;
        }
        if (UserSessionsRevokedEvent.TYPE.equals(eventType)) {
            return KafkaTopicsConfig.AUTH_USER;
        }
        if (UserSuspendedEvent.TYPE.equals(eventType) || UserRestoredEvent.TYPE.equals(eventType)) {
            return KafkaTopicsConfig.MODERATION_ACTION;
        }
        if (UserErasureRequestedEvent.TYPE.equals(eventType)
                || UserErasureRestoreReplayRequestedEvent.TYPE.equals(eventType)) {
            return KafkaTopicsConfig.PRIVACY_ERASURE;
        }
        return null;
    }

    private EventEnvelope toEnvelope(OutboxEventEntity row) {
        return new EventEnvelope(
                row.getEventId(),
                row.getEventType(),
                row.getAggregateType(),
                row.getAggregateId(),
                row.getOccurredAt(),
                EventEnvelope.CURRENT_VERSION,
                KafkaTraceContextSupport.correlationId(row.getTraceId()),
                readPayload(row));
    }

    private JsonNode readPayload(OutboxEventEntity row) {
        try {
            return objectMapper.readTree(row.getPayload());
        } catch (Exception e) {
            throw new IllegalStateException("Unreadable outbox payload for row " + row.getId(), e);
        }
    }

    private static List<Header> headersFor(EventEnvelope e, String storedTraceContext) {
        List<Header> headers = new ArrayList<>();
        headers.add(header("eventId", e.eventId().toString()));
        headers.add(header("eventType", e.eventType()));
        headers.add(header("aggregateType", e.aggregateType()));
        headers.add(header("aggregateId", e.aggregateId().toString()));
        headers.add(header("occurredAt", e.occurredAt().toString()));
        headers.add(header("version", Integer.toString(e.version())));
        if (e.traceId() != null) {
            headers.add(header("traceId", e.traceId()));
        }
        KafkaTraceContextSupport.addPropagationHeaders(headers, storedTraceContext);
        return headers;
    }

    private static Header header(String key, String value) {
        return new RecordHeader(key, value.getBytes(StandardCharsets.UTF_8));
    }
}
