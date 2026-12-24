package com.parkio.notification.infrastructure.persistence.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.PostLoad;
import jakarta.persistence.PostPersist;
import jakarta.persistence.Table;
import jakarta.persistence.Transient;
import java.time.Instant;
import java.util.UUID;
import org.springframework.data.domain.Persistable;

/** JPA mapping for the transactional {@code outbox_events} table. */
@Entity
@Table(name = "outbox_events")
public class OutboxEventEntity implements Persistable<UUID> {

    /** Rows get their id from the code: new until persisted or loaded, so storing one asks for nothing first. */
    @Transient
    private boolean newRow = true;

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    /**
     * The domain event's {@code eventId} (the consumer dedup key), stored as a column so
     * a future Kafka relay can read it without parsing the JSON {@code payload}.
     */
    @Column(name = "event_id", updatable = false)
    private UUID eventId;

    @Column(name = "aggregate_type", nullable = false)
    private String aggregateType;

    @Column(name = "aggregate_id", nullable = false)
    private UUID aggregateId;

    @Column(name = "event_type", nullable = false)
    private String eventType;

    @Column(name = "payload", nullable = false)
    private String payload;

    @Column(name = "occurred_at", nullable = false)
    private Instant occurredAt;

    @Column(name = "trace_id")
    private String traceId;

    @Column(name = "published", nullable = false)
    private boolean published;

    /** Number of failed publish attempts (DLQ tracking). */
    @Column(name = "failure_count", nullable = false)
    private int failureCount;

    /** Short reason for the most recent publish failure (bounded). */
    @Column(name = "last_failure_reason")
    private String lastFailureReason;

    /** When the most recent publish attempt failed. */
    @Column(name = "last_failed_at")
    private Instant lastFailedAt;

    /**
     * First time a transient broker failure was recorded for this unpublished row.
     * Cleared on successful publish. Used with the relay deferral ceiling (R-07).
     */
    @Column(name = "first_transient_failure_at")
    private Instant firstTransientFailureAt;

    /**
     * True once the row has failed {@code max-attempts} times: the relay skips it (so it
     * never blocks later events) but the row is retained for inspection / manual redrive.
     */
    @Column(name = "dead_lettered", nullable = false)
    private boolean deadLettered;

    /** Upper bound on the stored failure reason so a stack trace can't bloat the row. */
    private static final int MAX_REASON_LENGTH = 2000;

    protected OutboxEventEntity() {
        // for JPA
    }

    public OutboxEventEntity(UUID id, UUID eventId, String aggregateType, UUID aggregateId, String eventType,
                             String payload, Instant occurredAt, boolean published) {
        this(id, eventId, aggregateType, aggregateId, eventType, payload, occurredAt, null, published);
    }

    public OutboxEventEntity(UUID id, UUID eventId, String aggregateType, UUID aggregateId, String eventType,
                             String payload, Instant occurredAt, String traceId, boolean published) {
        this.id = id;
        this.eventId = eventId;
        this.aggregateType = aggregateType;
        this.aggregateId = aggregateId;
        this.eventType = eventType;
        this.payload = payload;
        this.occurredAt = occurredAt;
        this.traceId = traceId;
        this.published = published;
    }

    @Override
    public UUID getId() {
        return id;
    }

    @Override
    public boolean isNew() {
        return newRow;
    }

    @PostLoad
    @PostPersist
    void markPersisted() {
        newRow = false;
    }

    public UUID getEventId() {
        return eventId;
    }

    public String getAggregateType() {
        return aggregateType;
    }

    public UUID getAggregateId() {
        return aggregateId;
    }

    public String getEventType() {
        return eventType;
    }

    public String getPayload() {
        return payload;
    }

    public Instant getOccurredAt() {
        return occurredAt;
    }

    public String getTraceId() {
        return traceId;
    }

    public boolean isPublished() {
        return published;
    }

    public int getFailureCount() {
        return failureCount;
    }

    public String getLastFailureReason() {
        return lastFailureReason;
    }

    public Instant getLastFailedAt() {
        return lastFailedAt;
    }

    public Instant getFirstTransientFailureAt() {
        return firstTransientFailureAt;
    }

    public boolean isDeadLettered() {
        return deadLettered;
    }

    /** Marks this row as published after a successful Kafka send (the outbox relay). */
    public void markPublished() {
        this.published = true;
        this.firstTransientFailureAt = null;
    }

    /**
     * Records a failed publish attempt. After {@code maxAttempts} failures the row is
     * dead-lettered so the relay stops retrying it (it no longer blocks later events),
     * while the row and its payload are retained for inspection / manual redrive.
     *
     * @return {@code true} if this call transitioned the row into the dead-lettered state.
     */
    public boolean recordPublishFailure(String reason, Instant failedAt, int maxAttempts) {
        this.failureCount += 1;
        this.lastFailureReason = truncate(reason);
        this.lastFailedAt = failedAt;
        if (!this.deadLettered && this.failureCount >= maxAttempts) {
            this.deadLettered = true;
            return true;
        }
        return false;
    }

    /**
     * CL-N12 / B11 / R-07: broker/transport outages must not consume the dead-letter budget
     * until the deferral ceiling elapses. The row stays unpublished and is retried on the
     * next poll; last failure metadata is retained for operators. Poison rows still use
     * {@link #recordPublishFailure}.
     */
    public void recordTransientBrokerFailure(String reason, Instant failedAt) {
        if (this.firstTransientFailureAt == null) {
            this.firstTransientFailureAt = failedAt;
        }
        this.lastFailureReason = truncate(reason);
        this.lastFailedAt = failedAt;
    }

    /**
     * {@code true} when a prior transient failure was recorded and {@code now} is at or
     * past {@code firstTransientFailureAt + maxDeferral}.
     */
    public boolean hasExceededTransientDeferral(Instant now, java.time.Duration maxDeferral) {
        return firstTransientFailureAt != null
                && !firstTransientFailureAt.plus(maxDeferral).isAfter(now);
    }

    /** Visible for unit tests that need a backdated deferral window. */
    public void setFirstTransientFailureAtForTest(Instant firstTransientFailureAt) {
        this.firstTransientFailureAt = firstTransientFailureAt;
    }

    private static String truncate(String reason) {
        if (reason == null) {
            return null;
        }
        return reason.length() <= MAX_REASON_LENGTH ? reason : reason.substring(0, MAX_REASON_LENGTH);
    }
}
