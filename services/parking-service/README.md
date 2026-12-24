# parking-service

Parking spots, availability and reservations

- **Package:** `com.parkio.parking`
- **Default port:** `8083` (override with `SERVER_PORT`)

## Architecture

This service follows clean architecture. Source lives under
`src/main/java/com/parkio/parking`:

| Layer            | Responsibility                                                        |
|------------------|-----------------------------------------------------------------------|
| `domain`         | Enterprise rules: entities, value objects, domain services, ports.    |
| `application`    | Use cases / orchestration of domain logic.                            |
| `infrastructure` | Adapters: persistence, messaging, external clients, configuration.    |
| `presentation`   | Inbound adapters: REST controllers, request/response models.          |
| `shared`         | Cross-cutting helpers scoped to this service only.                    |

> This service owns its own models. Domain models are **not** shared across services.

### Parking Session monetary policy

`ParkingSession` is the authoritative validation boundary for supported fee commands: values
requiring rounding, negative values, and values outside `NUMERIC(12,2)` are rejected before
persistence. PostgreSQL owns the valid stored representation and intentionally retains
`NUMERIC(12,2)`; its normal scale coercion is accepted for privileged direct database writes.

Direct SQL, imports, migrations, and repair scripts are operational paths rather than domain
command paths. They must validate monetary inputs before persistence and must not rely on the
database to reproduce aggregate input-validation behavior.

### Community claim and parking session

`POST /api/v1/parking/spots/{spotId}/claim` keeps its existing `PublicSpotResponse` contract and
now atomically creates an ACTIVE `COMMUNITY` parking session for the authenticated claimer. The
spot transition to `FILLED`, parking session, status history, unchanged `ParkingSpotClaimed`
outbox event, and idempotency record commit or roll back together in one local transaction.

Leaving within the undo window (`claimUndoableUntil`, 5 minutes) gives the spot back, whether the
driver cancels the record or completes it: the record is `CANCELLED`, the spot is listed again and
`ParkingSpotClaimUndone` reverses both rewards. The same driver cannot claim that spot again
(`409 SPOT_ALREADY_GIVEN_BACK`). An account claims at most 6 spots in any 60 minutes and 20 in any
24 hours, whatever became of them; one more is refused with `429 CLAIM_LIMIT_REACHED` and
`Retry-After`. `parking_spot_claims` holds one row per claim for that, because people may delete
their parking records; a row goes two days after the claim (`RetentionCleanupJob`) and with the
account.

The repository has no general-purpose rollout toggle suitable for this invariant-changing flow.
Production deployment must therefore be coordinated so every client allowed to invoke community
claim can restore an active session before this backend behavior is exposed. Rollback must also
disable or drain community claims before reverting the backend, so successful claims never run on
a version that omits session creation.

### Withdrawing an own spot

`POST /api/v1/parking/spots/{spotId}/withdraw` ends a spot of the caller's own while it waits for
its review or is published and nobody has taken it. The spot becomes `EXPIRED` with
`parking_spots.end_reason` `WITHDRAWN_BY_OWNER`, which the answers carry as `endReason`; there is no
new status, because installed apps cannot show one they do not know. `expires_at` of a published spot
becomes the time of the withdrawal. Its owner and moderators still open it and its photo; for everyone
else both answer `404 SPOT_NOT_FOUND`. Points already given stay and the photo stays used. A withdrawal
and a claim both lock the spot's row before they read it, so of the two exactly one succeeds. A repeat
gets the same answer, so no `Idempotency-Key` is needed.

## Domain events (outbox)

These events are written to `outbox_events` in the same transaction as the state
change and published by the Kafka relay (ai-context/06). Consumers — notably
gamification — duplicate this contract locally; it is **not** a shared model.
Every payload carries `eventId`, `parkingSpotId`, `ownerUserId`, `status` and
`occurredAt`; action events also carry the `actorUserId` who triggered them.

| Event | When | Key payload fields |
|-------|------|--------------------|
| `ParkingSpotCreatedEvent` | A spot is created | `parkingSpotId`, `ownerUserId`, `mediaId`, `latitude`, `longitude`, `status` (`PENDING_VALIDATION`) |
| `ParkingSpotVerifiedEvent` | A user confirms availability or reports an unconfirmed illegal/risky signal | `parkingSpotId`, `ownerUserId`, `actorUserId`, `result` (`AVAILABLE` or `ILLEGAL_OR_RISKY`), `verificationCount`, `status` (`VERIFIED` or `SUSPICIOUS`) |
| `ParkingSpotMarkedFilledEvent` | Filled-reports cross the threshold | `parkingSpotId`, `ownerUserId`, `status` (`FILLED`) |
| `ParkingSpotClaimedEvent` | A user **successfully claimed/parked in** the spot | `parkingSpotId`, `ownerUserId`, `actorUserId` (claimer), `status` (`FILLED`) |
| `ParkingSpotExpiredEvent` | The validity window elapsed, or the spot was ended before its time: its owner withdrew it (also while it waited for its review) or was suspended | `parkingSpotId`, `ownerUserId`, `status` (`EXPIRED`), `previousStatus`, `reason` (`WITHDRAWN_BY_OWNER`, `OWNER_SUSPENDED`; null for an ordinary expiry) |
| `ParkingSpotRejectedEvent` | Legacy confirmed-rejection contract; no longer emitted for community verification | `parkingSpotId`, `ownerUserId`, `actorUserId`, `result`, `status` (`REJECTED`) |
| `ParkingSpotReviewFailedEvent` | A pending spot moves to the terminal `REVIEW_FAILED`; also re-emitted once, by the opt-in `ReviewFailureReemissionRunner` (#814), for spots that failed before moderation-service consumed it (spot moderation runbook); with reason `OWNER_ERASED`, once, in the same runner's `ERASED_OWNER_SPOTS` mode (#841), for every spot the erasure sentinel owns (owner field the sentinel, `occurredAt` and `previousStatus` from the spot's status history, no `mediaId`) | `parkingSpotId`, `ownerUserId`, `mediaId`, `previousStatus`, `reason`, `attempts` |

`ParkingSpotClaimedEvent` is the authoritative "a user took this spot" signal
(distinct from `ParkingSpotMarkedFilledEvent`, which is driven by community
filled-reports rather than a single claimer). Gamification should reward the
`actorUserId` (claimer) and the `ownerUserId` (contributor) off this event.

## Community illegal/risky reports

A single `ILLEGAL_OR_RISKY` verification reduces confidence and changes the spot
to `SUSPICIOUS`; it does not reject the spot or penalize its owner. Parking emits
`ParkingSpotVerifiedEvent` with that result, and moderation opens a review case.

Only `ParkingSpotRejectedByModerator` is authoritative for rejection and owner
penalties. Parking consumes that moderation action idempotently through
`inbox_events`, changes the spot to `REJECTED`, and records
`MODERATOR_REJECTED` history without emitting another parking rejection event.
This prevents a parking-to-moderation event loop. A moderator decision from the spot
review queue (#808, `fromReviewQueue: true` on `ParkingSpotApprovedByModerator` /
`ParkingSpotRejectedByModerator`) applies only to a spot still in `PENDING_REVIEW`: for
any other spot, or one this service does not know, it is logged and acknowledged without
a change (processing outcome `NOT_IN_REVIEW` / `UNKNOWN_SPOT`), so it never reaches the
dead-letter topic. A moderator never decides on a spot they submitted (owner decision, #808):
moderation-service refuses such a decision, and as a backstop this service ignores any
approval or rejection whose `moderatorUserId` is the spot's owner (outcome `OWN_SPOT`, logged
as a warning). Such an approval would publish the spot and emit `ParkingSpotActivated`, which
earns the owner the upload reward. The consumer is controlled by
`parkio.kafka.moderation-consumer.enabled` /
`PARKIO_MODERATION_CONSUMER_ENABLED` (default `true`).

## Scheduled expiration

Parking spots still expire lazily when their owner or a moderator reads them. A
request that is refused because the spot has elapsed (a detail read by anyone
else, a verification, a claim) writes nothing: the refusal would roll the expiry
back. A scheduled job expires unaccessed `ACTIVE`, `VERIFIED`, and `SUSPICIOUS`
spots whose `expiresAt` has elapsed. Each bounded database batch uses row
locking, transitions each spot once, writes an `EXPIRED` status-history row,
and appends `ParkingSpotExpiredEvent` in the same transaction. Terminal spots
are never selected again. A run goes on batch after batch while spots expire,
for at most `max-run`; the gauge `parkio.parking.expiry.overdue.count` shows
the spots that ended more than five minutes ago and are still open.

Configuration:

| Property | Environment variable | Default |
|----------|----------------------|---------|
| `parkio.lifecycle.parking-expiry.enabled` | `PARKIO_PARKING_EXPIRY_ENABLED` | `true` |
| `parkio.lifecycle.parking-expiry.fixed-delay-ms` | `PARKIO_PARKING_EXPIRY_FIXED_DELAY_MS` | `60000` |
| `parkio.lifecycle.parking-expiry.batch-size` | `PARKIO_PARKING_EXPIRY_BATCH_SIZE` | `100` |
| `parkio.lifecycle.parking-expiry.max-run` | `PARKIO_PARKING_EXPIRY_MAX_RUN` | `PT30S` |
| `parkio.lifecycle.parking-session-stale.enabled` | `PARKIO_PARKING_SESSION_STALE_ENABLED` | `true` |
| `parkio.parking.session.confirm-after` | `PARKIO_PARKING_SESSION_CONFIRM_AFTER` | `PT24H` |
| `parkio.parking.session.reminder-2-after` | `PARKIO_PARKING_SESSION_REMINDER_2_AFTER` | `PT48H` |
| `parkio.parking.session.auto-complete-after` | `PARKIO_PARKING_SESSION_AUTO_COMPLETE_AFTER` | `PT72H` |
| `parkio.parking.session.scheduler-rate` | `PARKIO_PARKING_SESSION_SCHEDULER_RATE` | `PT1H` |
| `parkio.parking.session.scheduler-batch-size` | `PARKIO_PARKING_SESSION_SCHEDULER_BATCH_SIZE` | `100` |
| `parkio.parking.session.reminders-enabled` | `PARKIO_PARKING_SESSION_REMINDERS_ENABLED` | `true` |
| `parkio.parking.session.auto-complete-enabled` | `PARKIO_PARKING_SESSION_AUTO_COMPLETE_ENABLED` | `true` |
| `parkio.parking.session.notification-enabled` | `PARKIO_PARKING_SESSION_NOTIFICATION_ENABLED` | `true` |
| `parkio.parking.session.retention-enabled` | `PARKIO_PARKING_SESSION_RETENTION_ENABLED` | `false` |
| `parkio.parking.session.retention-after` | `PARKIO_PARKING_SESSION_RETENTION_AFTER` | `P365D` |
| `parkio.parking.claim.undo-window` | `PARKIO_PARKING_CLAIM_UNDO_WINDOW` | `PT5M` |
| `parkio.parking.claim.max-per-hour` | `PARKIO_PARKING_CLAIM_MAX_PER_HOUR` | `6` |
| `parkio.parking.claim.max-per-day` | `PARKIO_PARKING_CLAIM_MAX_PER_DAY` | `20` |
| `parkio.parking.retention.ended-spots-enabled` | `PARKIO_PARKING_RETENTION_ENDED_SPOTS_ENABLED` | `true` |
| `parkio.parking.retention.ended-spots-dry-run` | `PARKIO_PARKING_RETENTION_ENDED_SPOTS_DRY_RUN` | `true` |
| `parkio.parking.retention.ended-spots` | `PARKIO_PARKING_RETENTION_ENDED_SPOTS` | `P365D` |
| `parkio.parking.retention.ended-spots-batch-size` (spots) | `PARKIO_PARKING_RETENTION_ENDED_SPOTS_BATCH_SIZE` | `500` |

### Stale parking-session lifecycle

Forgotten ACTIVE sessions are never `EXPIRED`. After `confirm-after` the UI asks for
confirmation (`POST .../confirm-active`). Reminder stages FIRST/SECOND publish
`ParkingSessionReminderRequested` to `parkio.parking.session` for notification-service.
After `auto-complete-after` the scheduler completes with public `completionType=AUTO`
and internal `completionReason=AUTO_TIMEOUT`; while reminders are on, not before SECOND is
`auto-complete-after - reminder-2-after` old. When both reminders are due only SECOND goes out. See
[`docs/operations/parking-session-stale-runbook.md`](../../docs/operations/parking-session-stale-runbook.md).

Durations must satisfy `confirm-after < reminder-2-after < auto-complete-after` or the
service fails at startup when building `ParkingSessionStalePolicy`.

Clients must read effective thresholds from authenticated
`GET /api/v1/parking/sessions/lifecycle-config` (do not hardcode 24h/48h/72h).

The test profile disables this scheduler unless a test explicitly enables it.

### Ended spots

`EndedSpotRetention` (with the other record clean-ups, hourly) deletes a spot a user shared
`ended-spots` after it ended (`FILLED`, `EXPIRED`, `REJECTED`, `REVIEW_FAILED`), with its status
history, verifications and view logs, and sends `ParkingSpotDeleted`, by which media-service deletes
the photo. Each spot goes in its own transaction with its event. Imported parking records are not
touched. A spot stays, and is tried again by a later run, while

- a row of the decision audit, the outcomes, the outcome triggers or the pending rewards refers to
  it (each has its own retention, all in dry run by default; a dead-lettered or unprocessed trigger
  is kept for the operator, and its spot with it);
- moderation-service needs it (`POST /internal/moderation/spot-holds`): a waiting case about it or
  its photo, a decision that can still be appealed, an open appeal. No clear answer (an outage, an
  older image) deletes nothing.

It ships in **dry run**. Metrics: `parkio_parking_ended_spot_retention_dry_run_candidates` (rows a
run would delete; unchanged by a run without an answer from moderation-service; a lower bound when
more than 10,000 spots are due, the most one run looks at),
`parkio_parking_ended_spot_retention_held` (spots moderation still needs) and
`parkio_parking_ended_spot_retention_moderation_unanswered_total`.

**Owner step**, in this order, since deleted rows and photos do not come back:

1. moderation-service and media-service run images that have the endpoint and handle
   `ParkingSpotDeleted`. An older media-service acknowledges the event and keeps the photo for good.
2. The dry runs of `decision-audit-retention`, `outcome-history-retention` and
   `outcome-trigger-retention` are off; until then the spots they refer to stay.
3. The candidate count was read and `moderation_unanswered` does not grow.
4. `PARKIO_PARKING_RETENTION_ENDED_SPOTS_DRY_RUN=false`.

**Rolling back afterwards.** With the dry run of `outcome-history-retention` off (step 2), a
parking-service image from before that retention starts the trust of the reporters concerned over
(`docs/architecture/wp-05-trust-engine-shadow.md`, section 25). Before rolling media-service back to
an image that does not handle `ParkingSpotDeleted`, switch this dry run on again and wait until the
outbox holds no unpublished `ParkingSpotDeleted` and the consumer group `parkio.media.spot` has no
lag. Switching the dry run on again does not stop media-service finishing the photos of spots
already deleted; `PARKIO_MEDIA_UNATTACHED_CLEANUP_ENABLED=false` there does.

A photo whose event is lost (such a rollback, a dead-lettered event nobody replays, a restore of
media-service's database) stays: nothing looks for it again.

## Nearby search bounds

`GET /spots/nearby` accepts optional `radius` and `limit`. Both default from config
(`parkio.parking.search.default-*`) and are capped (`max-radius-meters`,
`max-result-limit`); values `<= 0` or above the cap are rejected with `400`.

Each search writes a `parking_spot_search_logs` row, except a repeat: when the same user searched
within 100 m of the same center, with at least the same radius, in the last 5 minutes, the search is
answered but not logged again (#669). A map left open refetches every 30 s, so it adds at most one
row per area every 5 minutes; a new area or a larger radius is always logged. The server decides; no
client parameter turns the log off.

## Public vs. owner views

`GET /spots/{id}` and `GET /spots/nearby` (and the verify/claim responses) return a
privacy-safe view that omits `ownerUserId`, `confidenceScore`, `verificationCount`
and `filledReportCount`. Owners see those full fields only via
`GET /my-spots` and `GET /my-spots/{id}`.

Spot detail is visibility-gated server-side. The owner and `MODERATOR`/`ADMIN`
callers may view any spot. Other authenticated users may view a spot only while it
is publicly visible: status `ACTIVE` or `VERIFIED`, `expiresAt` in the future, and
not `ILLEGAL_OR_RISKY`. One exception: the driver whose parking record claimed a spot
still opens it, `FILLED`, with `parkingSessionId` (that record) and `claimUndoableUntil`
as in the claim answer, while that record holds the spot; after the claim is taken
back they see what anyone else sees. Hidden, expired, filled, suspicious, rejected or
unknown spots answer `404 SPOT_NOT_FOUND` so callers cannot distinguish "not found"
from "not visible".

Every `PublicSpotResponse` (detail, nearby list, verify and claim answers) carries
`viewerOwnsSpot`: `true` when the signed-in caller owns the spot, `false` otherwise,
`null` for an answer built without a caller. It never names the owner; a client uses
it instead of probing `GET /my-spots/{id}`.

`GET /api/v1/public/explore/facilities` (anonymous Explore) carries `generatedAt`, the
server's clock when the answer was built; its `Cache-Control` stays
`private, max-age=30, stale-while-revalidate=120`, so a client shows the answer's age
from `generatedAt` rather than from when a cache handed it over.

Every answer parking-service gives on `GET /api/v1/parking/facilities/nearby` carries the
header `X-Parkio-Roadside-Published: true|false`: `true` exactly when
`GET /api/v1/parking/roadside/nearby` exists (`parkio.municipal.enabled`,
`parkio.municipal.izelman.enabled` and
`parkio.municipal.izelman.roadside-publication-enabled` all `true`). Clients ask for
roadside parking only after an answer said `true`. `RoadsidePublishedHeaderFilter` sets it
before the gateway check and before the query is read, so refusals and failures carry it
too: the 401 for a request that skipped the gateway, the 400 `MALFORMED_REQUEST` for a
missing or mistyped coordinate, the 400 `INVALID_REQUEST` for a refused query and a 500.
The filter matches the path as Spring MVC routes it, so a spelling that reaches the list
(an encoded letter such as `near%62y`, or a `;` parameter such as `nearby;x=1`) carries it as
well. Answers the API gateway gives on its own never reach parking-service and come without
the header: its 401 and 429, and a 5xx when parking-service cannot be reached. Clients read
the header only on a 2xx and treat an absent header as today's behaviour.

## Spot review queue (#808)

`GET /review-queue` (`MODERATOR` or `ADMIN`) lists the spots waiting in `PENDING_REVIEW`
that can still be published, oldest first, with `createdAt` and `publishableUntil` and without
owner ids. `submittedByYou` is `true` for a spot the calling moderator submitted: they may not
decide on it, and the web queue offers them no decision. `approvalTooLate` and
`reviewSecondsLeft` are decided with this service's clock when the answer is built, by the rule
the approval applies: whether an approval would no longer publish the spot, and the whole
seconds left for one (rounded down, 0 when too late). The approval itself is checked again when
it arrives.

moderation-service asks `GET /internal/parking/spots/{spotId}/submitter-check` (the shared
`X-Gateway-Auth` secret, with the moderator in `X-User-Id`) before it records a review-queue
decision, or a decision on a spot case that does not carry the owner's id. It answers
`{ "spotId", "submittedByUser": true|false }`, never the owner id, and `404 SPOT_NOT_FOUND` for
an unknown spot. Like every `/internal/**` path, the gateway does not route it.

notification-service asks `GET /internal/parking/spots/nearby?lat&lng&radius&limit` for Smart Return's
check around a saved home. It lists what the public search lists, but takes no user id and writes no
`parking_spot_search_logs` row: the person searched nothing.

## Spot photo access (parking-mediated signed URLs)

media-service protects media as owner/moderator-only, so a normal user cannot ask
it directly for another user's spot photo. parking-service mediates that access:
it owns the visibility rules, and media-service trusts it via an internal,
non-public endpoint.

```
GET /api/v1/parking/spots/{spotId}/media-access-url[?variant=original|small]
```

Response:

```json
{
  "spotId": "…",
  "mediaId": "…",
  "accessUrl": "https://…signed…",
  "expiresAt": "2026-06-09T12:05:00Z",
  "variant": "small"
}
```

`variant` (optional, lower case) chooses the copy: `original` (the default) or `small`
(the copy media-service makes for lists and previews, longest edge at most 512 px). An
empty value counts as no value; any other value (also `SMALL`) answers `400 INVALID_REQUEST`
before media-service is asked. The `variant` of the
answer names the copy the URL serves: a photo without a small copy (stored before copies
were made, or no larger than one) is served as `original`, and so is every photo while
media-service does not know the parameter (it then leaves the field out, which this
service reports as `original`). parking-service sends the parameter to media-service only
for `small`, so a request for the original is the same call as before.

Authorization rules (evaluated before any media-service call):

- The **owner** can always fetch their own spot's photo, even when the spot is no
  longer visible.
- Everyone else gets the photo only while the spot is **publicly visible** — the
  same rule as nearby search: status `ACTIVE` or `VERIFIED`, `expiresAt` in the
  future, and not `ILLEGAL_OR_RISKY`. `SUSPICIOUS`, `FILLED`, `EXPIRED` and
  `REJECTED` spots are hidden.
- Hidden/unknown spots answer `404 SPOT_NOT_FOUND` (never `403`), so spot ids
  cannot be probed or enumerated.

When the request is authorized, parking-service calls media-service's internal
endpoint (`POST /internal/media/{mediaId}/access-url`) with the shared
`X-Gateway-Auth` secret and the current `X-Correlation-Id`, and returns the
short-lived signed URL it gets back. If media-service is unavailable or answers
unexpectedly, the endpoint degrades to `503 MEDIA_ACCESS_UNAVAILABLE` (a deleted
media maps to `404`). Storage internals (bucket, object key, checksum) never
appear in any response.

**Frontend flow for a spot photo:**

1. `GET /api/v1/parking/spots/{spotId}` — spot detail contains `mediaId` only.
2. `GET /api/v1/parking/spots/{spotId}/media-access-url` — returns the signed URL
   (`?variant=small` for a list row or a thumbnail, no parameter for the detail view).
3. Render the image from `accessUrl`.
4. The URL expires at `expiresAt` (TTL configured in media-service,
   `parkio.media.access-url-ttl`, default 5 minutes). After expiry, repeat step 2
   — URLs are generated per request and never persisted.

Signed URLs are intentionally **not** included in spot list/nearby responses:
that would mint one signed URL per listed spot per search. Fetch them on demand
from the detail view.

Client configuration:

| Property | Environment variable | Default |
|----------|----------------------|---------|
| `parkio.media.client.base-url` | `PARKIO_MEDIA_SERVICE_URI` | `http://localhost:8084` |
| `parkio.media.client.connect-timeout` | `PARKIO_MEDIA_CLIENT_CONNECT_TIMEOUT` | `2s` |
| `parkio.media.client.read-timeout` | `PARKIO_MEDIA_CLIENT_READ_TIMEOUT` | `5s` |

## HTTP idempotency

These high-risk writes require an `Idempotency-Key` header:

- `POST /api/v1/parking/spots`
- `POST /api/v1/parking/spots/{spotId}/claim`
- `POST /api/v1/parking/spots/{spotId}/verify`

Keys must be 8-128 characters. Frontends should generate a UUID for each user
action and reuse that UUID only when retrying the exact same action. A completed
retry returns the original status and response body without repeating spot,
verification, status-history, or outbox writes. Reusing a key for a different
body or path returns `409 IDEMPOTENCY_KEY_CONFLICT`.

Records are scoped by authenticated user, HTTP method, operation path, and key.
They expire after `parkio.idempotency.ttl` (default `24h`); an expired key may be
used as a new action. Concurrent duplicates serialize on the database uniqueness
constraint. If a persisted request is unexpectedly still marked in progress, the
service returns `409 IDEMPOTENCY_REQUEST_IN_PROGRESS` rather than executing the
write again.

## Backlog (not yet implemented)

- **Enum-set normalization** — `suitable_vehicle_types` / `violation_reasons` are stored
  as comma-separated strings; normalize (Postgres array/`jsonb` + GIN, or a join table)
  before adding vehicle-type-filtered search.

## Run locally

From the repository root:

```bash
./gradlew :services:parking-service:bootRun
```

## Build & test

```bash
./gradlew :services:parking-service:build
```

The normal build uses H2 and does not require Docker. The opt-in infrastructure
test starts the pinned `postgis/postgis:16-3.7`, runs all Flyway migrations with Hibernate
validation enabled, and verifies the PostGIS extension, location trigger, GiST
index, and production nearby query:

```bash
./gradlew :services:parking-service:integrationTest
```

The integration test is skipped cleanly when Docker is unavailable.

## Docker

```bash
docker build -f services/parking-service/Dockerfile -t parkio/parking-service .
docker run -p 8083:8083 parkio/parking-service
```
