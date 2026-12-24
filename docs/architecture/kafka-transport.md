# Kafka Transport

How Parkio's asynchronous event backbone is wired. This complements
[`event-contracts.md`](event-contracts.md) (the payload/contract registry) and
[`../ai-context/06-event-guidelines.md`](../ai-context/06-event-guidelines.md).

> **Status:** topics + shared Kafka build/config conventions are in place, and **the
> following end-to-end flows are live:**
> 1. `auth-service` → `parkio.auth.user` → `user-service`
> 2. `parking-service` → `parkio.parking.spot` → **`gamification`, `notification`,
>    `analytics`, `ai-validation`, `moderation`, `media`** (fan-out: six consumer groups on one
>    topic, each handling the subset it cares about); and `parking-service` →
>    `parkio.parking.session` for ParkingSession lifecycle (`ParkingSessionStarted` /
>    `Completed` / `Cancelled`) — **producer live (S1-P0-08); analytics consumer live (S1-P0-09)**
> 3. `gamification-service` → `parkio.gamification.score` → `notification-service` **and**
>    `analytics-service`
> 4. `media-service` → `parkio.media.media` → `ai-validation-service` (`MediaUploaded`)
>    **and** `moderation-service` (`MediaRejected`)
> 5. `ai-validation-service` → `parkio.aivalidation.result` → `moderation-service`
>    (`AiValidationCompleted`)
> 6. **Spot moderation lifecycle** (see
>    [`../operations/spot-moderation-lifecycle-runbook.md`](../operations/spot-moderation-lifecycle-runbook.md)):
>    `moderation-service` → `parkio.moderation.action` → `parking-service` carries both
>    `ParkingSpotRejectedByModerator` **and `ParkingSpotApprovedByModerator`** — the latter
>    is the only path by which a spot held in `PENDING_REVIEW` becomes visible. Overdue
>    spots are re-requested by parking-service through its own outbox as
>    `ParkingSpotModerationRetryRequested` on `parkio.parking.spot` (consumed by
>    `ai-validation`), and exhausted ones, like any spot still pending at
>    `max-publishable-age`, emit `ParkingSpotReviewFailed` (consumed by `moderation-service`,
>    which closes the spot's open case as `EXPIRED`, #814). The retry path
>    deliberately reuses the outbox rather than calling ai-validation directly, so it keeps
>    the same at-least-once and dead-letter guarantees as the original request.
> 6. `moderation-service` → `parkio.moderation.action` → **`user`** (UserSuspended/Restored
>    → account status), **`auth`** (UserSuspended/Restored → AuthUser status: suspension
>    blocks login/refresh and revokes active refresh tokens; restoration re-enables login),
>    **`parking`** (authoritative spot rejection),
>    **`gamification`** (ParkingSpotRejectedByModerator, with parking's
>    ParkingSpotRejectionApplied → owner penalty),
>    **`notification`** (suspend/restore notices); and
>    `moderation-service` → `parkio.moderation.case` → **`notification`** (AppealResolved,
>    ModerationCaseResolved for USER-targeted cases)
> - **Relays implemented:** `auth`, `parking`, `gamification`, `media`, `ai-validation`,
>   `moderation` (`ModerationOutboxRelay`, routes case events → `parkio.moderation.case`
>   and action events → `parkio.moderation.action`), **and `user`** (`UserOutboxRelay`,
>   publishes `UserProfileCreated` and `NotificationsSwitchChanged` → `parkio.user.profile`).
>   `notification` relays `NotificationCreated` and `analytics` only its erasure answers.
>   **All nine services relay; no relay remains outstanding.**
>   `UserProfileCreated` currently has **no consumer** — it is published for
>   completeness/future projections (it is not on any live end-to-end flow yet).
>   `NotificationsSwitchChanged` is consumed by notification-service (#666).
> - **Consumers implemented:** `user` (`parkio.user`); `auth` (`parkio.auth`, consumes
>   `parkio.moderation.action` for account-status sync); `parking` (`parkio.parking`);
>   `gamification` (`parkio.gamification`);
>   `notification`, `analytics`, `ai-validation`, `moderation` each run **multiple**
>   `@KafkaListener`s under their one group across the topics they subscribe to
>   (notification also consumes `parkio.user.profile` for `NotificationsSwitchChanged`). All use
>   inbox idempotency + DLT and ignore+ack unknown/unsupported types.
> - **Loop guard (intentional):** parking consumes
>   `ParkingSpotRejectedByModerator` and applies `REJECTED` without emitting
>   `ParkingSpotRejected`; it publishes `ParkingSpotRejectionApplied` for a rejection that
>   took effect. The moderator's event carries `ownerUserId` whenever moderation knows the
>   owner, whatever opened the case, and none for a review-queue decision or an erased owner.
>   gamification's owner penalty needs both events, in either order; notification tells the
>   owner from `ParkingSpotRejectionApplied` (`event-contracts.md`).
> - **Not yet implemented:** a **consumer** for `UserProfileCreated`
>   (notification subscribes to `parkio.user.profile` only for `NotificationsSwitchChanged`).
>   `ContributionScoreUpdated` needs none: nothing publishes it any more.

## Loop guard: parking ↔ moderation (must not close the cycle)

An illegal/risky community verification flows `parking` →
`ParkingSpotVerified(result=ILLEGAL_OR_RISKY, status=SUSPICIOUS)` → `moderation`,
which opens a case. A moderator rejection then emits
`ParkingSpotRejectedByModerator`.

Guard rules:
1. Parking consumes the moderator action idempotently through `inbox_events`.
2. Parking changes the spot to `REJECTED` and records history but emits no
   `ParkingSpotRejected` event.
3. Gamification ignores community rejection/verification signals and applies a
   penalty only when it has handled both `ParkingSpotRejectedByModerator`, naming the
   owner, and `ParkingSpotRejectionApplied` for the spot.
4. Moderation deduplicates case-opening events and reuses an active case per target.

## Why no shared module

Per [`../ai-context/01-architecture-rules.md`](../ai-context/01-architecture-rules.md)
and `settings.gradle.kts`, Parkio has **no shared domain or library module** — contracts
are duplicated locally. We keep that here: `spring-kafka` is added **per service** via
the version catalog (not to `gateway-service`, which neither produces nor consumes), the
Kafka properties live in each service's `application.yml`, and **each service provisions
only the topics it owns** (single-writer ownership) plus its own dead-letter topic.

## Topic map

Each topic is created by exactly one owning service's `KafkaTopicsConfig` (`NewTopic`
beans; a Spring Boot `KafkaAdmin` creates them idempotently on startup). Key = the
event's `aggregateId` (see `event-contracts.md`). **No log compaction** — these are
event facts, not latest-state snapshots.

| Topic | Owner (producer) | Partitions | Retention | Key |
|-------|------------------|-----------:|-----------|-----|
| `parkio.auth.user` | auth | 3 | 7d | userId |
| `parkio.user.profile` | user | 3 | 7d | userId; the profile id for `UserProfileCreated` |
| `parkio.parking.spot` | parking | **6** | **30d** | parkingSpotId |
| `parkio.parking.session` | parking | **6** | **30d** | sessionId; userId for `ParkingHistoryDeleted` of more than one session |
| `parkio.media.media` | media | **6** | 7d | mediaId |
| `parkio.gamification.score` | gamification | **6** | **30d** | userId |
| `parkio.notification.notification` | notification | 3 | 7d | notificationId |
| `parkio.moderation.case` | moderation | 3 | **30d** | caseId / appealId |
| `parkio.moderation.action` | moderation | 3 | **30d** | parkingSpotId / userId / caseId |
| `parkio.aivalidation.result` | ai-validation | **6** | 7d | mediaId |
| `parkio.privacy.erasure` | auth | 3 | **14d** | erasureRequestId; authUserId for a restore replay |

Two topics have more than one writer: auth-service sends the admin panel's `UserSuspended` and `UserRestored`,
and those that correct a decision it refused, on `parkio.moderation.action`, and the eight participants of an account's erasure answer on
`parkio.privacy.erasure`. Only the owner creates the topic.

**Hot topics** (6 partitions): `parking.spot`, `parking.session`, `media.media`, `gamification.score`,
`aivalidation.result`. All others use 3. Partition count is effectively immutable for
keyed ordering, so it is sized deliberately up-front.

### Dead-letter topics (DLT)

One DLT **per consuming service** (not per source topic): a topic like `parking.spot`
has several consumer groups, so a per-consumer DLT keeps poison-message triage and
redrive scoped to one service.

| DLT | Owner (consumer) | Partitions | Retention |
|-----|------------------|-----------:|-----------|
| `parkio.dlt.auth` | auth | 3 | 14d |
| `parkio.dlt.user` | user | 3 | 14d |
| `parkio.dlt.parking` | parking | 3 | 14d |
| `parkio.dlt.media` | media | 3 | 14d |
| `parkio.dlt.gamification` | gamification | 3 | 14d |
| `parkio.dlt.notification` | notification | 3 | 14d |
| `parkio.dlt.moderation` | moderation | 3 | 14d |
| `parkio.dlt.aivalidation` | ai-validation | 3 | 14d |
| `parkio.dlt.analytics` | analytics | 3 | 14d |

DLT retention is 14 days (within the 14–30d band) to allow triage/redrive.

## Replication factor

`replicas` comes from `parkio.kafka.replication-factor` (default **1** for the
single-broker docker-compose). **Production must override** to ≥ 3 (with
`min.insync.replicas=2`, `acks=all`) via `PARKIO_KAFKA_REPLICATION_FACTOR`. The variable is
not mapped in Compose: the Compose set runs one broker, where only 1 works.

## Producer / consumer config assumptions

Set in each service's `application.yml` (`spring.kafka.*`); the broker is externalized
via `PARKIO_KAFKA_BOOTSTRAP_SERVERS` (default `localhost:29092`, the compose host
listener; in-cluster use `kafka:9092`). That variable is not mapped in Compose, which sets
`SPRING_KAFKA_BOOTSTRAP_SERVERS` instead.

- **Producer:** `acks=all`, `enable.idempotence=true`, `StringSerializer` key,
  `com.parkio.platform.messaging.EventValueSerializer` value: an `EventEnvelope` as JSON, a
  `String` as it is. The relays send envelopes; the dead-letter recoverer sends the text the
  listener received, so a dead letter has the value the record had on its topic.
- **Consumer:** each `@KafkaListener` names its group, for example `parkio.notification`; account
  erasure has groups of its own (`parkio.notification.erasure`). The listeners use the container factory of the
  service's `*KafkaConsumerConfig`, not the consumer settings of `application.yml`:
  `auto-offset-reset=earliest`, `enable-auto-commit=false` (commit only after successful processing +
  inbox write), `StringDeserializer` for key and value. The listener reads the text as an
  `EventEnvelope` itself; what fails there is retried and then dead-lettered like any other failure.
- **Listener:** `ack-mode=manual` (explicit ack after handling + inbox).
- **Admin:** `fail-fast=false` so a missing broker at startup never fails the context.

### Consumer error handling

All consumers use `com.parkio.platform.messaging.ConsumerErrorHandling` (user-service has its own version with
the same five minutes):

| Failure | Attempts | Then |
|---|---|---|
| The database cannot be reached, or a lock conflict (`TransientDataAccessException`, `DataAccessResourceFailureException`, `CannotCreateTransactionException` anywhere in the cause chain) | pauses of 1, 2, 4, 8, 16 s, then 30 s, for about five minutes | `parkio.dlt.<service>` |
| Any other failure, an unreadable record included | three, 500 ms apart | `parkio.dlt.<service>` |

Two services try other failures for longer, because their events change an account: auth-service about two minutes
and user-service about one minute. Both give up an unreadable record at once. parking-service gives every other
failure six attempts, 2 s apart.

What a pause does to the records behind it:

- The listener's thread sleeps through the pause, so **all partitions this listener reads wait**, not only the
  record's own. The other listeners of the service go on. Order within the partition is kept.
- Once the database is back, the record is handled at the next attempt, at most 30 s later, and the records behind
  it follow.
- While the database stays away, every record gets its own five minutes. An outage of an hour dead-letters about
  eleven records per listener instead of everything that arrived.
- One pause and the work of one poll must fit into `max.poll.interval.ms`, or the broker takes the partitions away.
  The interval is 300 s. In ai-validation-service it is 180 s, for 50 s of work and a 30 s pause;
  the service refuses to start with settings that do not fit.

### Required Jackson (de)serialization compatibility

Consumers (and the outbox serializer) **must** be configured so contracts evolve safely
(also documented in `event-contracts.md`):

- `FAIL_ON_UNKNOWN_PROPERTIES = false` — consumer DTOs are intentional subsets; ignore
  unknown/new fields.
- `JavaTimeModule` registered with **ISO-8601** timestamps
  (`WRITE_DATES_AS_TIMESTAMPS = false`) for `Instant`/`occurredAt`.
- **Enums as strings** — read enum fields as `String` so unknown future values are safe.
- Unknown future fields are ignored, never rejected.
- The shared `com.parkio.platform.messaging.EventEnvelope` transport record is
  annotated with `@JsonIgnoreProperties(ignoreUnknown = true)`. Payload DTOs stay
  service-local and must also ignore unknown fields where they deserialize
  external event payloads.

## Transport envelope (canonical shape)

The Kafka message **value** is a self-describing envelope; routing fields are mirrored
into headers so a consumer can dedup/route without full deserialization. This is an
**infrastructure transport** shape only — it carries **no business fields** (the
business event is the opaque `payload`):

| Field | Meaning |
|-------|---------|
| `eventId` | UUID — dedup key (matches the producer's outbox `event_id` column). |
| `eventType` | Event name (e.g. `ParkingSpotCreated`). |
| `aggregateType` | Aggregate kind (e.g. `ParkingSpot`). |
| `aggregateId` | Aggregate id; also the Kafka **key**. |
| `occurredAt` | Event time (UTC, ISO-8601). |
| `version` | Envelope/schema version (currently `1`). |
| `traceId` | Correlation id propagated producer → consumer. |
| `payload` | The event's JSON document (the outbox `payload`, embedded verbatim). |

## Correlation and trace propagation

Parkio carries two related identifiers:

- OpenTelemetry trace context uses standard W3C propagation: `traceparent`, optional
  `tracestate`, and optional `baggage`.
- `X-Correlation-Id` remains the support-facing request id and is represented in API errors,
  event envelopes and legacy Kafka headers as `traceId`.

1. `gateway-service` forwards a client-supplied `X-Correlation-Id` only if, once
   trimmed, it is 1-128 characters of `A-Z a-z 0-9 . _ : -`; otherwise (or when it is
   absent) it generates a UUID. It then echoes the forwarded value on the HTTP response.
2. Every downstream HTTP service puts that value into MDC as `correlationId` for the
   request lifetime. If called without the header, the service generates a UUID. Micrometer
   tracing separately puts the OTel `traceId` and `spanId` into MDC.
3. Every `ApiError` contains `code`, `message`, `traceId`, `timestamp`, and
   optional `fieldErrors`. Clients should report the `traceId` when contacting
   support.
4. Transactional outbox appenders capture the current W3C carrier into nullable
   `outbox_events.trace_id` when a span is active. They also retain the current `correlationId`.
   Existing/background rows may contain only the legacy correlation id or no trace value.
5. Relays restore the stored W3C context before calling `KafkaTemplate.send(...)`, publish
   `traceparent`, `tracestate` and `baggage` Kafka headers, and copy the correlation id into the
   envelope `traceId` plus legacy Kafka `traceId` header. When absent, the legacy header is
   omitted and the envelope field is null.
6. Spring Kafka observation extracts W3C headers for listener spans. Consumer record interceptors
   only populate MDC with `correlationId` and `eventId` while the listener runs, then clear them.
   Events emitted by a consumer therefore retain the originating trace through their own outbox
   write.

## Outbox DLQ / poison-message handling (producer side)

The relays must never let a single poison row block the rest of the outbox. Before this
was added, `publishPending()` was one transaction over the whole batch and **any** publish
failure (broker error *or* an unreadable JSON payload *or* an unroutable event type) threw
and rolled back the entire batch — so one bad row stalled every later event forever
(head-of-line blocking). The fix makes each row independent:

- **Per-row isolation.** Each row's ack is awaited in its own try/catch. A failure is
  recorded on the row and the relay **continues** to the next row; only a thread interrupt
  aborts the poll. Successful rows in the same batch still commit.
- **Pipelined dispatch (no per-row blocking).** `publishPending()` first dispatches *all*
  sends in the batch (`kafkaTemplate.send(...)`, no per-row `.get()`), then awaits the acks
  together under a single `send-timeout-ms` deadline. The batch settles in roughly **one**
  broker round-trip instead of `batch-size` serial ones, so the relay transaction (and its
  `FOR UPDATE` row locks + pooled connection) is held only briefly — Kafka network I/O never
  extends the transaction across more than that single await. The business transaction that
  wrote the row already committed independently, so business latency is unaffected regardless.
- **Failure tracking columns** (added to every `outbox_events` table):
  `failure_count` (int), `last_failure_reason` (text, bounded to 2000 chars),
  `last_failed_at` (timestamptz), `dead_lettered` (boolean).
- **Skip after N.** When `failure_count` reaches `parkio.kafka.relay.max-attempts`
  (default **10**) the row is marked `dead_lettered = true`. Dead-lettered rows are
  **retained in place** (never deleted, full payload intact) for inspection and manual
  redrive, but are excluded from the claim query, so they can never be retried
  automatically or block later events.
- **Claim query** is now
  `WHERE published = false AND dead_lettered = false ORDER BY created_at, id … FOR UPDATE
  SKIP LOCKED`, backed by a partial index `idx_outbox_events_relayable`.
- **Deterministic poison** (unreadable payload, no topic mapping) counts toward `max-attempts` at once.
  A **transient failure** (broker down, timeout) first waits: `first_transient_failure_at` keeps the time of the
  first one, and only when they have lasted longer than `parkio.kafka.relay.max-transient-deferral-ms`
  (15 minutes) does each further one count (#425). A
  successful publish or a redrive clears the column.
- **No separate DLQ table.** A `dead_lettered` status column on `outbox_events` keeps the
  poison row co-located with its payload/headers — the table *is* the DLQ.

Metrics (see `observability-metrics.md`): gauge `parkio.outbox.deadlettered.count`
(current poison depth — any non-zero value is actionable) plus counters
`parkio.outbox.publish.failed` and `parkio.outbox.deadlettered`. The
`parkio.outbox.unpublished.count` backlog gauge now **excludes** dead-lettered rows.
The relay also exports `parkio.outbox.publish.success` (counter), `parkio.outbox.publish.duration`
(timer: per-row dispatch→ack latency) and `parkio.outbox.batch.size` (summary: rows claimed
per poll) for throughput/latency tracking. A sustained `parkio.outbox.publish.failed` rate
trips the `OutboxPublishFailuresElevated` warning alert before rows dead-letter.

Tunables (per service `application.yml`, all overridable by env):

| Property | Default | Meaning |
|----------|---------|---------|
| `parkio.kafka.relay.max-attempts` | `10` | Failed publishes before a row is dead-lettered. |
| `parkio.kafka.relay.batch-size` | `100` | Rows claimed per poll. |
| `parkio.kafka.relay.poll-interval-ms` | `1000` | Relay poll interval. |
| `parkio.kafka.relay.send-timeout-ms` | `10000` | Shared deadline for awaiting a batch's broker acks (sends are pipelined, not serial). |

> **Broker outage.** A shorter outage than 15 minutes dead-letters nothing. In a longer one the rows start to
> count, and those that reach `max-attempts` are dead-lettered: retained with their payload, not lost. For a
> planned longer outage set `parkio.kafka.relay.enabled=false` first.

### Inspection and redrive

`scripts/outbox-deadletter-recovery.sh` lists, retries and acknowledges dead-lettered rows. It writes an audit
row for every action, allows three redrives of a row and resets all its failure columns; an `UPDATE` by hand does
none of that. The steps are in the [redrive runbook](../operations/dlq-redrive-runbook.md).

The consumer DLT side (`parkio.dlt.<service>`) is separate and is monitored/redriven at
the broker level (see below).

## Outbox and inbox retention

Every service that owns `outbox_events` or `inbox_events` runs a bounded,
service-local cleanup job:

- Published outbox rows older than 7 days are deleted. Unpublished rows are
  never deleted by retention cleanup.
- Processed inbox rows older than 30 days are deleted.
- Rows are deleted in batches of the configured size, each in a transaction of its own, and
  the job repeats on a fixed delay. auth-, user-, media-, moderation-, notification-,
  ai-validation-, gamification- and analytics-service go on until nothing old is left, at
  most `parkio.lifecycle.retention.max-run-per-table` (`PT2M`) per table and run, on a
  thread of their own. parking-service deletes up to `max-batches-per-run` (`20`) batches
  per table and run.
- All lifecycle jobs are disabled in test configuration unless a test
  explicitly enables or invokes them.

The property names are local to each service. Compose passes one variable to all nine
services, so a value in the host's env file changes them together; recreate them
afterwards:

| Property | Environment variable | Default |
|----------|----------------------|---------|
| `parkio.lifecycle.retention.outbox-enabled` | `PARKIO_OUTBOX_RETENTION_ENABLED` | `true` |
| `parkio.lifecycle.retention.inbox-enabled` | `PARKIO_INBOX_RETENTION_ENABLED` | `true` |
| `parkio.lifecycle.retention.outbox-retention` | `PARKIO_OUTBOX_RETENTION` | `P7D` |
| `parkio.lifecycle.retention.inbox-retention` | `PARKIO_INBOX_RETENTION` | `P30D` |
| `parkio.lifecycle.retention.max-run-per-table` | `PARKIO_RETENTION_MAX_RUN_PER_TABLE` | `PT2M` (not in parking-service) |
| `parkio.lifecycle.retention.fixed-delay-ms` | `PARKIO_RETENTION_FIXED_DELAY_MS` | `3600000` |
| `parkio.lifecycle.retention.batch-size` | `PARKIO_RETENTION_BATCH_SIZE` | `1000` (parking-service: `5000`) |

Inbox retention bounds the deduplication window. After an inbox row is deleted,
replaying that older Kafka event can execute the consumer again. Production
retention must therefore exceed Kafka retention plus the expected DLT redrive,
replay, and backfill window; temporarily extend or disable cleanup before an
older replay.

> The envelope is a shared **infrastructure** class in
> `platform/parkio-platform`, not a shared domain/event-payload model. The relays
> map `outbox_events` columns → envelope (key = `aggregate_id`, dedup key =
> `event_id`) and mirror the routing fields into Kafka headers. Payload DTOs
> remain service-local.

## Implementation order

1. **(done)** `spring-kafka` per service; common `spring.kafka.*` config; topic + DLT
   provisioning via `KafkaTopicsConfig`; the `event_id` outbox column.
2. **(done for all nine Kafka services)**
   **Outbox relay**: poll unpublished `outbox_events`, wrap each in the envelope (key =
   `aggregate_id`, dedup key = `event_id`), publish with the idempotent producer, mark
   `published=true` only on ack. `ModerationOutboxRelay` routes by event type to
   `parkio.moderation.case` vs `parkio.moderation.action`. `UserOutboxRelay` publishes
   `UserProfileCreated` and `NotificationsSwitchChanged` → `parkio.user.profile`. **All producing relays are now done**,
   and all isolate failures per-row with skip-after-N dead-lettering (see "Outbox DLQ /
   poison-message handling").
3. **(done for user + parking + gamification + notification + analytics + ai-validation + moderation)**
   **Consumer**: `@KafkaListener` → dispatch by `eventType` → existing `handleXxx` use case
   (inbox dedup by `eventId`) → manual ack; `DefaultErrorHandler` +
   `DeadLetterPublishingRecoverer` → `parkio.dlt.<service>`. A service may run multiple
   listeners under one group across topics (e.g. notification now consumes
   `gamification.score`, `parking.spot`, `moderation.action`, `moderation.case` and
   `user.profile`).
   Per-service listeners reuse the service's single string/manual-ack/DLT container factory.
4. **(next)** A **consumer** for `UserProfileCreated` on `parkio.user.profile` (the relay
   is **done** — `UserOutboxRelay`; notification consumes the topic only for
   `NotificationsSwitchChanged`); a
   ~~`ContributionScoreUpdated` consumer~~ (no longer published). **(done)** moderation now
   populates `ownerUserId` on `ParkingSpotRejectedByModerator`.
5. **(partially done)** Outbox-lag metrics are live: every outbox-owning service exports
   `parkio.outbox.unpublished.count` / `parkio.outbox.oldest.unpublished.age.seconds`
   (plus `parkio.inbox.processed.count` where an inbox exists) at `/actuator/prometheus`
   — see `docs/architecture/observability-metrics.md`. **(done)** Producer-side DLQ /
   poison-message handling: all nine relays isolate failures per-row and dead-letter a
   row after `parkio.kafka.relay.max-attempts`, exporting `parkio.outbox.deadlettered.count`
   plus the `parkio.outbox.publish.failed` / `parkio.outbox.deadlettered` counters (see
   "Outbox DLQ / poison-message handling" above). Redrive:
   `scripts/outbox-deadletter-recovery.sh` and `scripts/kafka-dlt-redrive.sh`, both described in the
   [redrive runbook](../operations/dlq-redrive-runbook.md).
   **Consumer lag and DLT depth are monitored at the broker level** (e.g.
   `kafka-consumer-groups.sh --describe`, Burrow, or a Kafka exporter scraping the
   broker) — the apps deliberately do not duplicate them.
6. Later: optional Debezium CDC relay; schema registry; Testcontainers integration tests
   for the live round-trips (currently unit-tested; see backlog below).

## Integration tests (Testcontainers)

Integration tests use Testcontainers for Kafka and production infrastructure that
cannot be represented accurately by H2. They share the normal test source set but
are tagged `integration`, so they are opt-in:

| IT | Module | Verifies |
|----|--------|----------|
| `AuthOutboxRelayKafkaIT` | auth | Real `AuthOutboxRelay` publishes `UserRegistered` to `parkio.auth.user`; asserts topic, key, routing headers and the JSON envelope+payload round-trip. When the outbox row has a trace, it is mirrored into the `traceId` header and envelope. |
| `UserRegisteredConsumerKafkaIT` | user | Envelope produced to a real broker is consumed by the real `UserRegisteredKafkaConsumer`, deserialized and dispatched to the real `UserApplicationService` (in-memory fakes) → profile provisioned **once**; redelivery deduped by the inbox; both deliveries acked. |
| `ParkingOutboxRelayKafkaIT` | parking | Real `ParkingOutboxRelay` publishes `ParkingSpotCreated` to `parkio.parking.spot`, keyed by spot id, with headers. |
| `GamificationKafkaIT` | gamification | (1) `ParkingSpotCreated` envelope → real `ParkingEventsKafkaConsumer` + real `GamificationApplicationService` (fakes) awards owner points **once** across a redelivery (inbox idempotency); (2) a malformed/poison record routed through the **real container factory's error handler** lands on `parkio.dlt.gamification` (DLT behaviour); (3) the dead letter of a readable event is the envelope itself, with the serializer of `application.yml`. |
| `NotificationConsumerFailureKafkaIT` | notification | An event that fails for 10 s because the database is away is handled once and not dead-lettered; an unreadable one is dead-lettered after three attempts. |
| `ParkingPostgisIntegrationTest` | parking | Starts PostGIS 16, runs every parking Flyway migration, validates the schema with Hibernate, verifies the PostGIS extension, location trigger and GiST index, and exercises radius/status/legal/expiry filtering plus nearest-first ordering through the production repository. |
| `OutboxDlqPostgisIntegrationTest` | parking | Starts PostGIS 16 and drives the real `ParkingOutboxRelay` (with a partly-failing Kafka producer) against the real schema: a poison row dead-letters after exhausting attempts, a later row still publishes, and the native claim query then skips both — proving the `dead_lettered` columns/migration and the `published = false AND dead_lettered = false` predicate that mocked unit tests can't exercise. |
| `MediaInfrastructureIntegrationTest` | media | Starts PostgreSQL 16 and MinIO, runs every media Flyway migration with Hibernate validation, then uploads, stats and deletes a PNG through the production MinIO adapter, and verifies a working presigned GET URL on the public endpoint. |

**How to run:** integration tests are tagged `@Tag("integration")` and `@Testcontainers(disabledWithoutDocker = true)`.
- `./gradlew build` / `test` — **unit tests only** (the `integration` tag is excluded); no Docker required, always green.
- `./gradlew integrationTest` — runs all tagged tests; **requires Docker**.
- Service-specific runs are available with
  `./gradlew :services:parking-service:integrationTest`,
  `./gradlew :services:media-service:integrationTest`, etc.
- Images currently match local Compose: Kafka `confluentinc/cp-kafka:7.7.1`,
  PostGIS `postgis/postgis:16-3.7`, PostgreSQL `postgres:16-alpine`, and MinIO
  `ghcr.io/adberilgen35/parkio/minio-server@sha256:6d6262049c4d86f097e9c24275a0b6bff6e41198ba9902c7856a5fbb32de751b`.
- **Docker handling:** without Docker, container suites are discovered and
  **skipped** (not failed) — convenient locally. CI passes
  `-Pparkio.integrationTest.requireDocker=true`, which makes the `integrationTest`
  task **fail fast** if the daemon is unreachable, and fails a suite that finds no
  Docker later in the run instead of skipping it, so neither a misconfigured runner
  nor a daemon that goes away can report a false-green.
- **CI:** these suites run in their own workflow
  (`.github/workflows/backend-integration.yml`) — on PRs that touch
  backend/build/docker paths, nightly, and on demand — not in the fast
  `backend-ci.yml` PR gate. See the README's *Continuous integration* section.
  On pull requests the tasks run in four parallel shards, each still with one
  worker (`scripts/ci/integration_shards.py`); a new module joins the `rest` shard
  by itself, and *Backend integration summary* fails unless the shards together
  ran every integration test exactly once. One shard runs a single
  class, auth-service's long `AccountExistenceTimingPostgresIT`, and another runs
  that module without it. A pull request that changes only other services or `docker/`
  leaves that class to the nightly run on `api`, which runs them all in one job.

### Remaining integration-test backlog
- Consumer-side ITs for the other live flows: parking→{notification, analytics, ai-validation},
  gamification→{notification, analytics}, media→{ai-validation, moderation},
  ai-validation→moderation, moderation→{user, gamification, notification}.
- A full `@SpringBootTest` boot that drives the real `@KafkaListener` containers end-to-end
  (the current ITs invoke the real consumer/relay classes directly against a real broker to
  stay fast and avoid seeding reference data).
- DLT ITs with a broker exist for gamification and notification only. The other seven services are covered
  without one: each extends `ConsumerFailureContract` (test fixtures of `platform/parkio-platform`) with its own
  container factory and the serializer of its `application.yml`.
- Flyway smoke coverage for the remaining service databases and S3 providers
  other than MinIO remain untested.

## Local broker

`docker/docker-compose.yml` runs a single-broker Kafka (KRaft) with
`KAFKA_AUTO_CREATE_TOPICS_ENABLE=false` — hence explicit provisioning. Host listener:
`localhost:29092`; in-cluster: `kafka:9092`.
