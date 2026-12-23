# analytics-service

Event ingestion and analytics aggregation

- **Package:** `com.parkio.analytics`
- **Default port:** `8089` (override with `SERVER_PORT`)

## Architecture

This service follows clean architecture. Source lives under
`src/main/java/com/parkio/analytics`:

| Layer            | Responsibility                                                        |
|------------------|-----------------------------------------------------------------------|
| `domain`         | Enterprise rules: entities, value objects, domain services, ports.    |
| `application`    | Use cases / orchestration of domain logic.                            |
| `infrastructure` | Adapters: persistence, messaging, external clients, configuration.    |
| `presentation`   | Inbound adapters: REST controllers, request/response models.          |
| `shared`         | Cross-cutting helpers scoped to this service only.                    |

> This service owns its own models. Domain models are **not** shared across services.

## Responsibilities

analytics-service owns **event analytics, KPIs, aggregates and reporting
projections**. It is **projection-only** (ai-context/03): it never modifies source
business data and makes no business/moderation decisions. `user_id` is the
platform-wide authUserId.

## Event ingestion

Upstream events (see `docs/architecture/event-contracts.md`) are ingested
**idempotently** via `inbox_events` (dedup by `eventId`). Inbound DTOs are **local
copies** of the producers' payloads (contracts are duplicated, never shared). For
each event the service: records a raw `AnalyticsEvent` (its unique source event id refuses a
replay after the inbox row is gone), then increments the **daily**, **per-user** and (for parking metrics)
**parking-funnel** snapshots — all in one transaction.

| Event | Metric |
|-------|--------|
| `ParkingSpotCreated` | `PARKING_CREATED` |
| `ParkingSpotVerified` | `PARKING_VERIFIED` |
| `ParkingSpotClaimed` | `PARKING_CLAIMED` |
| `ParkingSpotRejected` (legacy) | `PARKING_REJECTED` |
| `ParkingSpotRejectionApplied` (AI or moderator) | `PARKING_REJECTED`, once per spot (`spot_rejection_counts`, no retention) |
| `ParkingSpotRejectedByModerator` | `PARKING_REJECTED`, once per spot, only while no `ParkingSpotRejectionApplied` has been consumed yet |
| `ParkingSessionStarted` (MANUAL) | `PARKING_SESSION_STARTED_MANUAL` → product `parking_session_started` |
| `ParkingSessionStarted` (COMMUNITY) | `PARKING_SESSION_STARTED_COMMUNITY` → product `parking_session_started` |
| `ParkingSessionStarted` (other) | `PARKING_SESSION_STARTED_OTHER` → product `parking_session_started` |
| `ParkingSessionCompleted` | `PARKING_SESSION_COMPLETED` → product `parking_session_completed` (value = duration seconds) |
| `ParkingSessionCancelled` | `PARKING_SESSION_CANCELLED` → product `parking_session_cancelled` (value = duration seconds) |
| `ParkingHistoryDeleted` | `PARKING_SESSION_HISTORY_DELETED` → product `parking_session_history_deleted` (value = deletedCount) |
| `PointsEarned` | `POINTS_EARNED` (value = points); with `refund = true` a penalty refund in `daily_points_refunds` instead |
| `PointsDeducted` with `refund = true` | a reward reversal in `daily_points_refunds` (other deductions are not projected) |
| `ParkingSpotClaimUndone` | one claim out of `PARKING_CLAIMED` of the UTC day of `claimedAt` (daily, funnel, claimer), never below zero |
| `UserLevelChanged` | `LEVEL_UP` |
| `NotificationCreated` | `NOTIFICATION_CREATED` |

Kafka listeners (group `parkio.analytics`):

- `parkio.parking.spot` → `ParkingEventsKafkaConsumer`
- `parkio.parking.session` → `ParkingSessionEventsKafkaConsumer` (S1-P0-09)
- `parkio.gamification.score` → `GamificationScoreKafkaConsumer`
- `parkio.notification.notification` → `NotificationEventsKafkaConsumer`
- `parkio.moderation.action` → `ModerationActionsKafkaConsumer`
- `parkio.privacy.erasure` → `UserErasureKafkaConsumer` (group `parkio.analytics.erasure`)

Session lifecycle details: `docs/architecture/PARKING-SESSION-ANALYTICS-INGESTION.md`.

Raw `analytics_events` rows are kept 45 days after they were stored
(`parkio.lifecycle.retention.analytics-events-retention`, `PARKIO_ANALYTICS_EVENTS_RETENTION`, default
`P45D`: longer than the 30-day topics plus a 7-day segment roll, so the unique source event id still
covers every redelivery after the 30-day inbox row is gone), then deleted in batches by
`RetentionCleanupJob`. The purge ships in dry run (`PARKIO_ANALYTICS_EVENTS_RETENTION_DRY_RUN`, default
`true`): each run logs the number of rows it would delete and sets the gauge
`parkio_analytics_events_retention_dry_run_candidates`, and deletes nothing. Switch it off with
`PARKIO_ANALYTICS_EVENTS_RETENTION_ENABLED=false`. Batches have their own size
(`PARKIO_ANALYTICS_EVENTS_RETENTION_BATCH_SIZE`, default 1000). A retention below `P38D` (30 days of inbox
rows plus the redelivery window) would let a replayed event count twice: with such a value a run deletes
nothing, logs an error naming the value and the floor, and reports the candidates as a dry run does; the
service still starts. Snapshots are not affected.

The daily claim count can be off by one only when a claim or its undo went through the dead-letter
topic: an undo processed before its claim finds nothing to take (the claim then counts), and an undo
whose claim was never counted takes out another claim of that day. Normal delivery is ordered: both
events are on `parkio.parking.spot` with the spot id as key.

Counts accumulate as `event_count`; `POINTS_EARNED` and terminal session metrics also accumulate
into `sum_value` (points / duration seconds).

## API

Platform (aggregate) endpoints are **`ADMIN`-only** reporting (separation of duties —
moderators have no access): they require `ADMIN` in the gateway-injected `X-User-Roles`
header, enforced both at the gateway and re-checked in the controller (defense in depth,
fail closed → `403`). The personal endpoint reads the gateway-injected `X-User-Id` and
only lets a user view their own analytics.

| Method & path | Access | Purpose |
|---------------|--------|---------|
| `GET /api/v1/analytics/overview` | `ADMIN` | Lifetime KPI totals |
| `GET /api/v1/analytics/daily` | `ADMIN` | Daily time series (per metric), `from` / `to` range |
| `GET /api/v1/analytics/points-refunds` | `ADMIN` | Penalty refunds and reward reversals per day, same range |
| `GET /api/v1/analytics/users/{userId}` | owner | A user's own metrics (`X-User-Id` must match; else `403`) |
| `GET /api/v1/analytics/parking` | `ADMIN` | Parking funnel totals |
| `GET /api/v1/analytics/metrics` | `ADMIN` | All metric totals |

`overview` reports `totalParkingCreated`, `totalParkingVerified`,
`totalParkingClaimed`, `totalParkingRejected`, `totalPointsEarned`,
`totalLevelUps`, `totalNotificationsCreated`.

Range of `daily` and `points-refunds`: `from` and `to` are ISO dates (`yyyy-MM-dd`), UTC days, both
inclusive and both optional. Without `to` the range ends today (UTC); without `from` it starts 365
days before `to` (366 days in all). At most 366 days. Answers: `400 INVALID_REQUEST` (`from` after `to`:
message `from must not be after to`; too long: `The range may cover at most 366 days`), `400
MALFORMED_REQUEST` (not a date: `must be a date in the form yyyy-MM-dd`); each names the parameter in
`fieldErrors[0].field` with that text in `fieldErrors[0].message`.

## Backlog (not yet implemented)

- Snapshot **recompute** job (raw `analytics_events` rows only cover the last 45 days).
- Weekly/monthly rollups (the `TimeGranularity` enum is defined; only daily is wired).
- No BI tooling or dashboards are implemented here. The service emits no analytics events; its
  `outbox_events` table carries only the answers to account erasures.

## Run locally

From the repository root:

```bash
./gradlew :services:analytics-service:bootRun
```

## Build & test

```bash
./gradlew :services:analytics-service:build
```

## Docker

```bash
docker build -f services/analytics-service/Dockerfile -t parkio/analytics-service .
docker run -p 8089:8089 parkio/analytics-service
```
