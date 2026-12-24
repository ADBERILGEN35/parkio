# Event Contract Registry

This is the canonical registry of every domain event currently defined in Parkio.
It is the source of truth for **producers**, **consumers**, and **payload schemas**.
It complements [`../ai-context/06-event-guidelines.md`](../ai-context/06-event-guidelines.md)
and [`kafka-transport.md`](kafka-transport.md) (topic map, partitioning, retention, DLT
and producer/consumer config); where this file and code disagree, the code is
authoritative and this file must be updated in the same change.

> Per ai-context/01 and /03, event **payloads** are never a shared library. Each
> consumer duplicates the payload contract locally as its own DTO. This registry
> is documentation for payload models — copy the schema, don't import it.
>
> The transport envelope is different: the service-agnostic Kafka
> `EventEnvelope` lives in `platform/parkio-platform` so compatibility
> annotations and wire names cannot drift between services. Its `payload` remains
> an opaque `JsonNode`; domain event payloads are still service-owned.

## Transport & delivery

- Events are produced via the **transactional outbox**: a row is written to the
  producer's `outbox_events` table in the same transaction as the state change. The
  service's relay (`*OutboxRelay`) publishes unpublished rows to **Kafka**.
- Delivery is **at-least-once**. Consumers must be **idempotent** and deduplicate by
  `eventId` (via their `inbox_events` table). Redelivery must be safe.
- Partition by the **aggregate id** to preserve per-entity ordering.

### Outbox row (transport envelope)

Each event is stored/transported with this envelope metadata (outbox columns),
separate from the JSON `payload`:

| Field | Meaning |
|-------|---------|
| `event_id` | The domain event's `eventId` — the **dedup key**, stored as its own column. |
| `aggregateType` | The aggregate kind (e.g. `ParkingSpot`, `Media`, `AuthUser`, `GamificationUser`). |
| `aggregateId` | The aggregate's id; also the Kafka partition key. |
| `eventType` | The event name (e.g. `ParkingSpotCreated`). |
| `occurredAt` | When the event occurred (UTC). |
| `payload` | The JSON document described in each event's **Payload schema** below. |

Kafka records use the shared `com.parkio.platform.messaging.EventEnvelope`
transport record with top-level JSON fields `eventId`, `eventType`,
`aggregateType`, `aggregateId`, `occurredAt`, `version`, `traceId`, and
`payload`. The record ignores unknown future envelope fields.

> The outbox row's primary key `id` is a **separate** random row id, **not** the event's
> `eventId`. The `eventId` is also stored in its own `event_id` column (added across all
> services) so the relay reads the dedup key without parsing the JSON `payload`; a partial
> `UNIQUE (event_id)` index guards against accidental double-publish. The `payload` JSON
> still repeats `eventId` and `occurredAt` (they are part of the event record). `eventId`
> is the **dedup key** consumers must use.

## Global conventions

- **Identifiers**: UUID, serialized as a JSON string.
- **Timestamps**: `occurredAt` is an instant, serialized ISO-8601 UTC (e.g.
  `2026-06-07T12:00:00Z`) in payloads and in the Kafka header. The envelope's own `occurredAt`
  is a **number** of seconds since 1970 (e.g. `1780833600.000000000`): the producer's Kafka
  serializer writes it. Consumers read both forms.
- **Enums**: serialized as their **name** string (e.g. `"AVAILABLE"`).
- **Money/points**: integers (JSON number).
- **`userId` semantics**: every `userId`/`ownerUserId`/`actorUserId`/`verifierUserId`
  is the **platform-wide authUserId** issued by auth-service.

### Consumer (de)serialization requirements

Every consumer's JSON reader (and the producer's outbox serializer) **must** be
configured so the contracts above hold and evolve safely:

- **`FAIL_ON_UNKNOWN_PROPERTIES = false`** — consumer DTOs are intentionally narrower
  subsets of producer payloads; unknown/new fields must be ignored (rule 4 below).
- **`JavaTimeModule` registered** with **ISO-8601 timestamps**
  (`WRITE_DATES_AS_TIMESTAMPS = false`) so `Instant`/`occurredAt` round-trips as
  `2026-06-07T12:00:00Z`, not an epoch number. This is about payloads; for the envelope see
  "Global conventions".
- **Enums as strings** — producers serialize enums by `name()`; consumers read enum
  fields **as `String`** (not as a local enum copy) so unknown future enum values
  deserialize safely (treat as "other").
- **Unknown future fields ignored** — never reject a payload for carrying a field the
  consumer doesn't know about.

> Spring Boot's autoconfigured `ObjectMapper`, which every `*KafkaConsumer` uses, does all of this:
> it registers `JavaTimeModule`, writes no numeric timestamps and ignores unknown properties. A
> mapper built by hand (`new ObjectMapper()`) does none of it.

## Versioning & compatibility rules (apply to ALL events)

1. **Payloads are append-only.** Fields are only ever added, never removed.
2. **Existing fields never change meaning** (or type, or units, or nullability from
   required→optional in a breaking way).
3. **New fields are optional by default.** Producers may start emitting a new field
   at any time; the absence of a field must be valid.
4. **Consumers must ignore unknown fields** (configure JSON readers to not fail on
   unknown properties).
5. A change that would violate 1–4 (rename, remove, repurpose, type change) is a
   **breaking change** and requires a **new event type / version** (e.g.
   `ParkingSpotClaimedV2`), with the old one kept until all consumers migrate.
6. **Current version of every event below is `1`.** The envelope carries it as `version`;
   payloads have no such field.

---

# Auth

## UserRegisteredEvent

- **Producer:** `auth-service`
- **Consumers:** `user-service` (`UserRegisteredKafkaConsumer`, topic `parkio.auth.user`, group
  `parkio.user`; provisions a default profile). Planned: `notification-service` (welcome message).
- **Envelope:** `aggregateType=AuthUser`, `aggregateId=userId`, `eventType=UserRegistered`.

### Payload schema

| Field | Type | Required | Meaning |
|-------|------|----------|---------|
| `eventId` | UUID (string) | yes | Unique event id; consumer dedup key. |
| `userId` | UUID (string) | yes | The new account's authUserId (platform-wide user id). |
| `email` | string | yes | The registered email (PII — consumers minimise/retain per ai-context/07). |
| `occurredAt` | timestamp (UTC) | yes | When registration committed. |
| `locale` | string | no | UI language chosen at registration, `tr` or `en` (lower case). Appended later: events written before it do not carry it; a consumer keeps the product default (`tr`) when it is missing or another value. user-service stores it as the profile's preferred locale and uses it for the default display name. |
| `displayName` | string or null | no | Display name given at registration (C9, D-D5): 2–50 characters, trimmed, validated like the profile's. Appended later: null or absent when none was given and in events written before it; a consumer then uses its default display name. |

```json
{
  "eventId": "2b3c...",
  "userId": "9f1a...",
  "email": "rider@parkio.example",
  "occurredAt": "2026-06-07T12:00:00Z",
  "locale": "tr",
  "displayName": "Rider One"
}
```

- **Version:** 1.
- **Compatibility:** append-only; `userId` is the stable join key — never repurpose.
- **Emitted once per account:** when a registration creates it. A later registration of the same unverified
  address emits `UserRegistrationRestarted` instead (below).
- **Erasure (AUTHINF-11):** when an account's erasure completes, auth-service rewrites the payload of the
  account's stored `UserRegistered` rows: `email` becomes the account's tombstone address and `displayName`
  null. A row not yet published is published in that form.

## UserRegistrationRestartedEvent

- **Producer:** `auth-service` (D-D3 amendment (e)), when a registration of an address whose account is still
  unverified starts that account's registration again: the same password again (taken over or a fresh link), or
  another password (the account is cleared and keeps no password until the mailbox owner chooses one).
- **Consumers:** `user-service` (`UserRegisteredKafkaConsumer`, same topic `parkio.auth.user` and group
  `parkio.user`): sets the profile's display name and preferred locale; creates the profile, without an
  address, when its `UserRegistered` never arrived. Idempotent by `eventId` (inbox). No event goes back. An
  event older than the user's own last change of the name or the language (`user_profiles.user_edited_at`) or
  than the last restart applied to the profile (`user_profiles.registration_restarted_at`, both user V28)
  changes nothing, so restarts that arrive out of order end as they happened. `notification-service`
  (`AuthUserKafkaConsumer`) reads the same topic and skips the type.
- **Envelope:** `aggregateType=AuthUser`, `aggregateId=userId` (the record key, so it follows the account's
  `UserRegistered` in its partition), `eventType=UserRegistrationRestarted`.

| Field | Type | Required | Meaning |
|-------|------|----------|---------|
| `eventId` | UUID (string) | yes | Unique event id; consumer dedup key. |
| `userId` | UUID (string) | yes | The account's authUserId. |
| `displayName` | string or null | no | The name typed at this registration when the same password was given; null when the account was cleared for another password (a stranger's text never reaches the owner's profile). Null, or a name the profile rule refuses, means the default name. |
| `locale` | string | yes | Language of this registration, `tr` or `en`. Another value keeps the product default. |
| `occurredAt` | timestamp (UTC) | yes | When auth-service applied the registration, read under the account's row lock, so the restarts of one account carry times in the order they were applied. user-service skips a restart older than the last one it applied. |

- **Version:** 1. Carries no address.
- **Deploy order:** user-service first. A user-service image from before this event logs it at debug level and
  acknowledges it, so the name and language it carries would be lost if auth-service published it first.
- **Erasure (AUTHINF-11):** when an account's erasure completes, its stored rows' `displayName` becomes null.

## UserSessionsRevokedEvent

- **Producer:** `auth-service`, in the transaction that ends the sessions (topic `parkio.auth.user`, key
  `userId`).
- **Consumers:** `notification-service` (C23): `device_tokens.session_id` (V20) keeps the
  `X-Parkio-Session-Id` header a device registration arrived with. On this event, once per `eventId`: when
  `endedSessionId` is null it deactivates the account's device tokens with `lastRegisteredAt <= occurredAt`;
  when it is set, the account's device tokens with that `session_id`. No notification is sent. `user-service`
  reads the same topic and skips the type.
- **Envelope:** `aggregateType=AuthUser`, `aggregateId=userId`, `eventType=UserSessionsRevoked`.

### Payload schema

| Field | Type | Required | Meaning |
|-------|------|----------|---------|
| `eventId` | UUID (string) | yes | Unique event id; consumer dedup key. |
| `userId` | UUID (string) | yes | The account whose sessions ended (authUserId; partition key). |
| `reason` | string | yes | `SIGN_OUT_EVERYWHERE`, `PASSWORD_CHANGED`, `PASSWORD_RESET`, `ADMIN_ENDED_ALL`, `ADMIN_ENDED_ONE` or `REFRESH_TOKEN_REUSE`. Informative: a consumer treats a value it does not know like the others. |
| `endedSessionId` | UUID (string) or null | yes | The one session that ended: its refresh-token family id, which is the `sid` claim of its access tokens and the gateway's `X-Parkio-Session-Id`. Null when every session of the account ended. |
| `occurredAt` | timestamp (UTC) | yes | When the sessions ended. |

```json
{
  "eventId": "6d0e...",
  "userId": "9f1a...",
  "reason": "ADMIN_ENDED_ONE",
  "endedSessionId": "c41b...",
  "occurredAt": "2026-12-10T12:00:00Z"
}
```

- **Version:** 1. **Compatibility:** append-only.
- **Emitted for:** sign-out everywhere, password change, password reset (these three also when no session
  was active), an operator ending every session (`endedSessionId` null) or one session (set), and a replayed
  refresh token, which ends its own session (set). **Not emitted for** a sign-out on one device, a suspension
  or an erasure (their own events reach the consumers) or a session that reaches its absolute lifetime.
- **Session id:** every access token of a session carries `sid` = the session's refresh-token family id, from
  sign-in and every rotation; appeal sessions and tokens issued before the claim carry none, and nothing may
  require it. The gateway removes any client `X-Parkio-Session-Id` on every request and sets it from `sid`
  where it sets `X-User-Id`. It is an opaque id like the user id (it may be logged where the user id is), not
  a credential.
- **Rollback:** an older auth-service image has no topic for the type: it records each unpublished row as a
  failed attempt without holding back the others. Older consumers skip the type, the claim and the header.

---

# User

## UserProfileCreatedEvent

- **Producer:** `user-service` (relay: `UserOutboxRelay` → `parkio.user.profile`).
- **Expected consumers:** **none yet.** Published for completeness / future read-model
  projections (e.g. analytics, notification welcome flows). Consumers must dedup by
  `eventId` when added.
- **Envelope:** `aggregateType=UserProfile`, `aggregateId=authUserId`,
  `eventType=UserProfileCreated`.

### Payload schema

| Field | Type | Required | Meaning |
|-------|------|----------|---------|
| `eventId` | UUID (string) | yes | Unique event id; consumer dedup key. |
| `userProfileId` | UUID (string) | yes | The internal user-service profile id (this service's own aggregate id). |
| `authUserId` | UUID (string) | yes | The platform-wide user id (partition key). |
| `occurredAt` | timestamp (UTC) | yes | When the profile was created. |

- **Version:** 1.
- **Compatibility:** append-only. `authUserId` is the stable platform-wide join key;
  `userProfileId` is user-service-internal and should not be used as a cross-service key.

## NotificationsSwitchChangedEvent

- **Producer:** `user-service`. It is written to the outbox in the same transaction as the
  change of `notificationsEnabled` (`PATCH /api/v1/users/me/preferences`), and only when the
  value changes. The relay is `UserOutboxRelay` → `parkio.user.profile`. The one-time migration
  `V22__backfill_notifications_switch_off.sql` queued one off event for each user who had already
  turned the switch off (erased users excepted). The operator command
  `scripts/notifications-switch-resync.sh` queues the current switch again, for every user or one
  user, when the consumer's copy lags (#721). Its `occurredAt` is the time the run starts, so each
  one is newer than the user's earlier events; see the disaster-recovery runbook.
- **Consumers:** `notification-service` (`UserProfileKafkaConsumer`, group `parkio.notification`).
  It writes the flag to `notification_preferences.push_enabled`, which gates every push, both when
  a push is enqueued and when it is sent (#666). It dedupes by `eventId` through the inbox, and the
  latest `occurredAt` wins. It recreates nothing for an erased user, and it dead-letters a payload
  without the flag instead of reading it as off or on.
- **Envelope:** `aggregateType=UserPreference`, `aggregateId=authUserId` (the record key, so one
  user's changes stay in order), `eventType=NotificationsSwitchChanged`.
- **Shared fixture:** `docs/architecture/event-fixtures/NotificationsSwitchChanged.json`. The
  producer test (`NotificationsSwitchEventContractTest`, user-service) checks the outbox payload
  against its field names and JSON types, and the consumer tests (`UserProfileKafkaConsumerTest`,
  `NotificationsSwitchConsumerFlowTest`, notification-service) read it. A rename on either side
  fails a build.

### Payload schema

| Field | Type | Required | Meaning |
|-------|------|----------|---------|
| `eventId` | UUID (string) | yes | Unique event id; consumer dedup key. |
| `authUserId` | UUID (string) | yes | The platform-wide user id (partition key). |
| `notificationsEnabled` | boolean | yes | The notifications switch after the change: `false` stops every push for the user. |
| `occurredAt` | timestamp (UTC, microseconds) | yes | When the switch changed; the latest wins. |

- **Version:** 1.
- **Compatibility:** append-only.

## PreferredLocaleChangedEvent

- **Producer:** `user-service`. It is written to the outbox in the same transaction as the change of
  `preferredLocale` (`PATCH /api/v1/users/me/preferences`, which both apps call when the user picks a
  language), and only when the value changes. The relay is `UserOutboxRelay` → `parkio.user.profile`.
  Languages stored before this event existed are not re-sent.
- **Consumers:** `auth-service` (`UserProfileKafkaConsumer`, group `parkio.auth`), so that
  `auth_users.preferred_locale` (the language of the verification e-mail and its resend) follows the app
  language. It dedupes by `eventId` through the inbox and keeps the latest `occurredAt`
  (`preferred_locale_changed_at`); it does nothing for an unknown or erased account (status
  `ERASURE_IN_PROGRESS` or `ERASED`), for a language it does not support, or for a payload without
  `authUserId` or `occurredAt`. notification-service also reads `parkio.user.profile` and ignores this type.
- **Envelope:** `aggregateType=UserPreference`, `aggregateId=authUserId` (the record key),
  `eventType=PreferredLocaleChanged`.
- **Ordering:** partition order per user is best effort only. `UserOutboxRelay` sends a batch at once
  and retries a failed row in a later poll, after newer rows with the same key, so an older change can
  arrive after a newer one. A consumer orders by `occurredAt` and keeps the latest, never the last
  record it received.
- **Shared fixture:** `docs/architecture/event-fixtures/PreferredLocaleChanged.json`. The producer test
  (`PreferredLocaleEventContractTest`, user-service) checks the outbox payload against its field names
  and JSON types, and the consumer test (`UserProfileKafkaConsumerTest`, auth-service) reads it.

### Payload schema

| Field | Type | Required | Meaning |
|-------|------|----------|---------|
| `eventId` | UUID (string) | yes | Unique event id; consumer dedup key. |
| `authUserId` | UUID (string) | yes | The platform-wide user id (partition key). |
| `preferredLocale` | string (enum) | yes | The language after the change: `tr` or `en`. New values may be added; a consumer ignores one it does not support. |
| `occurredAt` | timestamp (UTC, microseconds) | yes | When the language changed; the latest wins. |

- **Version:** 1.
- **Compatibility:** append-only.

## UserRegistered: user-service consumer

- **Name typed at registration (`displayName`, optional).** user-service gives the new profile this name
  when it is valid by the profile's own name rule (2 to 50 characters once trimmed, no control character of
  Unicode category Cc; stored trimmed). When it is missing (an auth-service before the field) or invalid, the profile gets the default name in the
  registration language (`Sürücü XXXX` / `Driver XXXX`, the first four characters of the account id). An
  invalid name never fails or dead-letters the event.
- **Redelivery.** The profile is created once: a redelivered or replayed event finds it and changes nothing,
  so a name the user changed afterwards stays.
- **Tests:** `UserApplicationServiceTest` (name used, invalid or missing name, redelivery),
  `UserRegisteredKafkaConsumerTest` (the payload field is read).

---

# Media

> `MediaUploadedEvent` exposes the storage `bucketName`/`objectKey` to **internal
> event consumers** only; these are never returned on the public media API.

## MediaUploadedEvent

- **Producer:** `media-service`
- **Consumer:** `ai-validation-service` (`MediaEventsKafkaConsumer`: checks the photo and publishes
  `AiValidationCompleted` without a spot id).
- **Envelope:** `aggregateType=Media`, `aggregateId=mediaId`, `eventType=MediaUploaded`.

### Payload schema

| Field | Type | Required | Meaning |
|-------|------|----------|---------|
| `eventId` | UUID (string) | yes | Unique event id; dedup key. |
| `mediaId` | UUID (string) | yes | The stored media object's id (the external reference other services hold). |
| `ownerUserId` | UUID (string) | yes | Uploading user (authUserId). |
| `bucketName` | string | yes | Storage bucket (internal). |
| `objectKey` | string | yes | Generated storage object key (internal; random, never user-derived). Photos stored by earlier versions have the uploader's id in it. |
| `contentType` | string | yes | Normalized stored MIME type. Uploads are currently re-encoded to `image/jpeg`. |
| `fileSize` | integer | yes | Normalized stored size in bytes (> 0). |
| `checksum` | string | yes | SHA-256 hex of the normalized stored content (duplicate-detection key). |
| `claimedRegionX`, `claimedRegionY`, `claimedRegionWidth`, `claimedRegionHeight` | number | no | The part of the photo the uploader marked, as fractions of the image (0 to 1); all four `null` when nothing was marked. |
| `occurredAt` | timestamp (UTC) | yes | When the upload was validated/stored. |

- **Version:** 1.
- **Compatibility:** append-only. `mediaId`/`checksum` are stable identifiers.

## MediaRejectedEvent

- **Producer:** `media-service`
- **Consumer:** `moderation-service` (`MediaEventsKafkaConsumer`): opens a case for `IMAGE_SAFETY` and
  `PARKING_RELEVANCE`, which media-service does not send today, and ignores every other type.
- **Envelope:** `aggregateType=Media`, `aggregateId=mediaId`, `eventType=MediaRejected`.

### Payload schema

| Field | Type | Required | Meaning |
|-------|------|----------|---------|
| `eventId` | UUID (string) | yes | Unique event id; dedup key. |
| `mediaId` | UUID (string) | yes | Correlation id for the rejection. No media row is persisted on rejection, so this is a **generated** id, not a stored media id. |
| `ownerUserId` | UUID (string) | yes | The user whose upload was rejected. |
| `validationType` | string (enum) | yes | Which check failed: `FILE_SIZE`, `MIME_TYPE`, `DUPLICATE`, `MALWARE_SCAN`, `IMAGE_SAFETY`, `PARKING_RELEVANCE` (the last two are reserved: nothing sends them today). |
| `reason` | string | yes | Short human-readable reason. |
| `checksum` | string | no | SHA-256 of the content; present for duplicate rejections, otherwise `null`. |
| `occurredAt` | timestamp (UTC) | yes | When the rejection occurred. |

- **Version:** 1.
- **Compatibility:** append-only. New `validationType` values may be added — consumers
  must tolerate unknown enum values (treat as "other").

---

# Parking

All parking **spot** events share: `aggregateType=ParkingSpot`, `aggregateId=parkingSpotId`,
and every payload carries `eventId`, `parkingSpotId`, `ownerUserId`, `status`,
`occurredAt`. Action events also carry `actorUserId` (the user who triggered it).
`status` is the spot's status **after** the event: one of `PENDING_VALIDATION`, `PENDING_REVIEW`,
`ACTIVE`, `VERIFIED`, `SUSPICIOUS`, `FILLED`, `EXPIRED`, `REJECTED`, `REVIEW_FAILED`.

ParkingSession lifecycle events use a separate aggregate/topic — see
`ParkingSessionStartedEvent` / `Completed` / `Cancelled` below.

## ParkingSpotCreatedEvent

- **Producer:** `parking-service`
- **Expected consumers:** `ai-validation-service` (`ParkingEventsKafkaConsumer`: checks the photo for
  the spot); `analytics-service` (`ParkingEventsKafkaConsumer`: counts the spot);
  `gamification-service` (`ParkingEventsKafkaConsumer`: pays the owner's upload reward only when
  `status` is already public, which no new spot is; `ParkingSpotActivated` pays it);
  `moderation-service` (spot owner for account erasure, #841);
  `media-service` (`ParkingSpotEventsKafkaConsumer`, group `parkio.media.spot`, inbox dedupe:
  marks `mediaId` attached to the spot, so the owner's delete answers `409 MEDIA_IN_USE` and the
  unattached-photo clean-up skips it; events without `mediaId` are ignored).
  `notification-service` receives it and creates no notice.
- **Envelope:** `eventType=ParkingSpotCreated`.

| Field | Type | Required | Meaning |
|-------|------|----------|---------|
| `eventId` | UUID (string) | yes | Dedup key. |
| `parkingSpotId` | UUID (string) | yes | The created spot's id. |
| `ownerUserId` | UUID (string) | yes | Contributor (authUserId). |
| `mediaId` | UUID (string) | yes | External reference to the spot's photo (media-service). |
| `latitude` | number | yes | WGS84 latitude. |
| `longitude` | number | yes | WGS84 longitude. |
| `status` | string (enum) | yes | `PENDING_VALIDATION` at creation: the spot waits for the photo check and is not visible to others. |
| `occurredAt` | timestamp (UTC) | yes | Creation time. |

- **Version:** 1. **Compatibility:** append-only.
- **Consumer behavior — `moderation-service`** (`ParkingEventsKafkaConsumer`, group
  `parkio.moderation`, #841): reads `eventId`, `parkingSpotId`, `ownerUserId` and `occurredAt`
  only, and ignores the other fields. Inbox dedup by `eventId`. It keeps the spot's owner and
  creation time (`spot_owners`; the first row of a spot is kept) so that the owner's account
  erasure can find the spot: a case an AI result or a report opens about it carries no owner id.
  If the owner is already erased (its tombstone), it writes no owner row and closes the spot's
  moderation as the erasure would have (spot recorded as ended with `OWNER_ERASED`, open cases
  `EXPIRED`), stamped with `occurredAt` or a time the case already had, never the clock. It never
  copies `ownerUserId` onto a case, so the event cannot make anyone the target of a
  `ParkingSpotRejectedByModerator` penalty. It publishes nothing. An event without
  `parkingSpotId`, `ownerUserId` or `occurredAt` is logged and acknowledged. Do not re-emit this
  event to backfill moderation-service: the other consumers would count the spot and check its photo
  again.

## ParkingSpotModerationRetryRequestedEvent

- **Producer:** `parking-service` (topic `parkio.parking.spot`), when a spot in `PENDING_VALIDATION` has no
  AI result by its deadline and may be asked for again: at most
  `parkio.parking.moderation.max-validation-attempts` (3) times, each time with a longer deadline. After the
  last one the spot becomes `REVIEW_FAILED` (`ParkingSpotReviewFailed`). A spot that has become too old to be
  published is not asked for again.
- **Consumers:** `ai-validation-service` (`ParkingEventsKafkaConsumer`, group `parkio.aivalidation`): checks the
  photo as on `ParkingSpotCreated`, and answers with `AiValidationCompleted` in every case. (The first request
  stays unanswered when the check fails for a passing reason.) The other consumers of the topic skip the type.
- **Envelope:** `aggregateType=ParkingSpot`, `aggregateId=parkingSpotId`,
  `eventType=ParkingSpotModerationRetryRequested`.

| Field | Type | Required | Meaning |
|-------|------|----------|---------|
| `eventId` | UUID (string) | yes | Dedup key. Every retry has its own, so the consumer checks the photo again. |
| `parkingSpotId` | UUID (string) | yes | The spot (partition key). |
| `ownerUserId` | UUID (string) | yes | The spot's owner (authUserId). |
| `mediaId` | UUID (string) | yes | The photo to check. |
| `attempt` | integer | yes | The number of the retry, from 1. |
| `deadlineAt` | timestamp (UTC) | yes | When parking-service stops waiting for this retry. |
| `occurredAt` | timestamp (UTC) | yes | When the retry was requested. |

- **Version:** 1. **Compatibility:** append-only.

## ParkingSpotActivatedEvent

- **Producer:** `parking-service`, when a spot is published: it leaves `PENDING_VALIDATION` or
  `PENDING_REVIEW` for `ACTIVE` because the AI gate passed it, the decision authority published
  it, or a moderator approved it. A spot is published at most once, so there is at most one
  event per spot. A spot that is past `max-publishable-age` at that moment fails its review
  instead (`ParkingSpotReviewFailed`) and is never activated.
- **Consumers:** `gamification-service` (`ParkingEventsKafkaConsumer`, group
  `parkio.gamification`, inbox dedupe) pays the owner the upload reward (`PARKING_UPLOAD_OWNER`)
  and names this event as the `relatedEventId` of the `PointsEarned` it writes.
  `notification-service` (`ParkingEventsKafkaConsumer`, group `parkio.notification`, inbox
  dedupe) tells the owner that the share is live; see "Consumer behavior" below.
- **Envelope:** `eventType=ParkingSpotActivated`, `aggregateType=ParkingSpot`, topic
  `parkio.parking.spot`.

| Field | Type | Required | Meaning |
|-------|------|----------|---------|
| `eventId` | UUID (string) | yes | Dedup key. gamification-service passes it on as `PointsEarned.relatedEventId`. |
| `parkingSpotId` | UUID (string) | yes | The published spot (partition key). |
| `ownerUserId` | UUID (string) | yes | Spot owner (authUserId). |
| `mediaId` | UUID (string) | yes | The spot's photo (media-service). |
| `status` | string (enum) | yes | Resulting status (`ACTIVE`). |
| `occurredAt` | timestamp (UTC) | yes | Publication time. |

- **Version:** 1. **Compatibility:** append-only.
- **Consumer behavior: `notification-service`.** It reads `eventId`, `parkingSpotId`,
  `ownerUserId` and `occurredAt`, the time the notice carries, and ignores the other fields.
  - **Notice:** one in-app notification (plus one push attempt per active device token, as for
    every notification) of type `SYSTEM`, metadata `messageKey=spotPublished`, `parkingSpotId`,
    `deeplink=/spots/{parkingSpotId}`. The title and body are rendered in the owner's language.
    It is not a new notification type: the web and mobile clients validate `type` against a
    closed list and would reject the whole notification list for a value they do not know. A
    client that does not know `spotPublished` shows the stored title and body.
  - **One notice per publication:** the upload reward gamification-service pays for the same
    activation (`PointsEarned`, `sourceType=PARKING_UPLOAD`, `relatedEventId` = this `eventId`)
    gets no notice of its own. Its `points` and `totalPoints` are added to the publication
    notice in place: same row and read state, the time of the earlier of the two events, no
    second push and no second `NotificationCreated`. The text then says that the share is live
    and what it earned. Both
    handlers claim the inbox key `nameUUIDFromBytes("SpotPublishedNotice|" + eventId)` (event
    type `SpotPublishedNotice`) in the transaction that creates the notice, and the notice's id
    is `nameUUIDFromBytes("SpotPublishedNotice|notification|" + eventId)`, so the second event
    finds what the first one created. A notice takes one reward. gamification-service pays one
    upload reward per activation (one ledger entry per event), so a second one is not a flow
    today; a `PARKING_UPLOAD` reward that named the same activation with other `points` or
    another `totalPoints` would be announced on its own instead of being lost. A level the
    reward reaches is a different outcome and keeps its `LEVEL_UP` notice.
  - **Push:** one push attempt per notice and device token, queued by the event that creates
    the notice; the event that rewrites it queues none. The delivery worker reads the notice
    when it sends, so the push normally carries the final text; one sent between the two
    events carries what the notice said then. A publication handled more than an hour late
    queues none ("Late events" under "Decision notices: notification-service consumer").
  - **Order:** the activation is normally handled first. The two events come from different
    topics, so the reward can be handled first; it is then announced as any reward
    (`POINT_EARNED`, `pointEarned`) under the derived id, and the activation rewrites that
    notice in place into the publication notice and keeps its points. Handled at the same time,
    the two wait for each other on the inbox key.
  - **No reward:** when gamification-service pays nothing for the activation, or pays later,
    the notice says only that the share is live.
  - **Erasure:** the owner fence runs before anything is written. An owner erased after the
    event was written, or the erasure sentinel as owner, gets nothing: no notification, no push
    attempt, no key.
  - **Key lifetime:** the key lives as long as inbox rows
    (`parkio.lifecycle.retention.inbox-retention`, 30 days). The notice lives until notification
    retention removes it: 90 days after its `createdAt` by default, never less than 38 days (a
    shorter setting removes nothing; see the service README). Both handlers therefore also look
    for the notice itself. An activation replayed after the key is gone (a dead-letter replay, a
    consumer offset reset) finds its notice and leaves it as it is, and a reward that arrives
    after that still joins a publication notice that has no points yet. A reward replayed after
    that finds its own `points` and `totalPoints` in the notice and adds nothing. An activation
    or a reward replayed after the notice is gone would announce it again. The topics give an
    event back for at most 37 days (30 days and a 7-day segment roll), so the 38-day floor keeps
    every notice for as long as an event of it can come back. The floor counts from the notice's
    `createdAt`, the time of its first event, the 37 days from each event's append: it holds while
    both events are appended within about a day of the publication. A later one, or a dead-letter
    re-drive (14 days and a 7-day roll after the record was dead-lettered), can come back later;
    the default 90 days leave 52 days for that.
  - **Contract breaks:** a missing `eventId`, `parkingSpotId` or `ownerUserId`, or an unreadable
    payload, throws before the inbox claim. The listener's error handler retries the record
    twice and then publishes it to `parkio.dlt.notification` and moves on.
  - **Rollout:** activations a notification-service without this consumer acknowledged are not
    read again (the group's offset is past them). Their rewards are announced as plain rewards,
    as before.

## ParkingSpotVerifiedEvent

- **Producer:** `parking-service`
- **Consumers** (each `ParkingEventsKafkaConsumer`): `gamification-service` (owner and verifier rewards for
  `AVAILABLE`); `moderation-service` (opens a case for `ILLEGAL_OR_RISKY`); `analytics-service` (counts an
  `AVAILABLE` one). `notification-service` ignores it.
- **Envelope:** `eventType=ParkingSpotVerified`.

| Field | Type | Required | Meaning |
|-------|------|----------|---------|
| `eventId` | UUID (string) | yes | Dedup key. |
| `parkingSpotId` | UUID (string) | yes | The verified spot. |
| `ownerUserId` | UUID (string) | yes | Spot owner. |
| `actorUserId` | UUID (string) | yes | The verifier (never the owner). |
| `result` | string (enum) | yes | `AVAILABLE` or the unconfirmed community signal `ILLEGAL_OR_RISKY`. |
| `verificationCount` | integer | yes | Total AVAILABLE verifications so far. |
| `status` | string (enum) | yes | `VERIFIED` for available confirmation; `SUSPICIOUS` for illegal/risky input. |
| `occurredAt` | timestamp (UTC) | yes | Verification time. |

- **Version:** 1. **Compatibility:** append-only.

## ParkingSpotMarkedFilledEvent

- **Producer:** `parking-service`
- **Expected consumers:** `notification-service` (notify owner), `analytics-service`.
  Planned. `moderation-service` (`ParkingEventsKafkaConsumer`, group `parkio.moderation`) records
  the spot's end for staff (`spotEndedAt` / `spotEndReason = FILLED`) and keeps its case open.
  (Distinct from a claim — this is community filled-reports crossing the
  threshold, not a single claimer.)
- **Envelope:** `eventType=ParkingSpotMarkedFilled`.

| Field | Type | Required | Meaning |
|-------|------|----------|---------|
| `eventId` | UUID (string) | yes | Dedup key. |
| `parkingSpotId` | UUID (string) | yes | The spot now marked filled. |
| `ownerUserId` | UUID (string) | yes | Spot owner. |
| `status` | string (enum) | yes | Resulting status (`FILLED`). |
| `occurredAt` | timestamp (UTC) | yes | When it was marked filled. |

- **Version:** 1. **Compatibility:** append-only.

## ParkingSpotClaimedEvent

- **Producer:** `parking-service`
- **Consumers** (each `ParkingEventsKafkaConsumer`): `gamification-service` (owner + claimer rewards);
  `analytics-service` (counts the claim); `moderation-service` (records the spot's end for staff,
  `spotEndReason = CLAIMED`, case kept open; a later `ParkingSpotClaimUndone` removes that
  record). `notification-service` ignores it.
- **Envelope:** `eventType=ParkingSpotClaimed`.
- **Semantics:** a user **successfully claimed/parked in** the spot. This is the
  authoritative "spot taken by a user" signal (vs `ParkingSpotMarkedFilled`).

| Field | Type | Required | Meaning |
|-------|------|----------|---------|
| `eventId` | UUID (string) | yes | Dedup key. |
| `parkingSpotId` | UUID (string) | yes | The claimed spot. |
| `ownerUserId` | UUID (string) | yes | Spot owner (rewarded as contributor). |
| `actorUserId` | UUID (string) | yes | The claimer (never the owner). |
| `status` | string (enum) | yes | Resulting status (`FILLED`). |
| `occurredAt` | timestamp (UTC) | yes | Claim time. |

- **Version:** 1. **Compatibility:** append-only.
- **Undo:** a claim may be taken back inside `parkio.parking.claim.undo-window`; then
  `ParkingSpotClaimUndone` follows for the same spot.

## ParkingSpotClaimUndoneEvent

- **Producer:** `parking-service`, once, when the claimer ends the parking record of a claim, by
  cancel or by complete, strictly before its undo window ends
  (`parkio.parking.claim.undo-window`, default `PT5M`, never past the spot's expiry; `PT0S` turns it
  off) and the spot is listed again with its original expiry. Not emitted when the spot stays
  taken: its lifetime ended, or a moderator's rejection or the owner's suspension was recorded on
  it after the claim.
- **Consumers** (each `ParkingEventsKafkaConsumer`): `gamification-service` (takes back the rewards of
  the claim it names); `moderation-service` (removes the end recorded for the claim);
  `notification-service` (one notice to the spot's owner, none to the claimer: see
  "Decision notices: notification-service consumer"); `analytics-service` (takes the claim out of
  its counts).
- **Transport:** topic `parkio.parking.spot`, key `spotId`; `eventType=ParkingSpotClaimUndone`,
  `aggregateType=ParkingSpot`, `aggregateId=spotId`.

| Field | Type | Required | Meaning |
|-------|------|----------|---------|
| `eventId` | UUID (string) | yes | Dedup key. |
| `spotId` | UUID (string) | yes | The spot listed again (partition key). |
| `ownerUserId` | UUID (string) | yes | Spot owner. |
| `claimerUserId` | UUID (string) | yes | The driver who took the claim back. |
| `claimedAt` | timestamp (UTC) | yes | When the claim was made (the `ParkingSpotClaimed` it reverses). |
| `occurredAt` | timestamp (UTC) | yes | When the claim was taken back. |

- **Version:** 1. **Compatibility:** append-only.
- **Once per spot and claimer:** a driver who gave a spot back cannot claim it again, also after deleting
  the parking record (owner decision 2026-12-24). Events from before that rule can name the same spot
  and claimer more than once, each with its own `claimedAt`.

## ParkingSessionStartedEvent

- **Producer:** `parking-service`
- **Expected consumers:** `analytics-service` (live, S1-P0-09 —
  [`PARKING-SESSION-ANALYTICS-INGESTION.md`](PARKING-SESSION-ANALYTICS-INGESTION.md)).
  Not a substitute for `ParkingSpotClaimed` (spot fan-out remains on `parkio.parking.spot`).
- **Envelope:** `aggregateType=ParkingSession`, `aggregateId=sessionId`,
  `eventType=ParkingSessionStarted`.
- **Topic:** `parkio.parking.session` (key = sessionId).
- **Semantics:** authoritative create of an ACTIVE private parking session
  (MANUAL HTTP start or COMMUNITY claim session create).

| Field | Type | Required | Meaning |
|-------|------|----------|---------|
| `eventId` | UUID (string) | yes | Dedup key. |
| `sessionId` | UUID (string) | yes | ParkingSession id. |
| `userId` | UUID (string) | yes | Session owner (authUserId). |
| `status` | string (enum) | yes | `ACTIVE` after create. |
| `source` | string (enum) | yes | Domain `ParkingSource` (`MANUAL`, `COMMUNITY`, …). |
| `startedAt` | timestamp (UTC) | yes | Server-controlled session start. |
| `occurredAt` | timestamp (UTC) | yes | When the fact was committed. |

- **Version:** 1. **Compatibility:** append-only.
- **Privacy:** no coordinates, fees, reminders, idempotency keys, or spot ids.

## ParkingSessionCompletedEvent

- **Producer:** `parking-service`
- **Expected consumers:** `analytics-service` (live, S1-P0-09).
- **Envelope:** `aggregateType=ParkingSession`, `aggregateId=sessionId`,
  `eventType=ParkingSessionCompleted`.
- **Topic:** `parkio.parking.session` (key = sessionId).
- **Semantics:** authoritative ACTIVE → COMPLETED transition.

| Field | Type | Required | Meaning |
|-------|------|----------|---------|
| `eventId` | UUID (string) | yes | Dedup key. |
| `sessionId` | UUID (string) | yes | ParkingSession id. |
| `userId` | UUID (string) | yes | Session owner. |
| `status` | string (enum) | yes | `COMPLETED`. |
| `source` | string (enum) | yes | Immutable session source. |
| `startedAt` | timestamp (UTC) | yes | Original start. |
| `endedAt` | timestamp (UTC) | yes | Server-controlled completion time. |
| `occurredAt` | timestamp (UTC) | yes | When the fact was committed. |
| `completionReason` | string (enum) | no (additive) | Internal provenance: `MANUAL`, `AUTO_TIMEOUT`, `USER_CONFIRMATION`, `ADMIN`, `SYSTEM`, `API`, `MIGRATION`. Legacy producers omit; consumers must tolerate null. Public HTTP still exposes coarse `completionType` MANUAL/AUTO only. |
| `confirmedAt` | timestamp (UTC) | no (additive) | Last `lastConfirmedAt` heartbeat before completion (may equal `startedAt`). |
| `sessionDurationSeconds` | long | no (additive) | `endedAt - startedAt` in whole seconds; null if timestamps invalid. Never negative from parking-service. |

- **Version:** 1. **Compatibility:** append-only (additive fields above).
- **Privacy:** no coordinates or idempotency keys. Duration may be derived by consumers from timestamps when `sessionDurationSeconds` is absent.

## ParkingSessionReminderRequestedEvent

- **Producer:** `parking-service` (stale-session scheduler)
- **Expected consumers:** `notification-service` (in-app + push). `analytics-service` **ignores** this type (ack, no projection).
- **Envelope:** `aggregateType=ParkingSession`, `aggregateId=sessionId`,
  `eventType=ParkingSessionReminderRequested`.
- **Topic:** `parkio.parking.session` (key = sessionId).
- **Semantics:** request to notify the owner that an ACTIVE session needs confirmation.
  Dedup: outbox `eventId` + notification inbox `tryClaim(eventId)`. Persist
  `reminder_stage` in the same parking TX before/with the outbox append so retries do not
  re-emit the same stage.

| Field | Type | Required | Meaning |
|-------|------|----------|---------|
| `eventId` | UUID (string) | yes | Dedup key. |
| `sessionId` | UUID (string) | yes | ACTIVE session id. |
| `userId` | UUID (string) | yes | Session owner. |
| `stage` | string (enum) | yes | `FIRST` (24h) or `SECOND` (48h). When both are due only `SECOND` is emitted: a session can have a `SECOND` without a `FIRST`. |
| `startedAt` | timestamp (UTC) | yes | Session start. |
| `lastConfirmedAt` | timestamp (UTC) | no | Confirmation heartbeat. |
| `occurredAt` | timestamp (UTC) | yes | When the reminder was requested. |

- **Version:** 1. **Compatibility:** append-only.
- **Privacy:** no coordinates.

## ParkingSessionCancelledEvent

- **Producer:** `parking-service`
- **Expected consumers:** `analytics-service` (live, S1-P0-09).
- **Envelope:** `aggregateType=ParkingSession`, `aggregateId=sessionId`,
  `eventType=ParkingSessionCancelled`.
- **Topic:** `parkio.parking.session` (key = sessionId).
- **Semantics:** authoritative ACTIVE → CANCELLED transition.

| Field | Type | Required | Meaning |
|-------|------|----------|---------|
| `eventId` | UUID (string) | yes | Dedup key. |
| `sessionId` | UUID (string) | yes | ParkingSession id. |
| `userId` | UUID (string) | yes | Session owner. |
| `status` | string (enum) | yes | `CANCELLED`. |
| `source` | string (enum) | yes | Immutable session source. |
| `startedAt` | timestamp (UTC) | yes | Original start. |
| `endedAt` | timestamp (UTC) | yes | Server-controlled cancel time stored on the row. |
| `occurredAt` | timestamp (UTC) | yes | When the fact was committed. |

- **Version:** 1. **Compatibility:** append-only.
- **Privacy:** no coordinates or idempotency keys.

## ParkingHistoryDeletedEvent

- **Producer:** `parking-service`
- **Expected consumers:** `analytics-service` (live, WP-07 PR-6).
- **Envelope:** `aggregateType=ParkingSession`, `aggregateId=sessionId` (single delete) or
  `aggregateId=userId` (bulk delete), `eventType=ParkingHistoryDeleted`.
- **Topic:** `parkio.parking.session` (key = `aggregateId`).
- **Semantics:** authoritative hard-delete of owned terminal ParkingSession history. Does
  not reverse prior lifecycle analytics rows — records a deletion counter only.

| Field | Type | Required | Meaning |
|-------|------|----------|---------|
| `eventId` | UUID (string) | yes | Dedup key. |
| `userId` | UUID (string) | yes | Session owner (authUserId). |
| `scope` | string (enum) | yes | `SINGLE_TERMINAL_SESSION` or `ALL_TERMINAL_HISTORY`. |
| `sessionId` | UUID (string) | single only | Deleted session id; null for bulk. |
| `deletedCount` | integer | yes | Rows removed (`1` for single). |
| `occurredAt` | timestamp (UTC) | yes | When the delete committed. |

- **Version:** 1. **Compatibility:** append-only.
- **Privacy:** no coordinates, session payloads, or idempotency keys.

Operational producer rules: [`PARKING-SESSION-LIFECYCLE-EVENTS.md`](PARKING-SESSION-LIFECYCLE-EVENTS.md).

## ParkingSpotExpiredEvent

- **Producer:** `parking-service`
- **Expected consumers:** `notification-service`, `analytics-service` (planned);
  `moderation-service` (records the spot's end for staff: `spotEndReason` is the event's optional
  `reason` when present, e.g. `OWNER_SUSPENDED` or `WITHDRAWN_BY_OWNER`, else `EXPIRED`; the case
  stays open and decidable. When `previousStatus` is `PENDING_VALIDATION` or `PENDING_REVIEW` the
  spot was never published and takes no decision: the open cases of the spot and of its photos close
  as `EXPIRED` with `reason` as their `expiryReason`, later decisions get `409 CASE_EXPIRED` and no new
  case opens, whether the AI result comes before or after this event).
- **Envelope:** `eventType=ParkingSpotExpired`.
- **Semantics:** the spot's time ran out, or it was ended before its time for the `reason` given.
  A spot its owner withdrew may never have been published: it then ends with this event and not
  with `ParkingSpotReviewFailed`, which would tell the owner about a review that failed.

| Field | Type | Required | Meaning |
|-------|------|----------|---------|
| `eventId` | UUID (string) | yes | Dedup key. |
| `parkingSpotId` | UUID (string) | yes | The expired spot. |
| `ownerUserId` | UUID (string) | yes | Spot owner. |
| `status` | string (enum) | yes | Resulting status (`EXPIRED`). |
| `previousStatus` | string (enum) | no | The status the spot had until then. Null or absent from an older parking-service: read it as a published spot. |
| `occurredAt` | timestamp (UTC) | yes | Expiry time. |
| `reason` | string | no | Null for an ordinary expiry. `OWNER_SUSPENDED`: the owner's account was suspended (`UserSuspended`) and the published spot was ended early; no penalty, and the owner is not to be notified about this ending. `WITHDRAWN_BY_OWNER`: the owner took the spot back, published or still waiting for its review; points already given stay, and nobody is to be notified. An open string. |

- **Version:** 1. **Compatibility:** append-only.

## ParkingSpotRejectedEvent

- **Producer:** `parking-service` (legacy contract; no longer emitted by community
  verification).
- **Expected consumers:** `moderation-service` accepts legacy records to open a
  case, `analytics-service` counts them and `notification-service` tells the owner.
  Gamification intentionally ignores this event.
- **Envelope:** `eventType=ParkingSpotRejected`.
- **Semantics:** retained for backward compatibility with already-published
  records. A single community report must not produce this event or trigger a
  penalty.

| Field | Type | Required | Meaning |
|-------|------|----------|---------|
| `eventId` | UUID (string) | yes | Dedup key. |
| `parkingSpotId` | UUID (string) | yes | The rejected spot. |
| `ownerUserId` | UUID (string) | yes | Spot owner (penalised). |
| `actorUserId` | UUID (string) | yes | The reporting user. |
| `result` | string (enum) | yes | Verification result (`ILLEGAL_OR_RISKY`). |
| `status` | string (enum) | yes | Resulting status (`REJECTED`). |
| `occurredAt` | timestamp (UTC) | yes | Rejection time. |

- **Version:** 1. **Compatibility:** append-only.

## ParkingSpotRejectionApplied: notification-service consumer

The payload and the producer's rules are in the section `ParkingSpotRejectionAppliedEvent`. This is
how `notification-service` consumes it.

- **Consumer:** `ParkingEventsKafkaConsumer`, group `parkio.notification`, topic `parkio.parking.spot`.
  Before the producer ships, the type is simply never seen; nothing else depends on it.
- **Dedupe:** the inbox claims `eventId`, so a redelivery creates nothing.
- **Erasure:** the owner fence runs before anything is written. An owner erased after the event
  was written, or the erasure sentinel as owner, gets nothing: no notification, no push attempt,
  no per-spot key.
- **Notice:** the owner's one notice of the rejection (D-B8; see "Decision notices:
  notification-service consumer"), with one push attempt per active device token, as for every
  notification. Metadata: `source` (`AI` or `MODERATOR`), `reasonCode`, `parkingSpotId`,
  `deeplink=/my-spots`, and `appliedAfterEnd=true` (C5) and `wasPublished=true` (PG-11) when the
  event says so; each key is there only with the value `true`. Without a charge
  it is a `SYSTEM` notice, `messageKey=spotRejected`; once the points or trust the rejection cost
  join it, a `WARNING`, `messageKey=spotRejectedPenalty`, that names them. A rejection that cost
  nothing names nothing (C17). The title and body are rendered in the owner's language and differ
  by `source`. After an automatic refusal the body says that the place can be shared again with a
  new photo (PG-3). After the rejection of a published spot (`wasPublished=true`, and every
  `spotRejectedPenalty`) it says that the reason and the appeal are in "My reports"
  (PG-11); a refusal in the review queue cannot be appealed, and its body leads to "My spots". A
  `reasonCode` the service does not know is stored as `OTHER`.
- **One notice per rejection:** the notice's id is derived from this event's `eventId`
  (`nameUUIDFromBytes("DecisionNotice|notification|" + eventId)`), which gamification-service
  names as the `relatedEventId` of the owner's penalty, whichever of this event and the
  moderator's decision it handles first. moderation-service's
  `ParkingSpotRejectedByModerator` tells nothing itself. This event and the legacy
  `ParkingSpotRejected` still claim the per-spot inbox key `nameUUIDFromBytes("SpotRejectionNotice|"
  + parkingSpotId)` (event type `SpotRejectionNotice`), so the legacy event adds nothing after it.
  When the owner already has a notice an earlier image wrote under the per-spot id
  (`nameUUIDFromBytes("SpotRejectionNotice|notification|" + parkingSpotId)`), this event rewrites
  that notice in place (same row and read state, the time of the earlier event, no second push)
  instead of adding a second one.
- **Order:** the applied rejection and the penalty's `PointsDeducted` and `TrustScoreUpdated`
  arrive on different topics in either order. Whichever comes first creates the notice; the
  others join it in place under a row lock.
- **Key lifetime:** the key lives as long as inbox rows
  (`parkio.lifecycle.retention.inbox-retention`, 30 days). The notice lives until notification
  retention removes it: 90 days after its `createdAt` by default, never less than 38 days (a
  shorter setting removes nothing; see the service README). The handlers therefore also look for
  the notice itself, by its id. An event replayed after the key is gone (a dead-letter replay, a
  consumer offset reset) finds its notice and adds nothing it already says, so the owner is not
  notified again; an applied rejection still rewrites, in place, a moderator's or legacy notice of
  the spot that it has not rewritten yet. An event replayed after the notice is gone would notify
  the owner again, which the one notice per decision of D-B8 does not allow. The topics give an
  event back for at most 37 days (30 days and a 7-day segment roll), so the 38-day floor keeps
  every notice for as long as an event of its decision can come back. The floor counts from the
  notice's `createdAt`, the time of its first event, the 37 days from each event's append: it
  holds while a decision's events are appended within about a day of the first, as
  gamification-service appends the points and trust a decision moves. A later event, or a
  dead-letter re-drive (14 days and a 7-day roll after the record was dead-lettered), can come
  back later; the default 90 days leave 52 days for that.
- **Contract breaks:** a missing `eventId`, `parkingSpotId` or `ownerUserId`, a `source` other
  than `AI` or `MODERATOR`, or an unreadable payload throws before the inbox claim. The
  listener's error handler retries the record twice and then publishes it to
  `parkio.dlt.notification` and moves on, so the partition is not blocked.

## Decision notices: notification-service consumer (D-B8)

One decision, one notice (owner decision D-B8, 2026-12-10). The events of a decision reach
`notification-service` on several topics and in any order; each one either creates the
decision's notice or joins it. The notice's id is derived from the decision's id
(`nameUUIDFromBytes("DecisionNotice|notification|" + decisionId)`). The first event creates the
notice, with one push attempt per active device token; every later one rewrites it in place under
a row lock (same row and read state, no second push), adding only what it does not say yet, so a
redelivery or a replay changes nothing (how long a notice stays: "Key lifetime" under
"ParkingSpotRejectionApplied: notification-service consumer"). The owner fence runs first:
an erased user gets nothing. A level change (`UserLevelChanged`, `LEVEL_UP`) is never folded into
a decision's notice: it stays a notification of its own on every path. Points and trust changes
that belong to no decision are notices of their own, as before.

| Decision | Decision id | Events that create or join the notice | Notice |
|---|---|---|---|
| Spot rejection | `ParkingSpotRejectionApplied.eventId` (an older parking image: the per-spot id) | the applied rejection; the owner's `PointsDeducted` (`PENALTY_ILLEGAL_RISK`) and `TrustScoreUpdated` (`TRUST_SPOT_REJECTED_OWNER`, a loss) naming it | `spotRejected` (`SYSTEM`); with a charge `spotRejectedPenalty` (`WARNING`) |
| Decision on an account | `ModerationCaseResolved.eventId` (USER case; `APPROVE` tells nothing) | the decision; the user's `PointsDeducted` (`PENALTY_FAKE`, `PENALTY_SPAM`) and `TrustScoreUpdated` (`TRUST_MODERATION_PENALTY`, a loss) naming it | `accountSuspended`, `accountRestored`, `moderationPenalty` with a charge, else `moderationCaseResolved`; `caseId` when `appealable = true` |
| Appeal | `nameUUIDFromBytes("parkio:moderation-decision-reversed:" + appealId)`, the `eventId` of `ModerationDecisionReversed` | `AppealResolved` (accepted or rejected; its `accountRestored` says whether the account was restored, C3 amendment); `ModerationDecisionReversed` (says the reversed decision was a suspension; without `accountRestored`, from an older moderation image, that means "account restored"); `PointsEarned` with `refund = true` and a `TrustScoreUpdated` with `refund = true` that raises the score, naming it | `appealAccepted` once something was given back or the account restored (which counts for the account's status); `appealAcceptedNotRestored` for an accepted suspension appeal that lifted nothing (D-A5: a newer suspension stands); else `appealResolved` (`SYSTEM`) |
| Undone claim | `ParkingSpotClaimUndone.eventId` | the undo (to the spot owner); the owner's `TrustScoreUpdated` (`TRUST_SPOT_CLAIMED_OWNER`, `refund = true`) naming it; the owner's `PointsDeducted` (`PARKING_CLAIMED`, `refund = true`) naming it joins in either order: arriving before the notice, it is held (`held_decision_facts`, V22) until the undo or the trust refund creates the notice | `spotClaimUndone` (`SYSTEM`); the claimer gets nothing (the claimer's points refund, held as well, is removed when the owner's notice is created) |

- **Silent events of a decision:** moderation-service's `ParkingSpotRejectedByModerator`, its
  `UserSuspended` and `UserRestored` that carry a case (the decision or the appeal tells them),
  auth-service's re-emission of an old suspension, and `PointsDeducted` / `TrustScoreUpdated`
  with `refund = true` that name no decision. The admin panel's suspension and restoration
  (`origin = ADMIN_PANEL`, or no case) and auth-service's correction of a decision it refused (no
  case) belong to no decision and are still told by those events.
- **Account status, once per change:** a `UserSuspended`, a `UserRestored` or a `RESTORE_USER`
  decision tells nothing when the user's notice about the account's status (`accountSuspended`,
  `accountRestored`, or an appeal that restored the account) next before or next after the
  event's `occurredAt` already says that status. So a re-emitted suspension (any id) or an event
  replayed after its inbox row expired adds no second notice, and a moderator's restore, which
  since #993 (D-A5) sends `UserRestored` without a case beside its decision, is one notice
  whichever comes first. The time decides and not the order of arrival: a suspension handled
  after the restoration that ended it is told below that restoration, and the next suspension is
  news again. A user's status changes wait for each other (a transaction-scoped lock per user),
  so of two events of the same change handled at once the second reads the first's notice and
  tells nothing. Each change also claims an inbox key (`AccountStatusNotice`) derived from the
  notice it follows, or from its own event when no status notice is before it. Notification
  retention never removes a user's newest account-status notice (review of #987). A `UserSuspended` still
  deactivates the user's device tokens. A moderator's `SUSPEND_USER` decision is always told:
  it names the case to appeal.
- **Late events (every notice, a decision's or not):** a notice's `createdAt`, which orders the
  list and is its cursor, is the `occurredAt` of its event, and the earliest one when several
  events make one notice, whichever is handled first. An event without a time (auth-service sends
  the epoch for one it does not know), or with one in the future, is told as of now. An event
  older than `parkio.notification.delivery.push.max-age` (60 minutes) when it is handled, because
  notification-service was away or an operator redrove a dead letter, still becomes a notice: it
  stands at its own time in the list, counts as unread and queues no push, whatever its type.
  `NotificationCreated` keeps the time the notice was written.
- **Held facts:** a fact held for a decision whose notice never comes (the undo was lost, or
  its owner was erased) is removed by notification retention (`held_at` older than the
  notification retention, counted in its gauge) or, with the user's other data, by account
  erasure.
- **Events of one decision at once:** every event of a decision waits for the others on a
  transaction-scoped lock per decision before it reads the notice or the held facts, so two
  of them handled at the same moment (the owner's points taken back and the undo, say) lose
  no fact, whichever commits first (review of #987).
- **Rollback:** an older notification image treats these events as before (a notice per event)
  and ignores `ModerationDecisionReversed` and `ParkingSpotClaimUndone`; a `refund = true` points
  or trust event is then told as an ordinary change. Deploy notification-service before
  gamification-service, as the release order above says.

## ParkingSpotReviewFailedEvent

- **Producer:** `parking-service`, when a spot moves to its terminal `REVIEW_FAILED` state: it
  was still pending (AI gate or human review) at `max-publishable-age`, an approval arrived
  after that age, or the bounded AI retries ran out. The spot is never published, and
  parking-service ignores any later moderator decision about it.
- **Consumers:** `media-service` (`ParkingSpotEventsKafkaConsumer`, group `parkio.media.spot`,
  inbox dedupe): frees the photo from this spot only (the photo stays attached to a later spot
  that took it); events without `mediaId` (reason `OWNER_ERASED`) are ignored. The automatic
  check's refusal (`ParkingSpotRejected`) frees nothing: that photo stays single-use.
  `moderation-service` (`ParkingEventsKafkaConsumer`, group `parkio.moderation`,
  inbox dedupe; #814). The spot's open case closes as `EXPIRED` with `reason` as its
  `expiryReason`, without a decision: no `ModerationDecision`, no `ModerationCaseResolved` and
  no spot event. The photo's case still on its media (`mediaId`, #821) moves to the spot and
  expires with it. moderation-service records the failure (`spot_review_failures`, first one
  kept), then refuses any later decision on the spot, from a case or the review queue, with
  `409 CASE_EXPIRED`, and opens no new case for it (late AI result, report). A case a moderator
  already decided keeps its decision. No owner penalty: the failure is the platform's.
  Events published before moderation-service consumed this type were acknowledged without
  effect, so parking-service re-emits them once (opt-in `ReviewFailureReemissionRunner`, spot
  moderation runbook): one event per spot now in `REVIEW_FAILED` whose owner was not erased,
  carrying the failure recorded in the spot's status history, with a fixed `eventId` per spot
  (a name-based UUID), so a repeat run appends nothing new and consumers dedupe it. A
  moderation job closes, as a safety net, any case of a spot with a recorded failure that is
  still open. `notification-service` (`ParkingEventsKafkaConsumer`, group `parkio.notification`,
  inbox dedupe) creates one in-app `SYSTEM` notification for `ownerUserId` (`messageKey`
  `spotReviewFailed`, deeplink `/my-spots`) saying the spot could not be reviewed in time and can be
  shared again. It skips reason `OWNER_ERASED` and the #814 re-emission (its fixed `eventId`), so
  neither an erased owner nor an old failure is notified.
- **Reason `OWNER_ERASED` (#841): the erased owners' spots.** Never emitted live: account erasure
  ends an erased owner's open spots without an event (#816). The same runner, in its own mode
  (`ERASED_OWNER_SPOTS`, opt-in, run once by an operator), emits one event per spot the erasure
  sentinel owns, so moderation-service closes the cases its own erasure handling could not find
  (spots created before it kept spot owners, V20). Such an event differs from the others:
  `ownerUserId` is the sentinel (`00000000-0000-4000-8000-000000000001`), never the erased user;
  the spot may be in any closed status (`REVIEW_FAILED`, `EXPIRED`, `FILLED`, `REJECTED`), so
  `previousStatus` and `occurredAt` come from the status-history row that ended it (its
  `OWNER_ERASED` row, or the row that closed it before its owner was erased), never from the
  clock or the erasure; `mediaId` is absent (the erasure cleared it); `attempts` is the spot's
  count; `eventId` is a name-based UUID per spot in a namespace of its own, distinct from the
  #814 re-emission's. moderation-service handles it as the owner's erasure would have
  (`SpotOwners`): the spot is recorded as ended with `OWNER_ERASED` (a failure already recorded
  is kept), its open cases and the open cases of the photos linked to it (`media_spot_links`)
  close as `EXPIRED` at their own last change, later decisions get `409 CASE_EXPIRED`; nothing it
  writes takes the clock. notification-service skips this reason, and analytics, gamification and
  ai-validation ignore the event type, so nobody is notified, penalised or rewarded, the sentinel
  included.
- **Envelope:** `eventType=ParkingSpotReviewFailed`.

| Field | Type | Required | Meaning |
|-------|------|----------|---------|
| `eventId` | UUID (string) | yes | Dedup key. |
| `parkingSpotId` | UUID (string) | yes | The failed spot (partition key). |
| `ownerUserId` | UUID (string) | yes | Spot owner (the erasure sentinel for reason `OWNER_ERASED`). moderation-service does not use it; notification-service notifies it (not for `OWNER_ERASED`). |
| `mediaId` | UUID (string) | no | The spot's photo (media-service). Absent for reason `OWNER_ERASED`. |
| `previousStatus` | string (enum) | yes | The spot's status before `REVIEW_FAILED` (e.g. `PENDING_REVIEW`); for reason `OWNER_ERASED`, before the status-history row that ended the spot. |
| `reason` | string | yes | `STALE_BEFORE_PUBLICATION` or `MODERATION_RETRIES_EXHAUSTED` (`MODERATION_REVIEW_TIMEOUT` only in older records); `OWNER_SUSPENDED` when the owner's account was suspended while the spot waited for review (emitted live; no penalty; notification-service should skip it like `OWNER_ERASED`); `OWNER_ERASED` only from the #841 re-emission. |
| `attempts` | integer | yes | AI publication-gate attempts made. |
| `occurredAt` | timestamp (UTC) | yes | When the spot failed; for reason `OWNER_ERASED`, when the spot's status history records its end. |

- **Version:** 1. **Compatibility:** append-only.

## ParkingSpotDeletedEvent

- **Producer:** `parking-service` (`EndedSpotRetention`), when its retention deleted a spot that ended more than
  `parkio.parking.retention.ended-spots` ago (default `P365D`), in the transaction of the deletion. None is sent
  while that retention is in dry run (the default). Account erasure does not send it: media-service deletes an
  erased owner's photos itself.
- **Consumers:** `media-service` (`ParkingSpotEventsKafkaConsumer`, group `parkio.media.spot`, inbox dedupe): marks
  the photo for its clean-up, unless another spot holds it. The clean-up asks parking-service whether a spot uses
  the photo, withdraws it, asks again after `parkio.media.unattached-cleanup.removal-grace` and deletes every
  stored version. An event without `mediaId` is ignored. The other consumers of the topic ignore the type.
- **Release order:** a media-service image without this consumer acknowledges the event and keeps the photo for
  good, so parking's dry run goes off only once media-service handles it, and media-service is rolled back only
  with that dry run on, no unpublished event and no consumer lag.
- **Envelope:** `eventType=ParkingSpotDeleted`.

| Field | Type | Required | Meaning |
|-------|------|----------|---------|
| `eventId` | UUID (string) | yes | Dedup key; random, so a spot deleted again after a database restore is a new event. |
| `parkingSpotId` | UUID (string) | yes | The deleted spot (partition key). |
| `mediaId` | UUID (string) | no | The spot's photo. Null when the spot had none (an erased owner's). |
| `occurredAt` | timestamp (UTC) | yes | When the spot was deleted. |

It names no user. **Version:** 1. **Compatibility:** append-only.

## ParkingSpotRejectionAppliedEvent

- **Producer:** `parking-service`, in the transaction that applies a rejection which ends a
  share: the AI gate rejects the photo of a spot still waiting for it (`source=AI`), or a
  moderator rejects the spot (`source=MODERATOR`), in the review queue or by a decision on a
  case. The case decision is the one that can take down a published spot; in parking-service it
  is the same state change as the queue rejection. Emitted once per rejection that changed the
  spot, so at most once per spot (`REJECTED` is terminal). A decision that parking-service
  ignores emits nothing: a stale one, one for a spot that is already closed or whose review
  already failed, a queue decision for a spot that is not in review, a moderator's decision on
  the moderator's own spot, a rejection by a moderator whose account was erased. Not emitted
  when the spot's owner was erased (the owner is the erasure sentinel), and not for the legacy
  policy reset (`SYSTEM_MIGRATION`), which stays quiet.
- **After the spot ended (`appliedAfterEnd = true`):** a moderator's rejection on a case
  (never a review-queue decision) that reaches a spot which was published and has since ended as
  `EXPIRED` or `FILLED` is confirmed with this event (`source=MODERATOR`,
  `reasonCode=MANUAL_MODERATOR_REJECTION`, the real owner). The spot keeps its status and gets a
  `MODERATOR_REJECTED_AFTER_END` status-history row, which also keeps the confirmation to once
  per spot: a second decision or a replay emits nothing. Never for a spot that was never
  published. Setting `parkio.parking.moderation.confirm-rejection-after-end` (default `true`).
- **Purpose:** made for the owner to read. It says what kind of decider rejected, never who, and
  gives the reason as a code. It carries no moderator id, no moderator note and no free text,
  and none may be added: a consumer may show every field to the owner.
- **Consumers:** `notification-service` (`ParkingEventsKafkaConsumer`, group `parkio.notification`),
  to tell the owner; see "ParkingSpotRejectionApplied: notification-service consumer". `gamification-service` (`ParkingEventsKafkaConsumer`,
  group `parkio.gamification`) and `analytics-service` (`ParkingEventsKafkaConsumer`, group
  `parkio.analytics`) join it with `ParkingSpotRejectedByModerator` for the owner penalty and the
  rejection count; see "Rejection penalty and rejection count" below. Nobody is penalised from the
  event alone: who is penalised still comes from the moderator decision. `moderation-service`
  (`ParkingEventsKafkaConsumer`, group `parkio.moderation`, inbox dedupe) acts on `source=AI` only: it
  records the end of the spot's moderation (`spot_review_failures`, reason `AI_REJECTED`) and closes the
  spot's open case and the open cases of the photos linked to it as `EXPIRED`, without a decision and
  without an event. From then on a decision on the spot is refused with `409 CASE_EXPIRED` and no case
  opens for it, so the order of this event and the AI result (another topic) does not matter. It
  ignores `source=MODERATOR`: that decision was made there.
  ai-validation-service ignores the type. It is a type of its own rather than the legacy
  `ParkingSpotRejected`, from which moderation-service opens a case.
- **Transport:** topic `parkio.parking.spot`, key `parkingSpotId`;
  `eventType=ParkingSpotRejectionApplied`, `aggregateType=ParkingSpot`,
  `aggregateId=parkingSpotId`.
- **Erasure:** `ownerUserId` is the owner when the rejection was applied. An erasure that commits
  later does not recall the event, so a consumer applies its own erasure fence before it writes
  anything for the user, as for every event that names one.

| Field | Type | Required | Meaning |
|-------|------|----------|---------|
| `eventId` | UUID (string) | yes | Dedup key. |
| `parkingSpotId` | UUID (string) | yes | The rejected spot (partition key). |
| `ownerUserId` | UUID (string) | yes | The spot's owner, the user to tell. Never the erasure sentinel. |
| `source` | string (enum) | yes | `AI` or `MODERATOR`. |
| `reasonCode` | string (enum) | yes | The rejection code the owner also sees on the spot (`rejection.code`), which both clients translate: `CLEARLY_UNRELATED_CONTENT`, `INDOOR_SCENE`, `SELFIE_OR_PERSONAL_PHOTO`, `FOOD_OR_RANDOM_OBJECT`, `SCREENSHOT_OR_DOCUMENT`, `NO_ROAD_OR_PARKING_CONTEXT`, `UNUSABLE_IMAGE`, `IMAGE_TOO_DARK`, `IMAGE_TOO_BLURRY`, `IMAGE_CORRUPTED`, `LEGALITY_CONCERN`, `DUPLICATE_SUBMISSION`, `MANUAL_MODERATOR_REJECTION` (every moderator rejection), `OTHER`. A consumer treats a code it does not know as `OTHER`. |
| `occurredAt` | timestamp (UTC) | yes | When parking-service applied the rejection. |
| `appliedAfterEnd` | boolean | no | `true` when the rejection reached the spot after it had ended (see above); `false` otherwise. Absent in events written before the field existed (read as `false`). |
| `wasPublished` | boolean | no | Set on every emission, from every source: `true` when other users could see the spot at any time before the rejection (it was published: `activated_at` is set, also for spots older than the field), `false` when it was rejected while still waiting for validation or review. gamification-service charges the owner only when `source=MODERATOR` and `wasPublished` is not `false`; notification-service then says "rejected" without a penalty. Absent in events written before the field existed (read as `true`, the old behaviour). |

Payload example:

```json
{
  "eventId": "11111111-1111-4111-8111-111111111111",
  "parkingSpotId": "22222222-2222-4222-8222-222222222222",
  "ownerUserId": "33333333-3333-4333-8333-333333333333",
  "source": "MODERATOR",
  "reasonCode": "MANUAL_MODERATOR_REJECTION",
  "occurredAt": "2026-12-09T10:00:00Z"
}
```

- **Version:** 1. **Compatibility:** append-only; new `reasonCode` values may appear.

---

# Gamification

All gamification events share: `aggregateType=GamificationUser`,
`aggregateId=userId`. Points are integers; `userId` is the authUserId.

**Ordering (U12).** `PointsEarned`, `PointsDeducted` and `UserLevelChanged` carry
`aggregateVersion`, the `user_level_progress` row version after the change. Events from one change
share it, and every later change has a higher one. `TrustScoreUpdated` carries the `trust_scores`
row version the same way. Snapshots can arrive out of order (redelivery, DLT redrive, consumer
concurrency), so a projection keeps, for each value, the snapshot with the highest version it has
seen; `user-service` does this per value (points, level, trust score). Events published before
U12 have no `aggregateVersion`; `user-service` applies such an event only while it has not
applied a versioned value. Points and level share one version sequence, so a version-less level
also stops applying once a versioned points snapshot is in.

A version-less event can still reach `user-service` after U12 is deployed:
- from a redrive of `parkio.dlt.user`. This includes pre-U12 records still unconsumed in
  `parkio.gamification.score` at deploy time that fail afterwards.
- from a retry of a dead-lettered pre-U12 row in gamification's outbox, which stores the serialized
  event.

Two residuals follow:

- **Before the first versioned snapshot.** A version-less event still applies until `user-service`
  has applied a versioned value for it, so an older event can overwrite a newer pre-U12 value:
  - points (`PointsEarned`, `PointsDeducted`, and the total in `UserLevelChanged`) until the user's
    first versioned points snapshot;
  - level until the user's first versioned points or level snapshot;
  - the trust score until the user's first versioned `TrustScoreUpdated`.

  The value heals at the user's next versioned event for it; for level, that is the next level
  change.
- **Level after a versioned points snapshot.** A version-less `UserLevelChanged` that arrives after a
  versioned points snapshot is dropped, even when it is the user's latest level change: without a
  version, an old level change and the latest one look the same. The projection then keeps the older
  level until the user's next level change.

The mitigation for the first residual is to drain before deploying U12:
- Inspect and drain the whole user-service DLT, `parkio.dlt.user`: every gamification event in it
  (`PointsEarned`, `PointsDeducted`, `UserLevelChanged`, `TrustScoreUpdated`), not only
  `TrustScoreUpdated`. The topic is shared with user-service's other consumers.
- Resolve gamification's dead-lettered outbox rows the same way.

Version-less events that reach the DLT after the deploy remain subject to both residuals.

**Backup and restore ordering (U12, owner decision 2026-10-06).** This is an operational limitation,
not an implemented restore guard.

- **Invariant.** For every user, gamification's restored row versions must be at least the versions
  user-service's restored `user_trust_profiles` holds:
  - `user_level_progress.version` ≥ `points_version` and ≥ `level_version`;
  - `trust_scores.version` ≥ `trust_version`.

  A NULL on the user-service side always satisfies it. When a gamification version is lower, later
  events whose versions are not above the stored ones are dropped silently, and the projection stays
  stale for that user.
- **Today's backup order.** `scripts/backup-databases.sh` dumps the databases one at a time, in the
  order of its `SERVICES` list: `user` before `gamification`. Gamification's row versions only grow
  (account erasure is the one exception: it deletes both rows), and user-service holds only versions
  that gamification had already committed. A user dump taken before the gamification dump therefore
  keeps the invariant between the two dumps. The order comes from the list alone: nothing enforces
  it, and no test checks it. Each `pg_dump` is its own snapshot; there is no snapshot across
  databases.
- **Not proven.** No backup or restore test checks the invariant. A restore from one backup set is
  not claimed to give a consistent projection:
  - changes committed between the two dumps are in the gamification dump but not in the user dump;
  - the gamification outbox state, the Kafka topics and the DLT decide which events reach
    user-service after a restore, and the topics and the DLT are not in the backup.

  Such a projection can stay behind gamification: points and trust until the user's next event for
  that value, and level until the user's next level change.

  Events produced after the backup was taken can still be in the Kafka topics or the DLT, and their
  versions are above the restored gamification rows. If a DLT redrive, a consumer offset reset or a
  consumer whose committed offset is older than those events delivers them to the restored
  user-service, user-service ends up ahead of gamification. That breaks the invariant, as described
  under "Unsupported".
- **Unsupported.** These break the invariant:
  - restoring or rolling back gamification on its own, or to an older state than user-service;
  - letting events produced after the backup reach a restored user-service.

  Both are unsupported until a reviewed procedure exists to reconcile or reset user-service's
  projection versions.
- **Coordinated restore (U12-R decision, 2026-10-12).** The chosen approach is the "Coordinated
  restore prerequisite" of `docs/operations/disaster-recovery-runbook.md`: restore user and
  gamification together from the same backup set, and keep every event produced between that backup
  and the restore away from the restored user-service. That covers a DLT redrive, a consumer offset
  reset, and normal consumption by a consumer whose committed offset is older than those events.
  No reconcile or reset procedure exists; one would be needed first for any restore that cannot
  meet this prerequisite.
- **Not U12 guards.** The existing restore refusals are about erasure coverage:
  - a production restore is blocked (`parkio_restore_refuse_unverified_production`);
  - a standalone single-database restore is refused in production because it does not replay
    erasures (`parkio_restore_refuse_standalone_database`).

  An isolated fixture can still restore one database.

## PointsEarnedEvent

- **Producer:** `gamification-service`
- **Consumers:** all on `parkio.gamification.score` through their `GamificationScoreKafkaConsumer`:
  `notification-service` (inform user; the upload reward of a published share joins that share's
  publication notice, see `ParkingSpotActivatedEvent`), `user-service` (points projection, see
  Ordering), `analytics-service` (`POINTS_EARNED`; with `refund = true` a penalty refund instead,
  see "Refunds and undone claims in analytics").
- **Envelope:** `eventType=PointsEarned`.

| Field | Type | Required | Meaning |
|-------|------|----------|---------|
| `eventId` | UUID (string) | yes | Dedup key. |
| `userId` | UUID (string) | yes | The user who earned points. |
| `points` | integer | yes | Positive magnitude earned. |
| `sourceType` | string (enum) | yes | Why: `PARKING_UPLOAD`, `PARKING_VERIFIED`, `PARKING_CLAIMED`, `PARKING_FILLED_BY_USER`. A refund of a penalty carries the penalty's type (`PENALTY_ILLEGAL_RISK`, `PENALTY_FAKE`, `PENALTY_SPAM`); see "Refunds and the trust ledger". |
| `totalPoints` | integer | yes | The user's new lifetime total after this change. |
| `relatedEventId` | UUID (string) | no | The upstream event (e.g. the parking event) that caused this award; for a refund the `ModerationDecisionReversed` event; may be `null`. For the upload reward paid on publication (`PARKING_UPLOAD`) it is the `eventId` of the `ParkingSpotActivated`, which notification-service relies on. |
| `occurredAt` | timestamp (UTC) | yes | When the award was applied. |
| `aggregateVersion` | integer | yes (since U12) | `user_level_progress` row version after this change; see Ordering. |
| `refund` | boolean | no (since the refunds release) | `true` when the change gives back an earlier one (accepted appeal or undone claim); `relatedEventId` is then the reversal or undo event. analytics-service leaves such events out of earned and deducted counts; notification-service sends no separate notice for them. Absent or `false` otherwise. |

- **Version:** 1. **Compatibility:** append-only; new `sourceType` values may appear.

## PointsDeductedEvent

- **Producer:** `gamification-service`
- **Consumers:** on `parkio.gamification.score` through their `GamificationScoreKafkaConsumer`:
  `notification-service` (warn the user), `user-service` (points projection, see Ordering).
  analytics-service counts it only with `refund = true`, as a reward reversal (see "Refunds and
  undone claims in analytics"); other deductions are not projected.
- **Envelope:** `eventType=PointsDeducted`.

| Field | Type | Required | Meaning |
|-------|------|----------|---------|
| `eventId` | UUID (string) | yes | Dedup key. |
| `userId` | UUID (string) | yes | The penalised user. |
| `points` | integer | yes | Positive magnitude deducted. |
| `sourceType` | string (enum) | yes | Why: `PENALTY_ILLEGAL_RISK`, `PENALTY_FAKE`, `PENALTY_SPAM`. A reversed reward carries the reward's type (`PARKING_CLAIMED` for an undone claim); see "Refunds and the trust ledger". |
| `totalPoints` | integer | yes | New lifetime total after deduction (never below 0). |
| `relatedEventId` | UUID (string) | no | The upstream event that triggered the penalty; for a reversed reward the `ParkingSpotClaimUndone` event; may be `null`. For the penalty of a rejected spot (`PENALTY_ILLEGAL_RISK`) it is the `eventId` of the `ParkingSpotRejectionApplied`, which notification-service relies on. |
| `occurredAt` | timestamp (UTC) | yes | When the deduction was applied. |
| `aggregateVersion` | integer | yes (since U12) | `user_level_progress` row version after this change; see Ordering. |
| `refund` | boolean | no (since the refunds release) | `true` when the change gives back an earlier one (accepted appeal or undone claim); `relatedEventId` is then the reversal or undo event. analytics-service leaves such events out of earned and deducted counts; notification-service sends no separate notice for them. Absent or `false` otherwise. |

- **Version:** 1. **Compatibility:** append-only; new `sourceType` values may appear.

## UserLevelChangedEvent

- **Producer:** `gamification-service`
- **Consumers:** all on `parkio.gamification.score` through their `GamificationScoreKafkaConsumer`:
  `notification-service` (group `parkio.notification`; announces a level up only when
  `newLevel > previousLevel`; a drop or unchanged level is consumed silently), `user-service`
  (group `parkio.user`; projects `currentLevel`, see Ordering), `analytics-service` (group
  `parkio.analytics`; counts `LEVEL_UP` only when `newLevel > previousLevel`).
- **Semantics:** one event type for both directions. gamification-service emits it whenever a
  points change moves the level, up or down (a penalty can lower it); there is no separate
  decrease event.
- **Envelope:** `eventType=UserLevelChanged`.

| Field | Type | Required | Meaning |
|-------|------|----------|---------|
| `eventId` | UUID (string) | yes | Dedup key. |
| `userId` | UUID (string) | yes | The user whose level changed. |
| `previousLevel` | integer | yes | Level before the change. |
| `newLevel` | integer | yes | Level after the change (may be lower on penalty). |
| `totalPoints` | integer | yes | Lifetime total at the time of the change. |
| `occurredAt` | timestamp (UTC) | yes | When the level changed. |
| `aggregateVersion` | integer | yes (since U12) | Same version as the points event of the same change; see Ordering. |

- **Version:** 1. **Compatibility:** append-only.

## TrustScoreUpdatedEvent

- **Producer:** `gamification-service`, once per change of a user's trust score (0 to 100, starts at 100). A
  rule that leaves the score as it is, such as a gain at 100, publishes nothing.
- **Consumers:** on `parkio.gamification.score` through their `GamificationScoreKafkaConsumer`:
  `user-service` (group `parkio.user`; projects the score and its band, see Ordering, and writes one row per
  event into `user_trust_score_history`), `notification-service` (group `parkio.notification`; part of the
  notice of the decision that changed the score, else a notice of its own, see "Decision notices"; none for a
  refund that belongs to no notice). `analytics-service` skips the type.
- **Envelope:** `eventType=TrustScoreUpdated`.

| Field | Type | Required | Meaning |
|-------|------|----------|---------|
| `eventId` | UUID (string) | yes | Dedup key. |
| `userId` | UUID (string) | yes | The user whose score changed (partition key). |
| `previousScore` | integer | yes | Score before the change. |
| `newScore` | integer | yes | Score after the change. |
| `reason` | string | yes | The trust rule: `TRUST_SPOT_VERIFIED_OWNER`, `TRUST_SPOT_CLAIMED_OWNER`, `TRUST_SPOT_REJECTED_OWNER` or `TRUST_MODERATION_PENALTY`. A refund carries the rule of the change it gives back. |
| `relatedEventId` | UUID (string) | yes | The event that caused the change; for a refund the reversal or the undone claim. |
| `occurredAt` | timestamp (UTC) | yes | When the score changed. |
| `aggregateVersion` | integer | yes (since U12) | The `trust_scores` row version after this change; see Ordering. |
| `refund` | boolean | no | `true` when the change takes an earlier one back (an accepted appeal or an undone claim). Absent counts as `false`. |

- **Version:** 1. **Compatibility:** append-only.

## ContributionScoreUpdatedEvent

- **Status:** not published since the refunds release (no consumer read it; its score always
  equalled `totalPoints`, which `PointsEarned`/`PointsDeducted` carry). Every consumer already
  ignores the type. It returns, with this shape, when the decay job of ai-context/02 exists.
- **Producer:** `gamification-service`
- **Expected consumers:** `user-service` (project contribution/trust signals),
  `analytics-service`. Planned.
- **Envelope:** `eventType=ContributionScoreUpdated`.

| Field | Type | Required | Meaning |
|-------|------|----------|---------|
| `eventId` | UUID (string) | yes | Dedup key. |
| `userId` | UUID (string) | yes | The user. |
| `contributionScore` | integer | yes | Current contribution score. **Note:** currently equals lifetime points; rolling-window decay (ai-context/02) is a planned change to the computation, not the schema. |
| `occurredAt` | timestamp (UTC) | yes | When recomputed. |

- **Version:** 1. **Compatibility:** append-only. The *value* semantics of
  `contributionScore` will tighten when decay lands, but the field/type are stable.

## Refunds and the trust ledger (gamification-service consumers)

gamification-service gives back what one earlier ledger entry changed as a **new** entry, never an
edit: same `sourceType`, opposite direction, the amount the entry actually applied, and (in its own
database) `reverses_transaction_id` naming it, unique, so at most one refund per entry. The total,
the level and the points events follow the normal path, so a refund publishes `PointsEarned` or
`PointsDeducted` (and `UserLevelChanged` when the level moves) with the causing event's id as
`relatedEventId`. No new `sourceType` value exists for refunds: older images and installed apps see
a refund as an ordinary entry of that type. The points history (`GET /me/points`) marks it with the
additive boolean `refund`.

Every trust change is recorded in `trust_adjustments` with the delta applied after clamping to
0..100 and a unique idempotency key, so a redelivered trust change is a no-op even after its inbox
row was deleted. `TrustScoreUpdated` of a refund carries the rule key of the change it gives back
as `reason` and the causing event's id as `relatedEventId`. Every `PointsEarned`, `PointsDeducted` and
`TrustScoreUpdated` emitted because of a refund or an undone claim carries the additive boolean
`refund = true` (C16); other events carry `false`. Deploy notification-service and analytics-service
(which skip such events) before gamification-service, and gamification-service before
moderation-service and parking-service.

- **`ModerationDecisionReversed`** (topic `parkio.moderation.action`, key `caseId`, producer
  moderation-service, fields `eventId, appealId, caseId, userId, targetType, targetId,
  resolutionAction, occurredAt` and, additive (C16), `caseReason, caseResolvedAt`): once per case,
  for the appellant `userId`, what the decision cost as recorded; with no record, the rule's amount
  for a penalty known to be older than the trust ledger; otherwise nothing now and nothing later:
  - `PARKING_SPOT` with `REJECT` or `MARK_RISKY`: the owner's `PARKING_REJECTED_OWNER` penalty row
    of spot `targetId` and its trust loss (the recorded delta; the rule's +10 when the points row
    exists but no trust row, a penalty older than the ledger). A spot rejected without a charge
    (C17) gives nothing and leaves no mark.
  - `USER` with `DEDUCT_POINTS`: the deduction recorded with `related_case_id = caseId`; with none
    and `caseResolvedAt` before the ledger start, the rule's amount for `caseReason` (a `refund:`
    row with the penalty's source type); without the two fields, nothing (logged).
  - `USER` with `REDUCE_TRUST`: the trust loss recorded for the case; with none and
    `caseResolvedAt` before the ledger start, the rule's +15.
  - `SUSPEND_USER`: nothing here; auth-service restores the account from `UserRestored`, which the
    accepted appeal sends when the suspension is the one in force (D-A5).
  Trust never goes above 100. An erased appellant is fenced. The ledger start is the moment the
  ledger migration ran, recorded by gamification-service's own migration (`trust_ledger_start`).
- **`ParkingSpotClaimUndone`** (topic `parkio.parking.spot`, producer parking-service, fields
  `eventId, spotId, ownerUserId, claimerUserId, claimedAt, occurredAt`): reverses, once per undo
  event, the rewards of the named claimer's claim only: the claimer's latest unreversed
  `PARKING_CLAIMED_CLAIMER` row names the claim event, and that event's owner `PARKING_CLAIMED_OWNER`
  row and owner `TRUST_SPOT_CLAIMED_OWNER` gain are reversed with it. Without `claimerUserId`
  nothing is reversed (logged). Refund rows carry the undo event's id, so a redelivery after the
  inbox row was deleted changes nothing, and another driver's claim is never touched. A claim
  recorded before the trust ledger keeps its +1.
  `claimedAt` is the undone claim's own time: the `occurredAt` of the `ParkingSpotClaimed` it
  undoes (parking-service reads both from one clock reading). An undo handled before its claim
  matches that claim by spot, claimer and `claimedAt` within one second. Without `claimedAt` the
  match stays narrow: the mark cancels at most one claim, the first one by that claimer on that
  spot that arrives afterwards, and is then used up.
- **Order (C16).** A change and its reversal may be consumed in either order: the decision
  (`ModerationCaseResolved` on `parkio.moderation.case`, `ParkingSpotRejectedByModerator` on
  `parkio.moderation.action`, `ParkingSpotRejectionApplied` on `parkio.parking.spot`) and
  `ModerationDecisionReversed` do not share a topic, and a claim and its undo (same topic, both
  keyed by spot id) can still be split by a dead-letter redrive. A reversal that finds no record of
  a penalty not known to be older than the ledger keeps a mark per case (`appeal_reversals`), and
  the penalty handled after it charges nothing. An undo handled before its claim keeps a mark
  (`claim_undo_marks`), and the first claim of that spot by that claimer afterwards (`claimedAt`
  within one second of the claim's `occurredAt`) grants nothing. The marks outlive the inbox, so
  redelivery changes nothing; account erasure deletes them.
- **Release order.** Deploy notification-service and analytics-service (which leave `refund = true`
  events out) before gamification-service, and gamification-service before moderation-service and
  parking-service. An older
  gamification image ignores both types (nothing is given back, nothing breaks), keeps running
  against the V20 and V21 schema (additive columns and tables) and lists refund rows as ordinary
  entries.

---

# AI Validation

## AiValidationCompletedEvent

- **Producer:** `ai-validation-service`
- **Consumers:** `parking-service` (`AiValidationEventsKafkaConsumer`: decides about a spot that still
  waits, see "Semantics") and `moderation-service` (`AiValidationEventsKafkaConsumer`: opens a case, see
  "Consumer behavior" below).
- **Envelope:** `aggregateType=AiValidationResult`, `aggregateId=mediaId`,
  `eventType=AiValidationCompleted`.
- **Semantics:** ai-validation-service changes nothing itself; parking-service applies its policy to the
  result (owner decision D-B4). For a spot that still waits (`PENDING_VALIDATION`, `PENDING_REVIEW`)
  `PASSED` publishes it, `WARNING` sends it to a person, and `FAILED` (or `NOT_A_PARKING_SPOT` among the
  risk types) **rejects it for good**, without a person: `ParkingSpotRejectionApplied` with `source=AI`.
  ai-validation-service answers `FAILED` only for a photo that clearly shows no parking scene or cannot be
  used, at confidence 0.95 or more (`ai-vision-validation.md`). Such a refusal costs the owner no points
  and no trust. A result never changes a published or ended spot, and never touches an account.

### Payload schema

| Field | Type | Required | Meaning |
|-------|------|----------|---------|
| `eventId` | UUID (string) | yes | Dedup key. |
| `mediaId` | UUID (string) | yes | The analysed media object (external media-service id); also the partition key. |
| `parkingSpotId` | UUID (string) | no | The spot the media belongs to, if known (null for a standalone media upload). |
| `status` | string (enum) | yes | Outcome: `PASSED`, `WARNING`, `FAILED`. |
| `emptySpaceConfidence` | integer | yes | 0-100 confidence an empty space is present. |
| `legalRiskScore` | integer | yes | 0-100 estimated legal/placement risk (higher = riskier). |
| `imageQualityScore` | integer | yes | 0-100 image quality (higher = better). |
| `aiConfidence` | integer | yes | 0-100 overall confidence in the analysis. |
| `detectedRiskTypes` | string[] (enum) | yes | Distinct detected risk types (`AiRiskType` names); may be empty. |
| `occurredAt` | timestamp (UTC) | yes | When the validation completed. |
| `rejectionReasonCode` | string | no | Why the photo was refused, as a code (parking-service keeps it with the rejection and maps an unknown one to a general reason); `null` otherwise. |
| `policyVersion` | string | no | The version of the decision policy that produced the result; `null` in results older than the field. |

```json
{
  "eventId": "7c2a...",
  "mediaId": "3f9b...",
  "parkingSpotId": "a1d4...",
  "status": "PASSED",
  "emptySpaceConfidence": 82,
  "legalRiskScore": 12,
  "imageQualityScore": 90,
  "aiConfidence": 88,
  "detectedRiskTypes": [],
  "occurredAt": "2026-06-08T12:00:00Z"
}
```

- **Version:** 1. **Compatibility:** append-only. New `AiValidationStatus`/`AiRiskType`
  values may appear — consumers must tolerate unknown enum values (treat as "other").
  `status` and `detectedRiskTypes` are therefore consumed as strings.

### Consumer behavior — `moderation-service`

moderation-service's local DTO mirrors this schema exactly (`status` as `String`,
`detectedRiskTypes` as `List<String>`). moderation-service never decides from a result: the automatic
refusal is parking-service's. It opens a case only when the signal is *meaningful*:

| AI signal | Moderation outcome |
|-----------|--------------------|
| `status=PASSED` | **No case.** |
| `status=WARNING` with **no** legal/placement risk (e.g. only `LOW_IMAGE_QUALITY`) | **No case.** |
| `status=WARNING` with a legal-risk `detectedRiskTypes` value **or** high `legalRiskScore` (≥ 50) | Opens an `ILLEGAL_OR_RISKY` case — `LOW`, or `MEDIUM` for an explicit legal-risk flag / `legalRiskScore` ≥ 75. |
| `status=FAILED`, **or** `detectedRiskTypes` contains `NOT_A_PARKING_SPOT`, for a spot | Opens a `HIGH`-severity `NOT_A_PARKING_SPOT` case on the spot. When parking-service applies the refusal (a spot still waiting for its check), the case closes as `EXPIRED` (`ParkingSpotRejectionApplied`, `source=AI`); it stays for staff when the spot was published already, because then nothing else ends it. |
| The same for a photo no spot uses | **No case:** there is nothing to decide, and a spot that takes the photo later gets a result of its own. |

**`parkingSpotId` nullable behavior (#821):** ai-validation publishes this event twice for a
spot photo: once for the upload (`parkingSpotId` null) and once for the spot. Both are keyed by
`mediaId`, so they reach moderation in the order they were published, usually the upload's
first. moderation-service gives the photo **one case, on the spot**:

- A result with `parkingSpotId` links `mediaId` to that spot (`media_spot_links`) and targets
  `PARKING_SPOT`. A media object keeps its link, except after a re-share (parking-service lets
  a photo be shared again once its spot failed review): the link moves to a spot whose review
  has not failed, from one whose review failed, that was created earlier (`spot_owners`), or
  whose creation moderation never saw while it saw the new spot's. A result for the media
  alone that arrives before the new spot's own result still goes to the failed spot and opens
  nothing; the new spot's own result (ai-validation reuses its verdict for the photo) then opens
  the case and moves the link. Known gap: when the old spot has no `spot_owners` row, its
  failure is not recorded yet and the new spot's `ParkingSpotCreated` has not arrived either,
  the link stays on the old spot until a later result names the new spot (`ParkingSpotCreated`
  carries no media id, so the creation cannot repair it); only media-only results are affected. If the upload's result already
  opened a case on the media, that case moves to the spot (same case id, reports, assignment
  and status); no new event is published for the move. If the spot already has an open case of
  its own (from a report or a community verification), both stay open and a warning is logged.
- A result with `parkingSpotId` null targets the linked spot when the media has one (for
  example a revalidation that arrives after the spot's result), otherwise `targetType=MEDIA`
  (target = `mediaId`): a standalone media validation, which opens a case only for a legal risk.

A case is opened only if no active case already exists for that target (idempotent), and
consumption is deduplicated by `eventId` via the inbox.

> `detectedRiskTypes` is the primary driver of moderation decisioning here; the legal-risk
> values mirror `AiRiskType.isLegalRisk()` (`NO_PARKING_SIGN`, `GARAGE_ENTRANCE`,
> `BUS_STOP`, `PEDESTRIAN_CROSSING`, `FIRE_HYDRANT`, `SIDEWALK`, `TRAFFIC_FLOW_BLOCKING`,
> `PRIVATE_PROPERTY`).

---

# Moderation

Moderation publishes case-lifecycle events to `parkio.moderation.case` and outward
moderator actions to `parkio.moderation.action` (relay: `ModerationOutboxRelay`).

## ParkingSpotRejectedByModeratorEvent

- **Producer:** `moderation-service` (topic `parkio.moderation.action`,
  `aggregateType=ParkingSpot`, `aggregateId=parkingSpotId`).
- **Consumers:** `parking-service` (authoritative `REJECTED` transition),
  `gamification-service` (owner point penalty, joined with `ParkingSpotRejectionApplied`; see
  below), `analytics-service` (`PARKING_REJECTED`, see below) and `notification-service`
  (warn the owner). Parking records inbox deduplication and does not emit a new
  parking rejection event; see the loop guard in
  [`kafka-transport.md`](kafka-transport.md). Owner-targeted.

### Payload schema

| Field | Type | Required | Meaning |
|-------|------|----------|---------|
| `eventId` | UUID (string) | yes | Dedup key. |
| `parkingSpotId` | UUID (string) | yes | The rejected spot (partition key). |
| `ownerUserId` | UUID (string) | no | Spot owner (authUserId), whom the rejection penalises. For a decision on a case (`fromReviewQueue` false) moderation-service names the owner the case records or else the one `spot_owners` knows, whatever opened the case (report, community signal, AI), and stores it on the case (owner decision D-B2, 2026-12-10). **Null** for a review-queue decision, when moderation knows no owner, and when the owner was erased (or the case names the erasure sentinel, D-P7). Consumers apply owner-targeted side effects only when present. |
| `moderatorUserId` | UUID (string) | yes | The moderator who resolved the case. parking-service ignores (and acknowledges) a decision whose moderator submitted the spot: moderation-service refuses one before it is recorded, so this is a backstop (#808). |
| `moderationCaseId` | UUID (string) | yes | The resolved moderation case. |
| `reason` | string (enum) | yes | The case's `ModerationReason` name (e.g. `ILLEGAL_OR_RISKY`). A decision from the spot review queue on a spot with no other open case has `AI_UNCERTAIN` (#808). |
| `occurredAt` | timestamp (UTC) | yes | When the moderator rejected the spot. |
| `fromReviewQueue` | boolean | no | `true` for a decision made in the spot review queue (#808). parking-service applies such a decision only to a spot in `PENDING_REVIEW`, and ignores it (acknowledged, no dead-letter) for a spot in any other state or one it does not know. `false` for a decision on a case. Events written before #808 do not carry it: absent counts as `false`. |

- **Version:** 1. **Compatibility:** append-only. `ownerUserId` is optional by design;
  consumers must tolerate its absence (skip owner-targeted side effects). `fromReviewQueue`
  is an additive, optional field (#808); every consumer ignores fields it does not know.
- **What it does not say:** whether parking-service applied the rejection. moderation-service
  refuses a decision on a spot whose review failed and a second queue decision, but it cannot
  see the spot's live state (claimed, expired, already rejected, out of review) or parking's
  stale-event check, and parking-service ignores the decision in those cases. Owner-facing
  effects that must follow the spot's real outcome belong on parking-service's
  `ParkingSpotRejectionApplied`. `ownerUserId` keeps being sent until notification-service and
  gamification-service no longer read it from this event; dropping it earlier would silence the
  notice and the penalty for rejections that do apply.

### Rejection penalty and rejection count (gamification-service, analytics-service)

`ParkingSpotRejectedByModerator` is published when the moderator decides, before
parking-service applies the decision; parking-service ignores some decisions (spot already
closed, review failed, stale decision) and publishes `ParkingSpotRejectionApplied`
(topic `parkio.parking.spot`, sources `AI` and `MODERATOR`, #917) only for a rejection that
ended the spot. The two consumers below join both events per `parkingSpotId`.

- **Producer milestone (analytics-service).** It keeps the earliest `occurredAt` of a
  `ParkingSpotRejectionApplied` it has consumed (`event_producer_milestones`). A moderator
  decision with `occurredAt` at or after it was handled by a parking-service that publishes the
  applied event; an earlier one, or any while none has been consumed, may have been handled by
  an older parking-service that publishes nothing. gamification-service has a table of the same
  name that it no longer reads or writes; its image before V22 does.
- **gamification-service** (owner penalty: `PARKING_REJECTED_OWNER` points, clamped at 0, and
  `TRUST_SPOT_REJECTED_OWNER`): who is penalised still comes only from a moderator decision that
  names the owner. Per spot, under a row lock (`spot_rejection_penalties`), the penalty is taken
  once, when both an owner-naming decision and a `MODERATOR` applied event were handled, in
  either order. The row keeps the applied event's id (`applied_event_id`, V22), and the penalty's
  `PointsDeducted` and `TrustScoreUpdated` name it as `relatedEventId` in both orders and after a
  redelivery, so notification-service adds them to the rejection's notice. Only a row in which an
  image before V22 recorded the applied event has no id; its penalty names the moderator's
  decision and arrives as a notice of its own. The ledger key is `spot:<parkingSpotId>:PARKING_REJECTED_OWNER`;
  a ledger row of the same source type for the same owner and spot, including one keyed by the
  moderator's event id from before this change, also blocks it, so a late redelivery takes
  nothing twice. An `AI` applied event penalises no one. An erased
  owner is fenced and their rows are deleted. Both handlers take the owner fence before the spot
  row, in erasure's order. Rows are deleted after the inbox retention plus 15 days; decisions
  waiting over an hour are the gauge `parkio.gamification.rejection.penalty.waiting.count`.
  A `MODERATOR` applied event with `appliedAfterEnd = true` (a published spot that had already
  ended) is charged exactly like a live one, once per spot; an accepted appeal gives the penalty
  back (see "Refunds and the trust ledger"). C17: an applied event with `wasPublished = false`
  charges nothing (points and trust) but completes the spot's row, so a later duplicate, even one
  with `true`, changes nothing; an absent field counts as `true`. An accepted appeal of such a
  rejection is a no-op and leaves no mark.
- **analytics-service** (`PARKING_REJECTED`): every applied event counts (both sources); a
  moderator decision counts only while it is older than the milestone or none is recorded. One
  count per spot (`spot_rejection_counts`, kept without a retention). `PARKING_REJECTED` includes
  AI rejections from the release on, with no backfill. The optional `appliedAfterEnd` and
  `wasPublished` fields change nothing here: an applied rejection counts whatever their values.
- **Release order.** gamification-service charges nothing without the applied event, so it needs
  a parking-service that publishes it (#917). analytics-service
  is safe in either order: until the first applied event is consumed it counts a decision as it
  arrives, also one parking-service ignored. Rolling parking-service back to an image without the
  event leaves real rejections unpenalised, and uncounted when decided after the milestone; the
  alert `GamificationRejectionPenaltiesWaiting` fires when owner-naming decisions keep waiting
  and gamification-service handled no moderator applied event for 6h
  (`parkio.gamification.rejection.applied.moderator`, a counter from 0 at startup).

### Refunds and undone claims in analytics (analytics-service)

- **`refund = true`** on `PointsEarned` / `PointsDeducted` (gamification-service, an accepted appeal or
  an undone claim): not added to `POINTS_EARNED`. Counted per UTC day of `occurredAt` in
  `daily_points_refunds`: a `PointsEarned` as a penalty refund, a `PointsDeducted` as a reward
  reversal (count and points), served by `GET /api/v1/analytics/points-refunds`. Without the field,
  or with `false`, an event is counted as before. Release analytics-service before
  gamification-service starts sending the field, or the first refunds count as earned points.
- **`ParkingSpotClaimUndone`** (`parkio.parking.spot`): takes one claim out of `PARKING_CLAIMED` of the
  UTC day of `claimedAt` (daily row, the parking funnel and the claimer's own count), never below zero
  and never creating a row. The count can be off by one only when the claim or its undo went through the
  dead-letter topic (an undo before its claim takes nothing; an undo of a claim never counted takes
  another claim of that day); normal delivery is ordered, both events sharing the topic and the spot key.
- **Once per event id**: the inbox, then the unique `source_event_id` of the raw `analytics_events` row
  (kinds `POINTS_PENALTY_REFUNDED`, `POINTS_REWARD_REVERSED`, `PARKING_CLAIM_UNDONE`, never reported as
  metrics), which outlives the 30-day inbox: raw rows are kept 45 days after they were stored, longer
  than the 30-day topics plus a 7-day segment roll.

> **Other moderation events** (`UserSuspended`, `UserRestored` on `…action`;
> `ModerationCaseOpened/Resolved`, `AppealCreated/Resolved` on `…case`) are published by
> the same relay and consumed by user/auth/gamification/notification per
> `kafka-transport.md`; their payloads are documented in code (`domain.event`).
> `ParkingSpotApprovedByModerator` (on `…action`) has the payload of the rejection above,
> `fromReviewQueue` included. parking-service is the only consumer that acts on it: it
> publishes the spot while `max-publishable-age` allows, and otherwise fails it as
> `REVIEW_FAILED` / `STALE_BEFORE_PUBLICATION`; the case keeps the moderator's decision, and
> `ParkingSpotReviewFailed` then closes no case (#814). An approval by the spot's own submitter
> publishes nothing (#808), so it never leads to the upload reward.
> `ModerationCaseResolved` carries an additive, optional `appealable` (boolean): whether the
> person the decision costs can appeal it (`ModerationCase.isAppealableBy`, the rule
> `POST /appeals` applies: an account penalty on a USER case, or a rejection of a spot whose
> owner the case records, within `parkio.moderation.appeal.window`). notification-service names the case in its decision
> notification only when it is `true`; an absent field counts as `false`.
> `AppealResolved` carries an additive `accountRestored` (boolean, C3 amendment "Appeal
> outcome"): `true` exactly when the same transaction sends `UserRestored` with the appeal's
> case id (the accepted appeal of the suspension in force, D-A5); `false` for an accepted
> appeal that lifts nothing and for a rejected one. notification-service tells the outcome
> from it; an absent field (an older moderation image) keeps its earlier rule, a reversed
> suspension restores, and an older notification image ignores the field.
> Erased users (D-P7): where a case or an appeal still names an erased user, moderation-service sends the
> erasure sentinel (`00000000-0000-4000-8000-000000000001`) in their place, never their id:
> `ModerationCaseResolved.targetId` of a USER case and `AppealResolved.userId`. A spot decision names no
> owner when the owner was erased (`ownerUserId` is `null`, as for a review-queue decision, here and in
> `ParkingSpotRejectedByModerator`), and no `UserRestored` is sent for an erased account.
> notification-service creates no notice for the sentinel, and gamification-service takes nothing from
> it (`ModerationCaseResolved`) and gives nothing back to it (`ModerationDecisionReversed`). Images of
> both from before #995 act on it like on a user, so deploy them with or before moderation-service.

## ParkingSpotApprovedByModeratorEvent

- **Producer:** `moderation-service` (topic `parkio.moderation.action`,
  `aggregateType=ParkingSpot`, `aggregateId=parkingSpotId`), for every `APPROVE` on a case about a spot, whether
  a moderator decided the case or the spot in the review queue.
- **Consumers:** `parking-service` (`ModerationActionsKafkaConsumer`, group `parkio.parking`): publishes a spot
  that still waits, and its lifetime starts then (`ParkingSpotActivated`). A spot that has become too old to be
  published becomes `REVIEW_FAILED` instead. Nothing happens for a spot that is already decided or ended, or
  when the moderator is the spot's owner. The other consumers of the topic skip the type.

| Field | Type | Required | Meaning |
|-------|------|----------|---------|
| `eventId` | UUID (string) | yes | Dedup key. |
| `parkingSpotId` | UUID (string) | yes | The approved spot (partition key). |
| `ownerUserId` | UUID (string) or null | no | The spot's owner when the case knows it. Null for a case from a report or an AI or photo signal, and once the owner is erased. |
| `moderatorUserId` | UUID (string) | yes | The moderator who approved. |
| `moderationCaseId` | UUID (string) | yes | The resolved case. |
| `reason` | string (enum) | yes | The case's `ModerationReason` name; `AI_UNCERTAIN` for a decision in the review queue on a spot with no other open case. |
| `occurredAt` | timestamp (UTC) | yes | When the moderator approved the spot. |
| `fromReviewQueue` | boolean | no | `true` for a decision in the review queue (#808): parking-service then publishes the spot only from `PENDING_REVIEW` and ignores a spot it does not know. Absent counts as `false`. |

- **Version:** 1. **Compatibility:** append-only.

## ModerationCaseOpenedEvent

- **Producer:** `moderation-service` (topic `parkio.moderation.case`, `aggregateType=ModerationCase`,
  `aggregateId=caseId`), once per case it opens: for a report, for a signal of parking-, media- or
  ai-validation-service, or for a decision in the review queue on a spot without an open case. A further signal
  about a target with an open case publishes nothing, nor does the case that records a suspension from the
  admin panel.
- **Consumers:** none. `notification-service` and `gamification-service` read the topic and skip the type.

| Field | Type | Required | Meaning |
|-------|------|----------|---------|
| `eventId` | UUID (string) | yes | Dedup key. |
| `caseId` | UUID (string) | yes | The case (partition key). |
| `targetType` | string (enum) | yes | `PARKING_SPOT`, `USER` or `MEDIA`. |
| `targetId` | UUID (string) | yes | The spot, the account (authUserId) or the photo. |
| `reason` | string (enum) | yes | The case's `ModerationReason` name. |
| `severity` | string (enum) | yes | `LOW`, `MEDIUM`, `HIGH` or `CRITICAL`. |
| `occurredAt` | timestamp (UTC) | yes | When the case was opened. |

- **Version:** 1. **Compatibility:** append-only.

## ModerationCaseResolvedEvent

- **Producer:** `moderation-service` (topic `parkio.moderation.case`, `aggregateType=ModerationCase`,
  `aggregateId=caseId`), once per case a moderator or an admin decides. A case that closes as `EXPIRED` because
  its spot ended publishes nothing, nor does the case that records a suspension from the admin panel. What the
  decision does to a spot or to an account's status travels as an event of its own on
  `parkio.moderation.action`.
- **Consumers**, each through its `ModerationCaseKafkaConsumer`, both for a `USER` case only:
  - `gamification-service` (group `parkio.gamification`): `REDUCE_TRUST` lowers the trust score and
    `DEDUCT_POINTS` takes the points of the penalty rule that fits `reason`. It takes nothing when the appeal
    against the case was accepted before.
  - `notification-service` (group `parkio.notification`): tells the user about the decision, but not about an
    `APPROVE`; see "Decision notices".

| Field | Type | Required | Meaning |
|-------|------|----------|---------|
| `eventId` | UUID (string) | yes | Dedup key. The penalty's `PointsDeducted` and `TrustScoreUpdated` name it as `relatedEventId`. |
| `caseId` | UUID (string) | yes | The decided case (partition key). |
| `targetType` | string (enum) | yes | `PARKING_SPOT`, `USER` or `MEDIA`. |
| `targetId` | UUID (string) | yes | The spot, the account (authUserId; the erasure sentinel once it is erased, D-P7) or the photo. |
| `action` | string (enum) | yes | The `ModerationAction` name: `APPROVE`, `REJECT`, `REDUCE_TRUST`, `DEDUCT_POINTS`, `SUSPEND_USER` or `RESTORE_USER`. |
| `reason` | string (enum) | yes | The case's `ModerationReason` name. |
| `moderatorId` | UUID (string) | yes | Who decided. |
| `occurredAt` | timestamp (UTC) | yes | When the case was decided. |
| `appealable` | boolean | no | Whether the person the decision costs can appeal it (#667): the account's user, or the owner of a rejected spot. notification-service names the case in its notice only then. |

- **Version:** 1. **Compatibility:** append-only.

## AppealCreatedEvent

- **Producer:** `moderation-service` (topic `parkio.moderation.case`, `aggregateType=Appeal`,
  `aggregateId=appealId`), when a user appeals a decision.
- **Consumers:** none. `notification-service` and `gamification-service` read the topic and skip the type.

| Field | Type | Required | Meaning |
|-------|------|----------|---------|
| `eventId` | UUID (string) | yes | Dedup key. |
| `appealId` | UUID (string) | yes | The appeal (partition key). |
| `caseId` | UUID (string) | yes | The decided case it is about. |
| `userId` | UUID (string) | yes | The user who appeals (authUserId). |
| `occurredAt` | timestamp (UTC) | yes | When the appeal was sent. |

- **Version:** 1. **Compatibility:** append-only.

## AppealResolvedEvent

- **Producer:** `moderation-service` (topic `parkio.moderation.case`, `aggregateType=Appeal`,
  `aggregateId=appealId`), when an admin accepts or rejects an appeal. What an accepted appeal gives back
  travels as `ModerationDecisionReversed`, and a lifted suspension as `UserRestored`.
- **Consumers:** `notification-service` (`ModerationCaseKafkaConsumer`, group `parkio.notification`): tells the
  user the outcome; see "Decision notices". `gamification-service` skips the type.

| Field | Type | Required | Meaning |
|-------|------|----------|---------|
| `eventId` | UUID (string) | yes | Dedup key. |
| `appealId` | UUID (string) | yes | The appeal (partition key). |
| `caseId` | UUID (string) | yes | The case the appeal is about. |
| `userId` | UUID (string) | yes | The user who appealed (authUserId); the erasure sentinel once the account is erased (D-P7). |
| `accepted` | boolean | yes | Whether the appeal was accepted. |
| `occurredAt` | timestamp (UTC) | yes | When the appeal was decided. |
| `accountRestored` | boolean | no | `true` exactly when the same transaction sends `UserRestored` for the case (D-A5). Absent in events of older images. |

- **Version:** 1. **Compatibility:** append-only.

## ModerationDecisionReversedEvent

- **Producer:** `moderation-service` (topic `parkio.moderation.action`,
  `aggregateType=ModerationCase`, `aggregateId=caseId`; Kafka key = `caseId`, as for the case's
  lifecycle events), once per accepted appeal (owner decision
  D-A4, 2026-12-10); `eventId` is derived from the appeal id, so a re-run cannot emit a second one.
  Switched off by `parkio.moderation.appeal.reversal-enabled=false` (default `true`).
- **Consumers:** `gamification-service` (gives back, once per case, the points and trust the
  decision actually took). A `SUSPEND_USER` reversal needs no consumer action: when the suspension is
  the one in force, the accepted appeal also emits `UserRestored` with the case id, and otherwise the
  account stays as it is (D-A5, see `UserRestored` below). `notification-service`
  (`ModerationActionsKafkaConsumer`, group `parkio.notification`): joins the appeal's notice (see
  "Decision notices: notification-service consumer").

| Field | Type | Required | Meaning |
|-------|------|----------|---------|
| `eventId` | UUID (string) | yes | Dedup key. |
| `appealId` | UUID (string) | yes | The accepted appeal. |
| `caseId` | UUID (string) | yes | The case whose decision is reversed. |
| `userId` | UUID (string) | yes | The appellant: the person the decision cost (the account for a USER case, the recorded owner for a spot case). The erasure sentinel when the appellant was erased (D-P7); gamification-service gives nothing back to it. |
| `targetType` | string (enum) | yes | `USER` or `PARKING_SPOT`. |
| `targetId` | UUID (string) | yes | The account (the erasure sentinel for an erased account, D-P7), or the spot id for a spot case. |
| `resolutionAction` | string (enum) | yes | The reversed decision: `SUSPEND_USER`, `DEDUCT_POINTS`, `REDUCE_TRUST`, `REJECT` or a stored `MARK_RISKY`. |
| `occurredAt` | timestamp (UTC) | yes | When the appeal was accepted. |
| `caseReason` | string (enum) | yes | The case's `ModerationReason` name (e.g. `SPAM_BEHAVIOR`, `ILLEGAL_OR_RISKY`). |
| `caseResolvedAt` | timestamp (UTC) | yes | When the reversed decision was made. A consumer that has no record of what the decision cost uses it with `resolutionAction` and `caseReason` to give back the rule's amount. |

- **Version:** 1. **Compatibility:** append-only. The spot is not restored. An appeal filed
  before this release against a spot action on an account case (the old rule allowed it) can,
  when accepted, emit `targetType=USER` with `resolutionAction=REJECT`; it cost nothing, so
  consumers give nothing back.

## UserSuspendedEvent / UserRestoredEvent

- **Producers:** `moderation-service`, for its case decisions, and `auth-service`, for the admin
  panel's suspensions and restorations, for re-emitted suspensions and for the correction of a
  decision it refused (topic `parkio.moderation.action`, `aggregateType=User`, auth-service
  `AuthUser`, `aggregateId=userId`).
- **Consumers:** `user-service` (profile account status; events arriving before the
  profile exists are parked in `pending_user_status_events` and applied at
  provisioning), `auth-service` (AuthUser status — suspension blocks login/refresh and
  revokes the user's active refresh tokens; restoration re-enables login without
  resurrecting old tokens; a decision of moderation-service is also a row in the admin audit
  log, with `caseId`, `caseReason` and `moderatorId`; for a SUPER_ADMIN account it applies only
  an active SUPER_ADMIN's decision, and never one that suspends the last SUPER_ADMIN who can
  sign in; it corrects a decision it refuses, see below), `notification-service` (inform the user;
  a suspension also deactivates the user's active device tokens registered no later than its
  `occurredAt`),
  `gamification-service` (`ModerationActionsKafkaConsumer`, group `parkio.gamification`; keeps a
  suspended account off the public leaderboard in `leaderboard_exclusions` and brings it back on
  restore, without touching points or level; skips an erased user),
  `parking-service` (`ModerationActionsKafkaConsumer`, group `parkio.parking`, inbox dedupe;
  `UserSuspended` only: ends the owner's open spots created no later than `occurredAt`, a
  published one as `EXPIRED` and a pending one as `REVIEW_FAILED`, both with reason
  `OWNER_SUSPENDED` in the status history and the event; a claim on one of the owner's spots that
  could still be taken back stays final. An `occurredAt` that is absent or the epoch (time unknown, as in
  auth's re-emission of old suspensions) counts as the moment of consumption, so it ends every open
  spot of the owner. A spot the owner shares after `occurredAt`, in the seconds until the gateway
  knows of the suspension, is not ended: it runs out by itself, about ten minutes after its
  publication, and staff can refuse it (owner decision D-B5). `UserRestored` brings nothing back. Setting
  `parkio.parking.suspension.end-open-spots`, default `true`),
  `moderation-service` (`ModerationActionsKafkaConsumer`, group `parkio.moderation`, D-A6): only a
  `UserSuspended` with `origin = "ADMIN_PANEL"` (auth-service's admin panel) is recorded, as a
  RESOLVED `SUSPEND_USER` case about the account with the event's `caseId`, decided by
  `moderatorId` at `occurredAt`; idempotent, no event emitted; the user can then appeal it.
  moderation-service's own events carry no `origin` and are ignored.
- **When moderation-service sends `UserRestored` (D-A5):** a moderator's `RESTORE_USER` decision is an
  explicit restore of the account and names no case: `caseId` is the all-zero id, as on an admin-panel
  restore, so it lifts the suspension in force whatever decision set it (`caseReason` is the restore
  case's). An accepted appeal sends `UserRestored` with the appealed case's id only when that case is the
  suspension in force on moderation-service's record: of the account's RESOLVED `SUSPEND_USER` and
  `RESTORE_USER` cases, admin-panel suspensions recorded as cases included, the one decided last.
  Otherwise it sends none: a newer suspension stands, and the appeal gives back only the decision's other
  effects (`ModerationDecisionReversed`, D-A4). Suspending, restoring, recording an admin-panel suspension
  and accepting a suspension's appeal take the account's lock, so the check sees every such decision
  recorded before it (an admin-panel suspension is recorded when moderation-service consumes its event).
  moderation-service does not record admin-panel restores: an appeal accepted after one sends
  `UserRestored` for an account that is already active (it stays active; the user can get the restore
  notice again).
- **Ordering:** consumers apply a status event only when
  `occurredAt >= ` the last applied status event's `occurredAt`
  (`user_profiles.last_status_event_at` / `auth_users.status_changed_at` /
  `leaderboard_exclusions.changed_at`), so a stale
  out-of-order restore never overrides a newer suspension (and vice versa).
- **Correction of a refused decision (auth-service):** no other consumer knows that the account is a
  SUPER_ADMIN's, so they apply the decision auth-service refuses. In the transaction that refuses
  it, auth-service sends the status the account keeps: `UserRestored` after a refused suspension
  (nothing when the account is suspended or banned already), `UserSuspended` after a refused
  restore. Its `occurredAt` is the refused event's plus one millisecond. Both events have the same
  key and so the same partition, and a consumer that still reads them the other way round, because
  the refused one was dead-lettered and sent again, ends with the same status; a decision made
  since is later than the correction and wins over it. The correction names no case, no moderator
  and no origin, like a re-emission. An older consumer applies it as any other restoration or
  suspension; an older auth-service sends none, and the account stays locked out.
- **Which suspension a restoration lifts (auth-service, D-A5):** auth-service keeps the `caseId` of
  the suspension in place (`auth_users.suspension_case_id`; none when the event names the all-zero
  id, and none for suspensions recorded before the column). A `UserRestored` naming the all-zero
  id or the kept case, or arriving while none is kept, lifts the suspension and clears the column;
  one naming another case is logged and ignored, so restoring one decision does not lift a later
  one. An accepted appeal restores with the appealed case's id.

### Payload schema (both events)

| Field | Type | Required | Meaning |
|-------|------|----------|---------|
| `eventId` | UUID (string) | yes | Dedup key. |
| `caseId` | UUID (string) | yes | The moderation case the decision came from (audit reference; payload carries no free-text `reason`). moderation-service: the decided case's id (the appealed case's for a restore after an accepted appeal), and the all-zero id for a moderator's `RESTORE_USER` decision, an explicit restore of the account (D-A5, see above). auth-service: a fresh random id for an admin-panel suspension (moderation-service records it as a decided case the user can appeal), the all-zero id for an admin-panel restoration, a re-emission and the correction of a refused decision. |
| `userId` | UUID (string) | yes | The suspended/restored user (authUserId; partition key). |
| `moderatorId` | UUID (string) or null | yes | The moderator or admin who decided. Null when auth-service re-emits a suspension whose decider it does not know, and on the correction of a refused decision. |
| `occurredAt` | timestamp (UTC) | yes | When the decision was made — drives consumer-side ordering. A re-emission carries the suspension's own time, or `1970-01-01T00:00:00Z` for one recorded before status times were, so it never overrides a newer status. The correction of a refused decision: the refused event's time plus one millisecond. |
| `origin` | string or null | no | `UserSuspended` only: `"ADMIN_PANEL"` on auth-service's admin-panel suspensions; null or absent otherwise. |
| `caseReason` | string | no | Additive: the reason code of that case (`ModerationReason`, e.g. `ABUSE_REPORT`; for a restore after an accepted appeal, the reversed case's), so a consumer can record why without the free text. moderation-service sets it on every event it writes from this release; absent in older events and in auth-service's `ADMIN_PANEL` suspensions. Consumers ignore unknown fields. |

- **Version:** 1. **Compatibility:** append-only.

---

# Notification

## NotificationCreatedEvent

- **Producer:** `notification-service` (topic `parkio.notification.notification`,
  `aggregateType=Notification`, `aggregateId=notificationId`), once per notification it creates. A notice that is
  rewritten later publishes nothing. The event carries no text of the notification.
- **Consumers:** `analytics-service` (`NotificationEventsKafkaConsumer`, group `parkio.analytics`): counts it as
  `NOTIFICATION_CREATED`.

| Field | Type | Required | Meaning |
|-------|------|----------|---------|
| `eventId` | UUID (string) | yes | Dedup key. |
| `notificationId` | UUID (string) | yes | The notification (partition key). |
| `userId` | UUID (string) | yes | The user it is for (authUserId). |
| `notificationType` | string (enum) | yes | The `NotificationType` name (e.g. `POINT_EARNED`, `WARNING`). |
| `channel` | string (enum) | yes | The `NotificationChannel` name; `IN_APP` for every notification created today. |
| `occurredAt` | timestamp (UTC) | yes | When it was created. |

- **Version:** 1. **Compatibility:** append-only.

---

# Account erasure

The four events of an account's deletion travel on one topic, `parkio.privacy.erasure`, with
`aggregateType=AccountErasure`. auth-service coordinates; the eight participants (user, parking, media,
moderation, gamification, notification, analytics and ai-validation) read the topic through their
`UserErasureKafkaConsumer`, each in a group of its own (`parkio.<service>.erasure`). The payloads carry ids
only, no profile data. What a deletion removes:
[`priv-001-account-data-erasure.md`](priv-001-account-data-erasure.md).

## UserErasureRequestedEvent

- **Producer:** `auth-service` (`aggregateId=erasureRequestId`), when an account's deletion starts, and again
  when auth-service finds an erased account back after a restore (the same request, a new `eventId`).
- **Consumers:** the eight participants: each erases its data about the user and answers with
  `UserErasureAcknowledged`, both in one transaction (media-service once the photos are deleted, too).

| Field | Type | Required | Meaning |
|-------|------|----------|---------|
| `eventId` | UUID (string) | yes | Dedup key; the answer's `eventId` is derived from it. |
| `erasureRequestId` | UUID (string) | yes | The deletion (partition key). |
| `authUserId` | UUID (string) | yes | The account to erase. |
| `occurredAt` | timestamp (UTC) | yes | When the deletion was requested. |

- **Version:** 1. **Compatibility:** append-only.

## UserErasureAcknowledgedEvent

- **Producers:** the eight participants (`aggregateId=erasureRequestId`), through their own outbox:
  [`erasure-ack-outbox-contract.md`](erasure-ack-outbox-contract.md).
- **Consumers:** `auth-service` (`ErasureAckKafkaConsumer`, group `parkio.auth.erasure`): the deletion is complete
  when every participant has answered `SUCCESS`. It ignores a service that is not a participant.

| Field | Type | Required | Meaning |
|-------|------|----------|---------|
| `eventId` | UUID (string) | yes | Dedup key; the same for every delivery of the same request event. |
| `erasureRequestId` | UUID (string) | yes | The deletion (partition key). |
| `authUserId` | UUID (string) | yes | The erased account. |
| `serviceName` | string | yes | The participant, e.g. `parking`. |
| `status` | string | yes | `SUCCESS`: a participant whose erasure fails sends nothing and tries again. auth-service reads `FAILED`, too. |
| `occurredAt` | timestamp (UTC) | yes | When the participant had erased its data. |

- **Version:** 1. **Compatibility:** append-only.

## UserErasureRestoreReplayRequestedEvent

- **Producer:** `auth-service` (`aggregateId=authUserId`), only in an isolated recovery and for every account that
  was erased after the restored backup:
  [`erasure-restore-replay-contract.md`](erasure-restore-replay-contract.md). Nothing in a running service sends
  it.
- **Consumers:** the eight participants: each erases the account's data again and answers with
  `UserErasureRestoreAcknowledged`.

| Field | Type | Required | Meaning |
|-------|------|----------|---------|
| `eventId` | UUID (string) | yes | Dedup key, derived from the recovery attempt and the account. |
| `recoveryAttemptId` | UUID (string) | yes | The recovery attempt. |
| `restoredDatasetId` | string | yes | The restored data set (backup stamp or dump id). |
| `erasureSetDigest` | string | yes | SHA-256 over the set of erasures that this attempt replays. |
| `authUserId` | UUID (string) | yes | The account to erase again (partition key). |
| `erasedAt` | timestamp (UTC) | yes | When the account was erased. |
| `occurredAt` | timestamp (UTC) | yes | When the attempt started. |

- **Version:** 1. **Compatibility:** append-only.

## UserErasureRestoreAcknowledgedEvent

- **Producers:** the eight participants (`aggregateId=authUserId`), through their own outbox.
- **Consumers:** `auth-service` (`ErasureAckKafkaConsumer`; in a recovery its group is
  `parkio.auth.erasure.recovery-replay`): counts the answer only when attempt, data set and digest are those of
  the attempt.

| Field | Type | Required | Meaning |
|-------|------|----------|---------|
| `eventId` | UUID (string) | yes | Dedup key. |
| `recoveryAttemptId` | UUID (string) | yes | As in the request. |
| `restoredDatasetId` | string | yes | As in the request. |
| `erasureSetDigest` | string | yes | As in the request. |
| `authUserId` | UUID (string) | yes | The account (partition key). |
| `serviceName` | string | yes | The participant. |
| `status` | string | yes | `SUCCESS`, as above. |
| `occurredAt` | timestamp (UTC) | yes | When the participant had erased the data again. |

- **Version:** 1. **Compatibility:** append-only.

---

## Maintenance

When you add, change, or consume an event:

1. Update the producing service's event record **and** this registry in the same PR.
2. Adding a field → optional, append-only (no registry-breaking change).
3. Any rename/removal/repurpose → introduce a **new event type/version**; keep the
   old until all listed consumers migrate.
4. Keep the **consumer lists** current as Kafka wiring changes: name the consumer class and
   group, and mark a consumer "planned" only while no `@KafkaListener` handles the type.
