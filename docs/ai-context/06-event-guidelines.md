# 06 — Event Guidelines

Asynchronous side effects flow through **Kafka**. Events keep services decoupled.

## When to use events

- Use **events** for side effects and fan-out: scoring, notifications, analytics,
  moderation triggers, read-model updates.
- Use **REST** only when the caller needs an immediate response.
- A service emits events about **its own** domain; it never emits on behalf of
  another service. One exception: a suspension or restoration in the admin panel, or one that
  corrects a decision auth-service refused, is sent by auth-service on moderation's topic
  `parkio.moderation.action`.

## Topic & naming

- Topic per aggregate/domain, `parkio.<service>.<aggregate>`: `parkio.parking.spot`,
  `parkio.moderation.action`, `parkio.gamification.score`. The full list, with partitions
  and retention, is in [kafka-transport.md](../architecture/kafka-transport.md).
- Event type names are past-tense facts: `ParkingSpotCreated`, `ParkingSpotVerified`,
  `ParkingSpotClaimed`, `UserSuspended`, `PointsEarned`. Each one has a section in
  [event-contracts.md](../architecture/event-contracts.md); add yours there.
- Partition by the aggregate id (e.g. `parkingSpotId`, `userId`) to preserve per-entity
  ordering.

## Event envelope

`EventEnvelope` in `platform/parkio-platform`:

```json
{
  "eventId": "uuid",
  "eventType": "ParkingSpotVerified",
  "aggregateType": "ParkingSpot",
  "aggregateId": "spot-uuid",
  "occurredAt": "2026-06-05T18:00:00Z",
  "version": 1,
  "traceId": "...",
  "payload": { }
}
```

- `eventId` is the dedup key for consumers.
- Include `version`; evolve payloads **backward-compatibly** (add optional fields;
  don't repurpose or remove fields). Breaking change → new event type/version.
- Payloads carry **IDs and the minimum data** needed — not another service's full
  domain model.
- Producers persist the current W3C trace context in the outbox when available and
  mirror it into Kafka `traceparent` / `tracestate` / `baggage` headers. The
  existing support-facing correlation id still appears as envelope/header
  `traceId`. Consumers restore `correlationId` and `eventId` into MDC for handler
  execution and clear them afterward; Spring Kafka observation restores the OTel
  trace context.

## Reliability (required for production paths)

- **Outbox (producers):** within the same DB transaction as the state change,
  insert the event into the table `outbox_events`. A relay/poller publishes to Kafka and
  marks it sent. This guarantees the event iff the state change committed.
- **Inbox (consumers):** record handled `eventId`s in the table `inbox_events`;
  skip duplicates. Kafka is **at-least-once**, so redelivery will happen.
- **Idempotent consumers:** handling the same event twice must produce the same
  result (e.g. awarding points keyed by `eventId`).

## Consumption rules

- Consumers commit offsets only after successful processing (+ inbox write).
- Retain published outbox rows for 7 days and processed inbox rows for 30 days
  by default. Inbox cleanup limits the deduplication window: replaying an event
  after its inbox row is removed may process it again, so configure retention
  longer than the operational replay and DLT-redrive window.
- Handle poison messages with a **dead-letter topic**; never block the partition
  indefinitely.
- Do not call back synchronously into the producer inside a consumer if it can be
  avoided — prefer further events.

## Examples

- `parking-service` → `ParkingSpotVerified` → consumed by `gamification` (points and trust),
  `moderation` (a case for a risky spot) and `analytics` (numbers). `gamification` then emits
  `PointsEarned`, from which `notification` tells the owner.
- `moderation-service` → `UserSuspended` → consumed by `auth` (sign-in and sessions), `user`
  (account status), `gamification` (ranking), `parking` (open spots end) and `notification`.
