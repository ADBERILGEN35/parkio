# user-service

User profiles and account management

- **Package:** `com.parkio.user`
- **Default port:** `8082` (override with `SERVER_PORT`)

## Architecture

This service follows clean architecture. Source lives under
`src/main/java/com/parkio/user`:

| Layer            | Responsibility                                                        |
|------------------|-----------------------------------------------------------------------|
| `domain`         | Enterprise rules: entities, value objects, domain services, ports.    |
| `application`    | Use cases / orchestration of domain logic.                            |
| `infrastructure` | Adapters: persistence, messaging, external clients, configuration.    |
| `presentation`   | Inbound adapters: REST controllers, request/response models.          |
| `shared`         | Cross-cutting helpers scoped to this service only.                    |

> This service owns its own models. Domain models are **not** shared across services.

## Identity contract

- **`userId` in the public API means `authUserId`** — the platform-wide user id
  issued by `auth-service` and carried in the JWT `sub` / `X-User-Id` header. This
  is the only id other services and clients use to reference a user (ai-context/03).
- `GET /api/v1/users/{userId}/public-profile` resolves `{userId}` as the
  `authUserId`, and the response `userId` echoes that same `authUserId`.
- **`user_profiles.id` is internal** to user-service (its database primary key). It
  is never accepted as input and never in a public profile. In the API it appears in one
  place: `GET /api/v1/users/me` returns it as `id`,
  because installed web and mobile builds validate that answer with a schema that
  requires the field. No client reads it and clients must not use it to reference a user
  (use `authUserId`). It can be removed once the shared schema no longer requires it and
  the builds that do are no longer in use (after the next mobile release has been
  adopted); `ProfileResponseContractTest` pins it until then.

## Profile text rules

- **Phone number and plate** follow the rule shared with web and mobile (contract C15,
  `domain/ContactFormat`): White_Space and separators are removed, a plate is upper-cased
  with `Locale.ROOT`, then the result is checked. A value equal to the stored one is kept as
  it is. A refused value answers 400 `VALIDATION_FAILED` with a field error naming the field.
  The Java runtime's Unicode tables can be older than the clients': a letter added to Unicode
  since then passes the client rule and is refused by the server.
- **Display name**: 2 to 50 characters once trimmed and no control character (Unicode
  category Cc). In `UserRegistered` an invalid name counts as absent (default name); on a
  profile update it is a field error on `displayName`. A name stored before this rule is
  not re-checked: it loads and stays until the user sets a new one.
- **Other free text** (city, place labels and subtitles, place identity, Smart Return home
  label) refuses U+0000, which PostgreSQL cannot store, with a field error instead of a 500.

## Internal endpoints (service-to-service only)

- `GET /internal/users/{authUserId}/status` → `{ userId, status }`. Used by the
  **gateway** for per-request account-status enforcement (a JWT proves identity, not
  that the account is still active). It returns only the id + account `status`
  (`ACTIVE`/`SUSPENDED`/`BANNED`) — **no** profile data — and a missing profile yields
  `404` (the gateway then refuses the request with `503 ACCOUNT_SETUP_PENDING`, a state
  the apps retry: a new account has no profile for a moment). These `/internal/**`
  paths are **not** routed by the gateway (it forwards only `/api/v1/**`), so they are
  reachable only on the internal network and must never be exposed publicly
  (ai-context/07).

## Published events

user-service writes its events to the transactional outbox in the same transaction as the
change; `UserOutboxRelay` publishes them (`docs/architecture/event-contracts.md`):

- `UserProfileCreated` → `parkio.user.profile`.
- `NotificationsSwitchChanged` → `parkio.user.profile`, keyed by the authUserId. It is written
  whenever `notificationsEnabled` changes (`PATCH /api/v1/users/me/preferences`), and
  notification-service gates every push on it (#666). The one-time migration
  `V22__backfill_notifications_switch_off.sql` queued one for each user who had already turned
  the switch off. When notification-service's copy lags the switch, the operator command
  `scripts/notifications-switch-resync.sh` queues the current switch again, for every user or one
  user (#721; `docs/operations/disaster-recovery-runbook.md`).
- `PreferredLocaleChanged` → `parkio.user.profile`, keyed by the authUserId. It is written
  whenever `preferredLocale` changes (`PATCH /api/v1/users/me/preferences`), so the account
  language outside this service can follow the app language: auth-service consumes it for the
  language of its e-mails.

## Moderation account status (suspend / restore)

user-service consumes `UserSuspended` / `UserRestored` from
`parkio.moderation.action` (group `parkio.user`) and applies the result to
`user_profiles.status`. Two production realities are handled explicitly:

- **Events can arrive before the profile exists** (Kafka gives no cross-topic
  ordering with `UserRegistered` on `parkio.auth.user`). Such events are **never
  dropped**: they are parked in `pending_user_status_events` (keyed by the
  moderation `eventId`) inside the same transaction that marks the inbox row
  processed. When `UserRegistered` later provisions the profile, the **latest
  pending event by `occurredAt`** is applied — a profile provisioned after a
  suspension starts `SUSPENDED` — and the user's pending rows are removed.
- **Events can arrive out of order.** `user_profiles.last_status_event_at`
  records the `occurredAt` of the last applied status event; an event is applied
  only when `occurredAt >= last_status_event_at`. A stale restore therefore never
  overrides a newer suspension (and vice versa). Duplicates are deduplicated by
  `eventId` via `inbox_events`.

auth-service applies the same events to login/refresh independently (see its
README); the gateway's per-request status check uses this service's
`/internal/users/{authUserId}/status` endpoint.

## Run locally

Profile creation, profile/preference commands and reads (read-only transactions
included), late status/projection events, and every saved places, favourites and
recents method keyed by the caller join a service-local PostgreSQL
transaction-scoped owner fence before reading profile state. Erasure takes the
exclusive fence before writing the tombstone and deleting the graph; its ACK outbox
row commits only after admitted writers finish. A saved place, favourite or recent
write that arrives during an erasure waits and then gets `PROFILE_NOT_FOUND`; one
that was admitted first makes the erasure wait and is deleted with the graph,
instead of failing the erasure on the `REFERENCES user_profiles` foreign key
(#597). Only the one-off saved-places HOME backfill, which is keyed by profile id,
relies on that foreign key. A fenced call waits behind an erasure for at most
`parkio.privacy.erasure-fence.lock-timeout` (`PARKIO_USER_ERASURE_FENCE_LOCK_TIMEOUT`,
default `PT2S`, the gateway's status-check budget) and then fails with
`PROFILE_BUSY`. The API returns that as 503, so the gateway's status check fails
closed. A Kafka listener rethrows it, so the event is retried and then
dead-lettered like any other failure, with its inbox claim rolled back. The
erasure's own wait for the exclusive lock is not bounded. Late
registration/status events are inbox-consumed without recreating a profile or
pending-status row. H2 tests do not prove this ordering; `UserErasureFencePostgresIT`
uses real PostgreSQL transactions and deterministic barriers (PA30-S01 / #524,
#597). Production erasure remains disabled pending separate recovery acceptance.

New custom places and favourites also take turns per user: after the fence, the
transaction takes a second advisory lock for that user's lists (`UserOwnerFence.holdLists`)
before it counts the entries, so two requests at once cannot both take the last place
under a limit (20 custom places, 50 favourite destinations, 100 favourite car parks).
Every change of the recents takes the same turn: a full list drops its oldest entry for
a new one, which would fail with 409 if another request removed that entry meanwhile.
The wait has the bound of the fence and the same `PROFILE_BUSY`.

From the repository root:

```bash
./gradlew :services:user-service:bootRun
```

## Build & test

```bash
./gradlew :services:user-service:build
```

## Docker

```bash
docker build -f services/user-service/Dockerfile -t parkio/user-service .
docker run -p 8082:8082 parkio/user-service
```
