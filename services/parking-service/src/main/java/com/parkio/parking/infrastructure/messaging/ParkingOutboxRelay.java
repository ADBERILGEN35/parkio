package com.parkio.parking.infrastructure.messaging;

import com.parkio.platform.messaging.EventEnvelope;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.parking.domain.event.ParkingEvent;
import com.parkio.parking.domain.event.UserErasureAcknowledgedEvent;
import com.parkio.parking.infrastructure.config.KafkaTopicsConfig;
import com.parkio.parking.infrastructure.config.OutboxRelaySchedulingConfig;
import com.parkio.parking.infrastructure.persistence.entity.OutboxEventEntity;
import com.parkio.parking.infrastructure.persistence.jpa.OutboxEventJpaRepository;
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
 * In-process transactional-outbox relay for parking-service. Polls unpublished
 * {@code outbox_events}, wraps each in the transport envelope and publishes it to
 * {@code parkio.parking.spot} or {@code parkio.parking.session} keyed by the aggregate id,
 * then marks the row published
 * — only after the broker ack (ai-context/06, kafka-transport.md). At-least-once: if the
 * ack succeeds but the transaction does not commit, the row is re-sent and consumers
 * deduplicate by {@code eventId}. Rows are never deleted.
 *
 * <p>Publishing is <em>pipelined</em>: every send in a batch is dispatched first, then the
 * acks are awaited together under a single deadline, so the batch settles in roughly one
 * broker round-trip rather than {@code batchSize} serial ones. Kafka network I/O therefore
 * never extends the transaction (and its {@code FOR UPDATE} row locks) across more than that
 * single await — the business transaction that wrote the row already committed independently.
 *
 * <p>Mirrors {@code auth-service}'s relay. Spot and session aggregates use separate topics.
 * Disable with {@code parkio.kafka.relay.enabled=false}.
 */
@Component
@ConditionalOnProperty(name = "parkio.kafka.relay.enabled", havingValue = "true", matchIfMissing = true)
public class ParkingOutboxRelay {

    private static final Logger log = LoggerFactory.getLogger(ParkingOutboxRelay.class);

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

    public ParkingOutboxRelay(OutboxEventJpaRepository outbox,
                              KafkaTemplate<String, Object> kafkaTemplate,
                              ObjectMapper objectMapper,
                              MeterRegistry registry,
                              @Value("${parkio.kafka.relay.batch-size:100}") int batchSize,
                              @Value("${parkio.kafka.relay.send-timeout-ms:10000}") long sendTimeoutMs,
                              @Value("${parkio.kafka.relay.max-attempts:10}") int maxAttempts,
                              @Value("${parkio.kafka.relay.max-transient-deferral-ms:900000}") long maxTransientDeferralMs) {
        this.outbox = outbox;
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

    /**
     * One poll. The time limit is far above what a poll takes while Kafka is slow ({@code max.block.ms}
     * plus the send timeout). When it is over, the statement that still waits, for a lock or anything
     * else, is cancelled and the poll rolls back: a stuck poll gives its thread, its connection and its
     * row locks back, and rows that were already acked are sent again by the next one.
     */
    @Scheduled(fixedDelayString = "${parkio.kafka.relay.poll-interval-ms:1000}",
            scheduler = OutboxRelaySchedulingConfig.OUTBOX_RELAY_SCHEDULER)
    @Transactional(timeoutString = "${parkio.kafka.relay.transaction-timeout-seconds:60}")
    public void publishPending() {
        List<OutboxEventEntity> batch = outbox.findUnpublishedBatchForUpdate(batchSize);
        if (batch.isEmpty()) {
            return;
        }
        batchSizeSummary.record(batch.size());
        // Phase 1 — dispatch every send up front so the broker round-trips pipeline instead of
        // running one at a time. Unroutable (poison) rows are failed without a send.
        List<InFlight> inFlight = new ArrayList<>(batch.size());
        for (OutboxEventEntity row : batch) {
            String topic = topicFor(row.getAggregateType());
            if (topic == null) {
                // Unroutable row: deterministic poison, count it toward dead-lettering.
                recordFailure(row, "No topic mapping for aggregate type " + row.getAggregateType());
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

    /** Spot events → {@code parkio.parking.spot}; session events → {@code parkio.parking.session}. */
    static String topicFor(String aggregateType) {
        // Erasure ACKs go to the auth-owned parkio.privacy.erasure topic (U05 ACK outbox).
        if (UserErasureAcknowledgedEvent.AGGREGATE_TYPE.equals(aggregateType)) {
            return KafkaTopicsConfig.PRIVACY_ERASURE;
        }
        if (ParkingEvent.AGGREGATE_TYPE.equals(aggregateType)) {
            return KafkaTopicsConfig.PARKING_SPOT;
        }
        if (ParkingEvent.SESSION_AGGREGATE_TYPE.equals(aggregateType)) {
            return KafkaTopicsConfig.PARKING_SESSION;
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
