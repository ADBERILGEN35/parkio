# 03 — Service Boundaries

Each service owns a bounded context and its own data. Cross-service needs are met
via REST (sync) or Kafka events (async) — **never** shared tables or shared domain
modules. This file is the ownership map.

## Ownership

| Service                 | Owns (data / decisions)                                                   | Must NOT do                                            |
|-------------------------|---------------------------------------------------------------------------|--------------------------------------------------------|
| `gateway-service`       | Routing, edge concerns (rate limit, auth forwarding). No domain data.     | Hold business state.                                   |
| `auth-service`          | Credentials, tokens, sessions, roles.                                     | Store profile/business data.                           |
| `user-service`          | User profile, preferences, account status.                                | Compute points/scores; own auth credentials.          |
| `parking-service`       | Parking spots, status lifecycle, location, claims, validity.              | Compute scores; store media bytes; moderate.           |
| `media-service`         | Media objects in MinIO/S3, metadata, signed URLs.                         | Own spot domain; decide validity.                      |
| `gamification-service`  | Points, level, Trust Score, ranking.                                      | Own spot/user master data.                             |
| `notification-service`  | Delivery of push/email/in-app; user channel prefs for delivery.           | Decide domain outcomes.                                |
| `moderation-service`    | Reports, moderation queue, decisions, penalties.                          | Compute scores directly (emits events instead).        |
| `ai-validation-service` | The result of the photo check for each shared photo.                      | Change a spot itself; decide on an account.            |
| `analytics-service`     | Read-model aggregations, metrics, reporting.                              | Be a source of truth other services depend on at runtime. |

## Reference data between services

- Reference another service's entity by **ID only** (e.g. `userId`, `spotId`).
- If a service needs a snapshot of another's data, it keeps a **local copy**
  populated from events (its own table), not a live FK or shared model.
- Need fresh data on demand → call an `/internal/**` endpoint of the owning service.

## Typical flows

**A shared spot:**
`media-service` scans and stores the photo → `parking-service` creates the spot
(`PENDING_VALIDATION`), emits `ParkingSpotCreated` → `ai-validation-service` checks the photo, emits
`AiValidationCompleted` → `parking-service` publishes the spot (`ACTIVE`, emits
`ParkingSpotActivated`), refuses it, or leaves it to a person (`PENDING_REVIEW`; a moderator's
decision comes from `moderation-service`) → `gamification-service` awards points →
`notification-service` tells the owner.

**Claim:**
`parking-service` marks the spot `FILLED`, emits `ParkingSpotClaimed` →
`gamification-service` awards both drivers → `notification-service` tells the owner. A claim that is
taken back in time emits `ParkingSpotClaimUndone`.

**Report/penalty:**
`moderation-service` resolves a case → emits `ParkingSpotRejectedByModerator` (`parking-service`
applies it and emits `ParkingSpotRejectionApplied`), `ModerationCaseResolved` or `UserSuspended` →
`gamification-service` (points and trust), `auth-service` and `user-service` (account),
`notification-service` (notice).

Every event with its fields is in
[event-contracts.md](../architecture/event-contracts.md), every topic in
[kafka-transport.md](../architecture/kafka-transport.md).

> Media bytes always live in `media-service`; other services hold media IDs/URLs.
