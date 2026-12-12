# ai-validation-service

AI-assisted validation of submissions

- **Package:** `com.parkio.aivalidation`
- **Default port:** `8088` (override with `SERVER_PORT`)

## Architecture

This service follows clean architecture. Source lives under
`src/main/java/com/parkio/aivalidation`:

| Layer            | Responsibility                                                        |
|------------------|-----------------------------------------------------------------------|
| `domain`         | Enterprise rules: entities, value objects, domain services, ports.    |
| `application`    | Use cases / orchestration of domain logic.                            |
| `infrastructure` | Adapters: persistence, messaging, external clients, configuration.    |
| `presentation`   | Inbound adapters: REST controllers, request/response models.          |
| `shared`         | Cross-cutting helpers scoped to this service only.                    |

> This service owns its own models. Domain models are **not** shared across services.

## Responsibilities

ai-validation-service owns the **automatic photo check** results (results, findings,
vehicle-fit estimates). Its rule (ai-context/02, owner decision D-B4): the check publishes a
photo of a parking place, refuses a photo only when it is clearly not a parking scene or
unusable (confidence ≥ 0.95), and sends the rest to a person; a spot nobody reviews within 30 minutes
ends as `REVIEW_FAILED`. An automatic refusal is never a sanction (no points, no Trust Score,
nothing recorded against the user; the owner is told to share again with a new photo). It
never bans a user or mutates parking, media, moderation, user or gamification data
(ai-context/03); it records a result and emits an event that parking and moderation act on. `media_id` / `parking_spot_id` are external references
(ID only); `requested_by_user_id` is the platform-wide authUserId.

### Status rule (advisory)

`AiValidationStatusPolicy` derives the status from scores + detected risks:

- **PASSED** — low legal risk, acceptable image quality and AI confidence.
- **WARNING** — legal/placement risk, poor-but-usable quality, or low confidence.
- **FAILED** — image clearly unusable, or not a parking-related image
  (`NOT_A_PARKING_SPOT`); parking refuses the spot (never a sanction, see above).

All scores (`empty_space_confidence`, `legal_risk_score`, `image_quality_score`,
`ai_confidence`, finding `score`, `fit_score`) are constrained to **0-100** (domain
invariant + DB check); out-of-range values are rejected (`422`).

## Validator and vision providers

`DeterministicAiValidator` assembles the result from the `ContentRiskClassifier` port, so
non-parking or uncertain photos fail closed (`WARNING` → parking `PENDING_REVIEW`). The
scores are fixed values that only carry the verdict into the status; nothing depends on the
media id. When a vision provider answered, the result holds only what it said (no stock
findings, an empty vehicle-fit list); the heuristic placeholder keeps its stock findings. The classifier is
selected by `PARKIO_AI_VISION_PROVIDER` (`parkio.ai.vision.provider`); the domain status
rule and event contract are the same for every provider:

| Provider | Classifier | Where photos go |
|----------|------------|-----------------|
| `heuristic` (default) | placeholder, always UNCERTAIN → manual review | nowhere (no provider call) |
| `gemini` | Gemini vision, key `PARKIO_AI_VISION_GEMINI_API_KEY` | Google Gemini API |
| `claude` | Claude Haiku 5.5 (`claude-haiku-5-5`) via the official Anthropic Java SDK, key `PARKIO_AI_VISION_CLAUDE_API_KEY` | **with provider=claude photos are sent to Anthropic (US) for analysis** |

The service refuses to start when the selected real provider has no API key of its own,
and when `parkio.ai.vision.provider` is not one of `heuristic`, `gemini`, `claude` (a typo
no longer falls back to the placeholder). With `heuristic` (also when the variable is unset)
it logs a startup warning; the gauge `parkio_ai_vision_provider_info{provider="..."}` names
the active provider in every mode.
Provider failures (timeouts, 429/5xx, refusals, truncated or malformed output) fail
closed, and an open circuit breaker (`geminiVision` / `claudeVision`) fails fast.
Configuration, prompt and model pinning, failure handling and rollout:
[`docs/architecture/ai-vision-validation.md`](../../docs/architecture/ai-vision-validation.md).

## API

All endpoints are under `/api/v1/ai-validations`. Validation findings are advisory
moderation data, so **all read endpoints and manual validation require
`MODERATOR`/`ADMIN`**. The controller requires the gateway-injected `X-User-Id`
(fail closed `401`) and a `MODERATOR`/`ADMIN` entry in `X-User-Roles` (`403`
otherwise). Ordinary owners do not read validation findings through this service;
user-facing photo/spot visibility stays in media-service and parking-service.

| Method & path | Purpose |
|---------------|---------|
| `GET /{validationId}` | **MODERATOR/ADMIN** — a single validation result (`404` if missing) |
| `GET /media/{mediaId}` | **MODERATOR/ADMIN** — results for a media object (most recent first) |
| `GET /parking/{parkingSpotId}` | **MODERATOR/ADMIN** — results for a parking spot (most recent first) |
| `POST /manual` | **MODERATOR/ADMIN** — run a manual validation with the configured classifier for a `mediaId`. The result is never linked to a spot, so no consumer applies it to one; a request that sets `parkingSpotId` is refused (`400 VALIDATION_FAILED`) |

## Event handling (inbox)

Upstream events (see `docs/architecture/event-contracts.md`) are consumed
**idempotently** via `inbox_events` (dedup by `eventId`). Inbound DTOs are **local
copies** of producers' payloads (contracts are duplicated, never shared):

- `MediaUploaded` → `handleMediaUploaded`: validate the media, record a result.
- `ParkingSpotCreated` → `handleParkingSpotCreated`: validate the spot's photo and
  link the result to the `parkingSpotId`. A temporary failure (provider timeout, 429,
  5xx, connection failure or open breaker, media-service unavailable) is stored but not
  emitted: parking-service re-requests the spot after its validation timeout. A stored
  photo that cannot be decoded (`media_undecodable`) is answered at once, as before.
- `ParkingSpotModerationRetryRequested` → `handleModerationRetryRequested`: same as a
  creation, but every outcome is emitted, so a lasting outage still ends in review.

A spot result that reuses an earlier result of the same photo keeps that result's reason,
rejection reason, assessments and moderation decision.

Each completed validation appends an `AiValidationCompletedEvent` to the outbox
(published atomically with the result; payload documented in the event registry).

Results older than `parkio.ai-validation.result-retention.retention` (default `P90D`) are
removed with their findings and vehicle-fit rows in batches by `ValidationResultRetentionJob`,
on the existing retention run. It starts in **dry run** (`...dry-run=true`,
`PARKIO_AI_VALIDATION_RESULT_RETENTION_DRY_RUN`): it logs the count and exposes it as
`parkio_ai_validation_result_retention_dry_run_candidates`, and removes nothing until switched
off. Findings and vehicle-fit rows are inserted in JDBC batches.

## Backlog (not yet implemented)

- Environment-tunable status thresholds (currently placeholder defaults in
  `AiValidationStatusPolicy`).
- Duplicate-image correlation using the upload `checksum`.

## Run locally

From the repository root:

```bash
./gradlew :services:ai-validation-service:bootRun
```

## Build & test

```bash
./gradlew :services:ai-validation-service:build
```

## Docker

```bash
docker build -f services/ai-validation-service/Dockerfile -t parkio/ai-validation-service .
docker run -p 8088:8088 parkio/ai-validation-service
```
