# notification-service

Push, email and in-app notifications

- **Package:** `com.parkio.notification`
- **Default port:** `8086` (override with `SERVER_PORT`)

## Architecture

This service follows clean architecture. Source lives under
`src/main/java/com/parkio/notification`:

| Layer            | Responsibility                                                        |
|------------------|-----------------------------------------------------------------------|
| `domain`         | Enterprise rules: entities, value objects, domain services, ports.    |
| `application`    | Use cases / orchestration of domain logic.                            |
| `infrastructure` | Adapters: persistence, messaging, external clients, configuration.    |
| `presentation`   | Inbound adapters: REST controllers, request/response models.          |
| `shared`         | Cross-cutting helpers scoped to this service only.                    |

> This service owns its own models. Domain models are **not** shared across services.

## Responsibilities

notification-service owns **in-app notifications, device tokens, notification
channel preferences and delivery records**. It does not own user profiles, auth,
parking lifecycle, gamification scoring or media (ai-context/03). `user_id` is the
platform-wide authUserId.

## API

All endpoints require the gateway-injected `X-User-Id` and fail closed (`401`) if
it's absent/invalid. A user may only read/modify their **own** notifications and
device tokens (another user's id is treated as `404`).

| Method & path | Purpose |
|---------------|---------|
| `GET /api/v1/notifications/me` | The caller's notifications, newest first: the 50 most recent, or a page (`limit`, `before`, `beforeId`; see "Paging") |
| `GET /api/v1/notifications/me/unread-count` | `{"count": n}`: how many of the caller's notifications are unread, all of them |
| `PATCH /api/v1/notifications/{notificationId}/read` | Mark a notification READ; idempotent: `200` with the notification, also when it races read-all or another mark-read |
| `PATCH /api/v1/notifications/me/read-all` | `{"markedRead": n}`: mark every unread notification of the caller READ, all of them; idempotent |
| `POST /api/v1/notifications/device-token` | Register/re-activate a device token |
| `DELETE /api/v1/notifications/device-token/{tokenId}` | Deactivate a device token |
| `GET /api/v1/notifications/me/preferences` | Channel preferences; `pushEnabled` is the notifications switch as user-service last reported it; `emailEnabled` is always `false` (Parkio sends no e-mail) and `inAppEnabled` always `true` (the list is never off) |
| `PATCH /api/v1/notifications/me/preferences` | Nothing is settable: `pushEnabled` is refused (`400 PUSH_FOLLOWS_NOTIFICATIONS_SWITCH`); `emailEnabled` and `inAppEnabled` are accepted for installed clients and change nothing (NOTIF-12, D-H6) |

**Paging.** `GET /me` answers a bare array, newest first by `createdAt`, then by `id` (both
descending), so notifications of one instant keep one order. Without parameters it answers the 50
most recent, as it did before paging, for the clients already installed.

`createdAt` is the time of what the notification tells: its event's `occurredAt`, or now for an event
without one, or with one in the future. The two are seconds apart unless the event was handled late:
this service was away, or an operator redrove a dead letter. Such a notification stands at its own
time, below newer ones, is unread like any other, and is not pushed (see "Maximum age"). The notice of
several events has the time of the earliest, whichever of them is handled first.

- `limit`: how many at most. Default 50; a value outside 1 to 100 is brought into that range.
- `before` and `beforeId`: the `createdAt`, as the server wrote it, and the `id` of the last
  notification shown. The answer starts with the one after it. One without the other, or a value
  that cannot be read, is `400 MALFORMED_REQUEST`.

The cursor is a position, not a row: the notification it names may be gone by then, and one of
another user only gives a time, never that user's rows. The array carries no "there is more" mark. A
client that wants to know asks for one more than it shows, as the apps do (51, showing 50). Against a
server without paging, which answers 50, they offer no older ones. A page is read through
`idx_notifications_user (user_id, created_at DESC)`, starting at the cursor's time; for a user who
holds a large share of the table PostgreSQL may walk `idx_notifications_created_at` from there instead.

The **unread count** is what the apps' badges show. A notification is unread while its status is
anything but `READ` (`PENDING`, `SENT` or `FAILED`), the rule of `isUnreadNotification` in
`@parkio/types`, and the count covers all of the caller's notifications, so it is right whichever
pages of `GET /me` a client has loaded. Marking a notification read lowers it by one. It reads
`idx_notifications_user_status (user_id, status)` (V19) alone, an index-only scan of the caller's
entries. Notifications are removed 90 days after their `createdAt` (see "Retention").

**Mark all read** is one `UPDATE` of the caller's unread rows, found through the same index: each
becomes `READ` with the read time, and its `version` goes up by one, as a single mark-read would do.
It covers the older ones that a client has not loaded, so it brings the unread count to 0. Rows already `READ` keep their read time, and a second call
marks none.

**A mark-read that races** (#753). A single mark-read that loaded a row before read-all marked it
is refused as stale rather than writing over it. The mark-read endpoint then reads the row once
more, in a new transaction: it finds the row `READ`, writes nothing and answers `200` with the read
notification. So the client sees it read, not an error. The same holds when two mark-reads of one
notification race.

A token must look like an Expo push token (`ExponentPushToken[...]` or `ExpoPushToken[...]`) or like a
raw device token (32 to 512 characters of `A-Z a-z 0-9 _ : . -`: the FCM and APNs tokens that installed
apps register, N9); anything else is refused with the existing `400 VALIDATION_FAILED`, the field
`token` named (NOTIF-09, D-P8).

A registration records the sign-in session it came from, the `X-Parkio-Session-Id` header, in
`device_tokens.session_id` (V20, C23): the gateway sets it from the access token's `sid`. A repeated
registration of the token replaces it, one without the header keeps it, and a value that is not a UUID
is ignored, never refused. `UserSessionsRevoked` (see "Event handling") deactivates the tokens of the
sessions that ended.

Device tokens are **unique per (user, token)** and are **deactivated, not deleted**;
re-registering a deactivated token reactivates it. A push token is **active for at most
one account**: registering it deactivates every other user's active row for that token in
the same transaction, so the account that used the device before stops receiving pushes
there. A transaction-scoped advisory lock on the token serialises concurrent registrations
(the last one wins). The erasure fence is checked first, so an erased user can neither
register nor take a token over.

The handover update finds the other accounts' rows through the partial index
`idx_device_tokens_active_token` on `device_tokens (token) WHERE active` (V17, #601).
From the token lock on, every lock wait of the registration, the handover's row locks
included, gives up after 5 s (`lock_timeout`, set for that transaction only). The holders
take milliseconds: other registrations of the token, an owner deactivating a token, the
erasure handler, and a delivery tick, which writes a token it deactivated after
`DeviceNotRegistered` only when its batch commits. The datasource itself sets no
`lock_timeout` or `statement_timeout`.

A registration that gives up is rolled back and answers the generic `500 INTERNAL_ERROR`,
with no database detail; the error is logged at ERROR. The previous account's row stays
active, so its pushes keep reaching the device. The mobile apps log the failure and
register again only after their next start or sign-in.

## Event handling (inbox)

Upstream events (see `docs/architecture/event-contracts.md`) are consumed
**idempotently** via `inbox_events` (dedup by `eventId`). Inbound DTOs are **local
copies** of the producers' payloads (contracts are duplicated, never shared):

- `UserLevelChanged` → `LEVEL_UP` in-app notification, always a notification of its own
  (never folded into a decision's notice)
- `PointsEarned` → `POINT_EARNED` in-app notification; the upload reward of a published
  share (`PARKING_UPLOAD`, related to its `ParkingSpotActivated`) joins that share's
  publication notice instead; points an accepted appeal gives back (`refund = true`) join
  the appeal's notice
- `PointsDeducted` → `WARNING` in-app notification, except a moderator's penalty, which joins
  the notice of its decision, and a claim's reward taken back (`refund = true`), which joins
  the owner's notice of the undo
- `TrustScoreUpdated` → `trustIncreased` / `trustChanged`, except a moderator's penalty and
  trust given back, which join the notice of their decision as the points do
- **One notice per decision (D-B8).** A spot rejection (`ParkingSpotRejectionApplied`), a
  decision on an account (`ModerationCaseResolved`), an appeal (`AppealResolved` and
  `ModerationDecisionReversed`) and an undone claim (`ParkingSpotClaimUndone`, to the spot
  owner only) each give the user one notice. The points and trust the decision costs or gives
  back, which gamification-service names the decision's event for, join that notice in place,
  whichever event comes first: same row, same read state, one push, the time of the earliest.
  The notice's id is derived from the decision's event id, so a redelivery adds nothing. New
  message keys:
  `spotRejectedPenalty`, `moderationPenalty`, `appealAccepted`, `appealAcceptedNotRestored`,
  `spotClaimUndone`. Whether an accepted appeal restored the account is moderation-service's
  `AppealResolved` to say (`accountRestored`, C3 amendment "Appeal outcome"): `true` tells the
  account restored and counts for the account's status; `false` for a suspension appeal that
  lifted nothing (D-A5) gives `appealAcceptedNotRestored`, which says a later suspension stays
  in force. Without the field (an older moderation image) a reversed suspension says restored. A
  rejection that cost nothing names nothing (C17); one that reached a share after it had
  ended says so (`appliedAfterEnd`, C5), and one of a published share says where its reason and the
  appeal are (`wasPublished`, PG-11). moderation-service's `ParkingSpotRejectedByModerator`,
  `ModerationCaseResolved` with `APPROVE`, and its own `UserSuspended` / `UserRestored` of a
  case tell nothing themselves; the admin panel's suspension and restoration, which belong to
  no decision, are still told. The account's status is told once per change: a
  `UserSuspended`, `UserRestored` or `RESTORE_USER` decision adds no notice when the user's
  account-status notice next before or next after the event's time already says that status. So
  a change handled late is told at its own place in the list and does not hide the next one. The
  user's changes wait for each other, and retention never removes the newest of these notices
  (review of #987). A re-emitted suspension
  still deactivates the device tokens (review of #988), and a moderator's restore, which since
  #993 sends `UserRestored` without a case beside its decision, is one notice in either order.
  A notice an earlier image wrote under the per-spot id is
  rewritten in place instead of adding a second. See
  `docs/architecture/event-contracts.md`, "Decision notices: notification-service consumer".
- `UserSessionsRevoked` (auth-service, `parkio.auth.user`, C23) → no notification; the device
  tokens of the sessions that ended are deactivated, once per event
- `ParkingSpotActivated` (parking-service) → `SYSTEM` notification `spotPublished` for the
  spot owner, with a link to `/spots/{parkingSpotId}`. The upload reward's `PointsEarned`
  names the activation, so its points are written into the same notification in place: one
  publication is one notification, in either order of the two events
- `ParkingSpotCreated` → **no-op for now** (nearby fan-out is backlog)
- `NotificationsSwitchChanged` (user-service, `parkio.user.profile`) → the push
  preference (see "The notifications switch" below); `UserProfileCreated` on the same
  topic is ignored

The texts are in the code (`LocalizedNotificationCatalog`, Turkish and English); nothing reads the seeded
`notification_templates` table any more.
Each created notification appends a `NotificationCreatedEvent` to the outbox.

## Delivery

The service has a production-shaped **push delivery foundation**. It runs locally
with no Firebase/APNS/SMTP credentials.

### In-app vs push

- **In-app**: every notification is stored and recorded as `SENT` immediately. The
  `GET /api/v1/notifications/me` API serves these.
- **Push**: when a notification is created, `NotificationDeliveryService` enqueues
  delivery attempts in `notification_delivery_attempts`:
  - the user's **notifications switch is off** (`push_enabled = false`, see below) → **no**
    attempt is created;
  - what the notification tells happened longer than **`max-age`** ago (see "Maximum age") →
    **no** attempt is created;
  - push allowed + **active device token(s)** → one `PENDING` attempt per active
    token (due immediately via `next_attempt_at`);
  - push **explicitly enabled** + **no active token** → one `SKIPPED` attempt
    (reason `NO_ACTIVE_DEVICE_TOKEN`) for auditability;
  - push **explicitly disabled** → **no** attempt is created;
  - **no preference row** (privacy-safe default) → push is allowed **only if the
    user has an active device token**. Registering a device token is the explicit
    opt-in signal (it requires OS-level push permission); with no preference and no
    token, nothing is recorded.
- **Email**: intentionally **not** implemented (see backlog).

### Recipient locale

Each notification is rendered in the recipient's `preferredLocale`, which this service reads from
user-service (`GET /internal/users/{userId}/preferred-locale`) while it creates the notification.
That happens mostly in the Kafka listener's transaction, so the lookup is bounded (#721): a
user-service that does not connect or answer in time must not hold the listener and its
partition. Any failure, a timeout included, renders the notification in `tr` and logs a warning
(the exception type, no stack trace). `messageKey` is stored with it, so the apps can render it
again in their own language.

| Property | Env var | Default | Meaning |
|----------|---------|---------|---------|
| `parkio.notification.user-service.connect-timeout` | `PARKIO_USER_LOCALE_CONNECT_TIMEOUT` | `1s` | Bound on opening the connection; at most `2s` |
| `parkio.notification.user-service.read-timeout` | `PARKIO_USER_LOCALE_READ_TIMEOUT` | `2s` | Bound on the whole lookup; at most `2s`, so a poll of 100 records stays under the listener's 300s poll interval |

The service refuses to start with a timeout that is not greater than 0 or is longer than `2s`.

### The notifications switch (#666)

The apps' "Bildirimler" switch is user-service's `notificationsEnabled`
(`PATCH /api/v1/users/me/preferences`), and it is the **one on/off source for push**.
user-service writes each change to its outbox as `NotificationsSwitchChanged`
(`authUserId`, `notificationsEnabled`, `occurredAt`; `docs/architecture/event-contracts.md`),
in the same transaction. It publishes the event on `parkio.user.profile`, keyed by the
authUserId. `UserProfileKafkaConsumer` (group `parkio.notification`) applies it to
`notification_preferences.push_enabled` through the inbox:
- **In order:** one user's events share a partition.
- **Latest wins:** `notifications_switch_changed_at` keeps the `occurredAt` applied last, so a
  late or replayed event cannot undo a newer one.
- **Erasure:** an erased user's preferences are not recreated (owner fence).
- **Contract breaks:** an event without the flag fails and is dead-lettered. It is never read
  as off or on.

That row is the value that gates delivery, so **delivery never calls user-service** and keeps
working while user-service is down or restarting:
- **Off:** `NotificationDeliveryService` creates no push attempt for any notification, Smart
  Return included. user-service also stops claiming Smart Return prompts for that user.
- **Already queued:** `PushDeliveryWorker` reads the switch again before each send, so an
  attempt queued before the switch turned off ends `SKIPPED` (`NOTIFICATIONS_SWITCH_OFF`)
  instead of being sent.
- **On again:** pushes resume with the next notification.
- **In-app:** the in-app notification is always created.
- **Lag:** pushes stop and resume as soon as the event is consumed, usually within seconds.

**One writer.** This service's own preference API no longer sets push, so it cannot disagree
with the switch. `PATCH /me/preferences` refuses `pushEnabled` with
`400 PUSH_FOLLOWS_NOTIFICATIONS_SWITCH`. `emailEnabled` and `inAppEnabled` are accepted and change
nothing: the answer always says `false` and `true` (NOTIF-12, D-H6).

**Backfill.** user-service's migration `V22__backfill_notifications_switch_off.sql` queued
one off event for each user who had already turned the switch off (erased users excepted).
So their pushes stop from the first deploy, as soon as this service consumes the topic
(`auto.offset.reset=earliest`; the topic keeps 7 days).

**Re-queue.** This copy can lag the switch: after a restore of either database, after an
event left in the dead-letter topic, after a rollback of user-service alone, or when more than
7 days pass between the two deploys. `scripts/notifications-switch-resync.sh` then queues the
current switch again through user-service's outbox, for every user or one user (#721;
`docs/operations/disaster-recovery-runbook.md`). Each re-queued event carries the time the run
started, so it is newer than the user's earlier events and is applied.

**Legacy rows.** A `push_enabled = false` written earlier through this preference API (no
client ever sent it) stays until the user's next switch change, or a re-queue that includes the
user, which overwrites it.

### Push preference default (product decision)

Push needs an **opt-in signal**: a registered active device token. Registering one
requires the OS push permission. A user this service has no switch event for has no
preference row, and push goes to their active tokens; with no token, nothing is
recorded. Once a switch event has created the row, `push_enabled` (the switch) decides:
- **Off:** no push, even with active tokens.
- **On, with no active token:** one `SKIPPED` attempt is recorded, for auditability.

The preferences API reports push on for users without a row.

Delivery attempts store only a `device_token_id` reference, a provider message id and
a sanitised failure reason — **never** the raw token value (ai-context/07).

### Delivery worker

`PushDeliveryWorker` is a scheduled job that drains **due** `PENDING` push attempts
(`status = PENDING` and `next_attempt_at <= now`), sends each via the configured
`PushNotificationSender`, and marks the attempt `SENT` (with the provider message id)
or records the failure. It is **disabled by default in tests**.

**Backlog.** A tick goes on with the next batch while the last one was full, and begins none after
`max-run`; then the worker pauses for `fixed-delay-ms`. With a pause after every batch, most pushes of
a busy evening would grow older than `max-age` in the queue (DB-11). After a full batch of which the
provider took nothing the tick ends as well: going on would use up the retries of the whole queue
while the provider is down.

**Scheduler.** The worker runs on its own scheduler, `pushDeliveryTaskScheduler`, with
one `push-delivery-` thread. Both Smart Return jobs run on a scheduler of their own,
`smartReturnTaskScheduler`, one `smart-return-` thread; the outbox relay and the retention
cleanup keep Spring Boot's default scheduler, one `scheduling-` thread. While Expo does not
answer, a tick waits out the read timeout once per attempt (see the Expo bounds below), and
only push delivery waits with it (#641). A slow user-service or parking-service holds only
the Smart Return jobs.

**Cluster safety.** Each attempt is claimed with `SELECT … FOR UPDATE SKIP LOCKED`
(one row), sent and recorded in a transaction of its own, so multiple
notification-service replicas can run the worker concurrently without ever sending
the same attempt twice: a row claimed by one replica is invisible to the others while
it is sent. A failed commit can only make that one attempt due again, never the pushes
sent before it in the tick. The pending queue is served by a **partial index**
(`idx_nda_pending_next_attempt` on `next_attempt_at WHERE status = 'PENDING'`) that
stays small as terminal rows accumulate.

**Maximum age.** A push is worth sending only while it is current, so `max-age` counts from the
notification's `createdAt`, the time of its event. A notification whose event is older than that
when it is handled (this service was away for hours, an operator redrives a dead letter of
yesterday) gets no push attempt, whatever its type. It is in the list and in the unread count all the
same. An attempt whose notification has grown older than `max-age` before the worker takes it ends
`SKIPPED` with reason `EXPIRED`. Each batch first marks every `PENDING` attempt that was queued more
than `max-age` ago the same way, in one statement, so a large stale backlog (delivery switched on
after a pause) does not hold up the fresh pushes behind it;
`parkio.notification.delivery.worker.expired.count` counts both. While the worker is disabled, a new
notification records one `SKIPPED` attempt (`PUSH_DELIVERY_DISABLED`) instead of one `PENDING`
attempt per token, so no backlog builds.

**Shutdown.** Once the service is stopping, a tick begins no further batch (DB-11). When shutdown
interrupts a tick that is still sending (the scheduler calls
`shutdownNow()` once the 30s lifecycle stop phase has ended), the send in flight ends as
`PROVIDER_OUTCOME_UNKNOWN`, because Expo may already have it. The tick sends nothing more:
the attempts it has not sent, including one whose token and notification lookups the
interrupt caught, stay `PENDING` and due. The commit releases their claims, and the next
tick, on any replica, takes them (#651, #659). The scheduler then waits up to 5s for that
commit, before the context closes the database. Without the wait, the outcome could roll
back, and the attempt would be sent again after the restart. A stalled tick therefore
holds shutdown for at most about 35s, inside Compose's 45s `stop_grace_period`. The wait
is fixed: no property changes it, and `spring.task.scheduling.shutdown.*` applies only to
Spring Boot's default scheduler.

**Retry / backoff.** A failed send keeps the attempt `PENDING` and pushes
`next_attempt_at` into the future with exponential backoff —
`base-backoff-ms * 2^(attemptCount-1)` (30s, 60s, 120s, … by default) — until
`max-attempts` (default **5**) is reached, at which point the attempt becomes
`FAILED` (terminal). A failing attempt is recorded as state, never thrown, so one
bad attempt cannot roll back the rest of the batch. Failure reasons are sanitised
codes (e.g. `PROVIDER_ERROR`, `DEVICE_TOKEN_INACTIVE`) — never raw provider errors
or token values.

| Property | Env var | Default | Meaning |
|----------|---------|---------|---------|
| `parkio.notification.delivery.push.enabled` | `PARKIO_PUSH_DELIVERY_ENABLED` | `true` | Enable the worker |
| `parkio.notification.delivery.push.provider` | `PARKIO_PUSH_DELIVERY_PROVIDER` | `noop` | `noop`, `expo`, or `fcm-disabled` |
| `parkio.notification.delivery.push.fixed-delay-ms` | `PARKIO_PUSH_DELIVERY_FIXED_DELAY_MS` | `30000` | Worker tick delay |
| `parkio.notification.delivery.push.batch-size` | `PARKIO_PUSH_DELIVERY_BATCH_SIZE` | `100` | Attempts per batch; a tick goes on while its batches are full |
| `parkio.notification.delivery.push.max-run` | `PARKIO_PUSH_DELIVERY_MAX_RUN` | `5m` | A tick begins no further batch after this time; greater than 0 |
| `parkio.notification.delivery.push.max-attempts` | `PARKIO_PUSH_DELIVERY_MAX_ATTEMPTS` | `5` | Attempts before `FAILED` |
| `parkio.notification.delivery.push.base-backoff-ms` | `PARKIO_PUSH_DELIVERY_BASE_BACKOFF_MS` | `30000` | Base retry backoff (doubled per failure) |
| `parkio.notification.delivery.push.max-age` | `PARKIO_PUSH_DELIVERY_MAX_AGE` | `60m` | What happened longer ago than this is not pushed: no attempt is created, and a queued one is skipped (`EXPIRED`); greater than 0 |
| `parkio.smart-return.http.connect-timeout` | `PARKIO_SMART_RETURN_HTTP_CONNECT_TIMEOUT` | `2s` | Connect bound of each Smart Return call to user-service and parking-service; at most `10s` |
| `parkio.smart-return.http.read-timeout` | `PARKIO_SMART_RETURN_HTTP_READ_TIMEOUT` | `10s` | Bound on each whole Smart Return call; at most `30s` (below the 300s return-check claim) |

### Provider modes (local/dev)

- **`noop`** (default): `NoopPushNotificationSender` "delivers" without contacting any
  provider and returns a synthetic provider message id — attempts end up `SENT`. No
  credentials required. This is the local/dev/test default.
- **`expo`**: `ExpoPushNotificationSender` delivers to Expo push tokens via the Expo Push
  API. Requires `PARKIO_EXPO_ACCESS_TOKEN`. Invalid tokens (`DeviceNotRegistered`) are
  deactivated automatically.
- **`fcm-disabled`**: `FcmPushNotificationSender` is a **placeholder** marking where the
  real Firebase Cloud Messaging adapter will live. It performs no network call, needs no
  credentials, and returns a sanitised `FCM_NOT_CONFIGURED` failure. Real FCM is backlog.

### Required env vars for Expo push (hosted beta / production mobile)

| Property | Env var | Default | Meaning |
|----------|---------|---------|---------|
| `parkio.notification.delivery.push.expo.access-token` | `PARKIO_EXPO_ACCESS_TOKEN` | _(empty)_ | Expo access token |
| `parkio.notification.delivery.push.expo.base-url` | `PARKIO_EXPO_PUSH_BASE_URL` | `https://exp.host/--/api/v2` | Expo Push API base |
| `parkio.notification.delivery.push.expo.android-channel-id` | `PARKIO_EXPO_ANDROID_CHANNEL_ID` | `default` | Android notification channel of urgent pushes |
| `parkio.notification.delivery.push.expo.android-quiet-channel-id` | `PARKIO_EXPO_ANDROID_QUIET_CHANNEL_ID` | `quiet` | Android notification channel of every other push (D-P23); `default` puts every push back on one channel |
| `parkio.notification.delivery.push.expo.connect-timeout` | `PARKIO_EXPO_PUSH_CONNECT_TIMEOUT` | `2s` | Bound on opening the connection, TLS handshake included, DNS lookup not included; at most `30s` |
| `parkio.notification.delivery.push.expo.read-timeout` | `PARKIO_EXPO_PUSH_READ_TIMEOUT` | `5s` | Bound on the whole exchange, DNS lookup and connecting included; at most `60s`, and longer than the connect timeout |

The delivery tick sends while it holds the `FOR UPDATE SKIP LOCKED` claims of its batch,
so a send without a bound would stop push delivery until a restart (#595). A connection
that does not open within the connect timeout stays `PROVIDER_UNAVAILABLE` and is retried;
a response that does not complete within the read timeout is `PROVIDER_OUTCOME_UNKNOWN`,
because Expo may already have the request. The read timeout runs from the start of the
exchange, so the connect timeout must be shorter. The connect timeout does not cover the
DNS lookup of the Expo host: the JDK resolves the name before it starts the connect timer,
while the read timeout is already running (#641). When the lookup and the connection
attempt together outlast the read timeout, the send therefore ends at the read timeout as
`PROVIDER_OUTCOME_UNKNOWN` and is not retried, although no connection was opened. That is
the case for a lookup slower than the read timeout, and for one slower than the read
timeout minus the connect timeout (3s with the defaults) when the connect attempt then gets
no answer until the connect timeout. The result errs on the side of no resend. Before the
read timeout, only a refused connection, an unresolved host, no route and the connect
timeout stay `PROVIDER_UNAVAILABLE`. A TLS handshake that fails, rather than gets no
answer, is `PROVIDER_OUTCOME_UNKNOWN` (#659). The service refuses to start with a
zero, negative or over-limit value, or with a connect timeout that is not shorter than the
read timeout; the hosted-beta preflight checks the same rules. The Expo client is always
the JDK HTTP client, whatever factory `spring.http.clients` selects for other clients,
because only its `HttpConnectTimeoutException` is classified as a connect timeout that is
safe to retry. While Expo stalls, a tick ends after one batch, about `batch-size` x `read-timeout`
(100 x 5s by default). While it answers some sends and stalls on others, a tick lasts at most that
much longer than `max-run`. It runs on the worker's own scheduler thread, so no other scheduled
job waits for it (#641).

Push metrics: `parkio.notification.push.{sent,failed,invalid_token,provider_unavailable,outcome_unknown}.count`,
`parkio.notification.delivery.retry.count`, `parkio.notification.delivery.worker.*`.
`provider_unavailable` counts only retryable failures (no connection, or an HTTP rejection
other than 401/403); `outcome_unknown` counts terminal `PROVIDER_OUTCOME_UNKNOWN` results;
HTTP 401/403 counts under `failed`, like the ticket-level credential errors.
The backlog gauges `parkio.notification.delivery.{pending,sent,failed,skipped}.count`: pending is
counted on every scrape (partial index); sent, failed and skipped share one grouped count of the
attempts table, refreshed at most once per `parkio.notification.delivery.metrics.terminal-refresh`
(default `PT1M`). An attempt whose notification or device token no longer exists fails at once
(`NOTIFICATION_NOT_FOUND`, `MISSING_DEVICE_TOKEN`) instead of being retried.

Expo send accepts either a single ticket or a one-element ticket array. `SENT`
means **Expo ticket accepted**, not delivery to FCM/APNs or a device; the real ticket
ID is retained. Missing IDs, malformed/empty responses, a TLS handshake that fails, and
transport failures after the connection is established (read timeouts, resets, unreadable
responses) are terminal `FAILED` with `PROVIDER_OUTCOME_UNKNOWN`: acceptance is unresolved
and the worker does not resend automatically. This trades possible missed notifications for
avoiding duplicate sends when acceptance cannot be established. A failure to
connect (refused, unresolved host, no route, connect timeout) proves Expo never
received the request, so it is `PROVIDER_UNAVAILABLE` and keeps bounded backoff,
like HTTP rejection (except 401/403) and other explicit ticket failures. The one
exception is a slow DNS lookup: when the read timeout ends the send before the connection
attempt has failed, it is `PROVIDER_OUTCOME_UNKNOWN` (see the Expo bounds above).
`DeviceNotRegistered` is terminal and deactivates the token. Credential/configuration
failures (HTTP 401/403, `InvalidCredentials`, `UNAUTHORIZED`, `MismatchSenderId`)
are terminal `PROVIDER_CONFIGURATION_ERROR` and preserve the token. `MessageTooBig` is terminal
`MESSAGE_TOO_BIG` (the same payload is as big at every retry); any other ticket error is
`PROVIDER_REJECTED` and keeps the backoff, since it is mostly `MessageRateExceeded`, which Expo
asks senders to retry with backoff (NOTIF-12).

**How urgently (NOTIF-11).** A push the user acts on now goes out with `priority: high` (Android
delivers it while the phone dozes), `sound: default` (it rings on iOS) and a `ttl` after which Expo
drops it instead of delivering it late: "spots near home" (`SMART_RETURN_AVAILABLE`) 15 minutes, the
Smart Return morning prompt 3 hours (its window), the parking-session reminders
(`parkingSessionReminder1/2`) 1 hour; on Android they go to the `default` channel, which rings.
Every other push never rings, at any hour (D-P23: there are no clock-based quiet hours, and no time
zone is stored): normal priority on Android, no `sound` on iOS, the provider's lifetime, and on
Android the channel `quiet` (`android-quiet-channel-id`), which the app creates with low importance:
no sound, no pop-up, listed with the other notifications. An app that has not created `quiet` yet
shows such a push on expo-notifications' fallback channel, which rings as before (expo-notifications
56, `BaseNotificationBuilder`); nothing is dropped. Each push is still one request: the worker
claims, sends and records one attempt per transaction (#641, #651, #659), and a 100-message request
that times out would leave 100 outcomes unknown instead of one. One request after another is far
below Expo's limit of 600 notifications a second.

**Receipts (NOTIF-05).** A ticket only says Expo accepted the push. `ExpoPushReceiptJob` asks
`/push/getReceipts` for the tickets of `SENT` attempts from `delay` (15 minutes) to 24 hours old, up
to `batch-size` per run, every `fixed-delay-ms`, on a scheduler of its own (`push-receipt-`, one
thread), so a slow Expo holds up neither the delivery tick nor the outbox relay. It reads the batch,
asks Expo with no transaction open and no row held, then records the receipts in one short
transaction; a receipt another run recorded meanwhile is not recorded or acted on again. That
transaction takes every attempt row, then every token row, each in id order, so two instances
recording overlapping batches cannot deadlock. The scheduler does not wait for a run at shutdown: a
run cut short records nothing, and its receipts are asked for again at the next start. A run that
fills its batch continues after its last ticket at the next run, so tickets whose receipts are not
ready do not hold back newer ones. A `DeviceNotRegistered` receipt (the app was uninstalled)
deactivates the attempt's device token, unless the token was registered again after the send, and
records `DEVICE_NOT_REGISTERED` on the attempt; another error records `RECEIPT_ERROR`; each attempt is
read once (`receipt_checked_at`, V21). A receipt not ready yet is asked for at the next run; a failed
request leaves the batch for the next run. A wrongly deactivated token comes back with the app's next
registration. It runs only with the Expo sender: the owner turns it on with push itself, by setting
`PARKIO_PUSH_DELIVERY_ENABLED=true`, `PARKIO_PUSH_DELIVERY_PROVIDER=expo` and `PARKIO_EXPO_ACCESS_TOKEN`
in the production env file. `PARKIO_EXPO_PUSH_RECEIPTS_ENABLED=false` (mapped in the production Compose
file, pinned to the default below by `validate-compose-integration.sh`) stops the receipts alone.
`parkio.notification.push.receipt.device_not_registered.count` counts the tokens it deactivated. See the
[Expo send/ticket/receipt contract](https://docs.expo.dev/push-notifications/sending-notifications/).

| Property | Env var | Default | Meaning |
|----------|---------|---------|---------|
| `parkio.notification.delivery.push.expo.receipts.enabled` | `PARKIO_EXPO_PUSH_RECEIPTS_ENABLED` | `true` | Read receipts (only with provider `expo`) |
| `parkio.notification.delivery.push.expo.receipts.delay` | `PARKIO_EXPO_PUSH_RECEIPTS_DELAY` | `15m` | Age of a ticket before its receipt is asked for; below 24 hours |
| `parkio.notification.delivery.push.expo.receipts.fixed-delay-ms` | `PARKIO_EXPO_PUSH_RECEIPTS_FIXED_DELAY_MS` | `300000` | Pause between runs |
| `parkio.notification.delivery.push.expo.receipts.batch-size` | `PARKIO_EXPO_PUSH_RECEIPTS_BATCH_SIZE` | `300` | Tickets per run and request; 1 to 1000 |

### Retention (D-P1, NOTIF-07)

Two jobs remove what is no longer needed, every `parkio.lifecycle.retention.fixed-delay-ms` (an
hour), each in batches of its own transaction, oldest first, at most 20 batches a run:
`NotificationRetentionJob` removes notifications 90 days after their `createdAt`, with their
delivery attempts; `DeliveryAttemptRetentionJob` removes finished delivery attempts (all but
`PENDING`) 30 days after they were created; below two days it removes nothing, because a sent
attempt's receipt is read up to a day after the send. The notification job also removes the facts
held for a decision whose notice never came (C16, V22), counted with the notifications. A
notification whose metadata names a moderation case
(`caseId`) is kept while that case may still be appealed (`PARKIO_NOTIFICATION_APPEAL_WINDOW`, which
the production Compose file sets from moderation-service's `PARKIO_MODERATION_APPEAL_WINDOW`, so one
switch moves both). A user's newest account-status notice is kept whatever its age: the account's
status is told once per change against it (D-B8). Both ship **in dry run**: a run counts
what it would remove, sets the gauge
`parkio.notification.{notification_retention,delivery_attempt_retention}.dry_run_candidates` and
logs one line. After reading the numbers, the owner sets each `..._DRY_RUN` to `false`. A run that
stops halfway leaves the rest for the next run; a repeated run finds nothing more. A notification
retention below 38 days removes nothing (the run logs an error and counts as in dry run): the
topics give an event back for up to 37 days, and a replayed event must still find its notice, or it
would notify again (D-B8; see "Key lifetime" in `docs/architecture/event-contracts.md`). The 38 days
count from the notice's `createdAt`, the time of its first event, and the topics' 37 from the moment
each event was written to its topic: this holds while a decision's events reach their topics within
about a day of the first, as gamification-service appends the points and trust it moves. A producer
whose relay stood still for longer, a later event or a dead-letter re-drive can bring one back after
more than 38 days, which the default 90 days covers with 52 days to spare. V21 adds the
age indexes the jobs read. The Compose overlay maps the settings with the same defaults, and
`scripts/slack_biz/deploy/civo/validate-compose-integration.sh` checks that they stay equal.

| Env var | Default | Meaning |
|---------|---------|---------|
| `PARKIO_NOTIFICATION_RETENTION_ENABLED` | `true` | Run the notification job |
| `PARKIO_NOTIFICATION_RETENTION_DRY_RUN` | `true` | Count and log only |
| `PARKIO_NOTIFICATION_RETENTION` | `P90D` | Age of a removed notification (a duration in days; below `P38D` nothing is removed) |
| `PARKIO_NOTIFICATION_RETENTION_BATCH_SIZE` | `500` | Notifications per batch |
| `PARKIO_NOTIFICATION_DELIVERY_ATTEMPT_RETENTION_ENABLED` | `true` | Run the attempts job |
| `PARKIO_NOTIFICATION_DELIVERY_ATTEMPT_RETENTION_DRY_RUN` | `true` | Count and log only |
| `PARKIO_NOTIFICATION_DELIVERY_ATTEMPT_RETENTION` | `P30D` | Age of a removed finished attempt (below `P2D` nothing is removed) |
| `PARKIO_NOTIFICATION_DELIVERY_ATTEMPT_RETENTION_BATCH_SIZE` | `500` | Attempts per batch |
| `PARKIO_NOTIFICATION_APPEAL_WINDOW` | `P30D` | How long a notice naming a case is kept at least; Compose sets it from `PARKIO_MODERATION_APPEAL_WINDOW` |

### Required env vars for a real FCM provider (later)

Real FCM is **not** wired yet. When it is implemented, configure (and inject as secrets —
never commit them):

| Property | Env var | Default | Meaning |
|----------|---------|---------|---------|
| `parkio.notification.delivery.push.fcm.enabled` | `PARKIO_FCM_ENABLED` | `false` | Enable real FCM |
| `parkio.notification.delivery.push.fcm.project-id` | `PARKIO_FCM_PROJECT_ID` | _(empty)_ | Firebase project id |
| `parkio.notification.delivery.push.fcm.credentials-location` | `PARKIO_FCM_CREDENTIALS_LOCATION` | _(empty)_ | Service-account credentials location |

## Backlog (not yet implemented)

- **EMAIL delivery** (SMTP / provider): no attempts are created for the EMAIL channel;
  the preferences answer `emailEnabled: false`.
- Real **Firebase/APNS** direct push (the `fcm-disabled` placeholder marks the seam; mobile uses Expo Push today).
- **Nearby fan-out** for `ParkingSpotCreated` once location-based user targeting
  exists.

## Run locally

From the repository root:

```bash
./gradlew :services:notification-service:bootRun
```

## Build & test

```bash
./gradlew :services:notification-service:build
```

## Docker

```bash
docker build -f services/notification-service/Dockerfile -t parkio/notification-service .
docker run -p 8086:8086 parkio/notification-service
```
