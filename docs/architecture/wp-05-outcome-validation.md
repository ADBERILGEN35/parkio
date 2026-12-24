# WP-05.10 Outcome Validation Engine

**Status:** Complete (WP-05.10)  
**Date:** 2026-07-28  
**Related:** [Decision domain model](./wp-05-decision-domain-model.md), [Availability engine](./wp-05-availability-engine.md), [Implementation plan](./wp-05-implementation-plan.md)

## 1. Purpose

Introduce a **standalone Outcome Validation Engine** inside `parking-service` under
`com.parkio.parking.outcome`.

| Question | Owner |
|----------|-------|
| Can this report be published? | Decision Engine (`PublicationDisposition`) |
| Is the parking place likely still empty? | Availability Engine (`AvailabilityState`) |
| Was the report actually correct after publication? | Outcome Validation Engine (`OutcomeClassification`) |

Outcome validation is **read-only**. It never decides publication, never publishes,
never calculates trust, and never rewrites `DecisionAuditRecord` history.

WP-05.10 delivers the pure domain engine, replay boundary, persistence port, metrics
adapter, and tests. Hot-path orchestration and durable storage are deferred.

## 2. Domain separation

```text
ParkingSpot aggregate + status history (append-only lifecycle facts)
        |
        v
OutcomeEvidence (snapshot: status, counts, confidence, OutcomeTimeline)
        |
        v
OutcomeEvaluationContext (injected Instant + policy version + validation window)
        |
        v
OutcomeValidationEngine -> OutcomeEvaluation (classification, confidence, reasons, age)
```

Do not conflate:

- `com.parkio.parking.decision.outcome.SpotOutcome` — Decision vocabulary (WP-05.2)
- `com.parkio.parking.outcome` — Post-publication reality validation (WP-05.10)

## 3. Outcome classifications

| Classification | Meaning |
|----------------|---------|
| `CONFIRMED_CORRECT` | Strong post-publish evidence the spot was available as reported |
| `LIKELY_CORRECT` | Weaker positive evidence (e.g. expired with a verify, single claim without filled reports) |
| `UNKNOWN` | Unpublished, validation window still open, or insufficient evidence |
| `LIKELY_INCORRECT` | Suspicious status, single filled report, or negative verification |
| `CONFIRMED_INCORRECT` | Rejection, review failure, or terminal filled-report threshold |
| `EXPIRED_WITHOUT_EVIDENCE` | TTL elapsed with no community confirmation |

## 4. Supported evidence (repository-backed)

Signals are normalized from existing parking-service facts only:

| Source | Signal types |
|--------|----------------|
| Publication | `PUBLISHED`, `AI_PUBLISHED`, `MODERATOR_APPROVED` |
| Community verify | `VERIFICATION_*` from `ParkingSpotStatusHistory` reason prefixes |
| Claim / fill | `COMMUNITY_CLAIM` (`CLAIMED`), `VERIFICATION_FILLED` |
| Moderator | `MODERATOR_REJECTED` |
| AI | `AI_REJECTED`, `AI_PENDING_REVIEW` |
| Expiration | `TIME_EXPIRED` (`EXPIRED` history reason only — not inferred from window end) |
| Aggregate counts | `verificationCount`, `filledReportCount` on `ParkingSpot` |

**Extension points (not wired today):**

- Read port for full verification rows (`ParkingSpotVerificationRepository` is write-only)
- Read port for status history (append-only persistence, no query API)
- Appeal workflow, occupancy confirmation APIs, availability history joins

## 5. Timeline model

Outcome depends on time. All evaluation uses injected `Instant`; the engine never calls
`Instant.now()`.

| Concept | Role |
|---------|------|
| `publishedAt` | Activation / first publication instant |
| `firstSignalAt` / `latestSignalAt` | Bounds of observed post-publish activity |
| `validationWindowEnd` | Advertised validity (`expiresAt`) |
| `validationAge` | `evaluatedAt - publishedAt` |
| `validationWindowOpen` | Whether evaluation occurs before window end |

`OutcomeTimelineFactory` maps `ParkingSpotStatusHistory.reason` strings to
`OutcomeSignal` values. Aggregate-only snapshots synthesize verify/fill signals from
counts but do **not** infer expiration until an `EXPIRED` history row exists.

## 6. Policy (`outcome-validation-v1`)

`DefaultOutcomePolicy` + `OutcomePolicyConfig.referenceV1()` implement the reference
rules:

- Unpublished spots 뿯↽ `UNKNOWN` / `NOT_YET_PUBLISHED`
- Open validation window with no post-publish signals 뿯↽ `UNKNOWN` / `VALIDATION_WINDOW_OPEN`
- Claim or multiple available verifications 뿯↽ `CONFIRMED_CORRECT`
- Rejection, review failure, ≥2 filled reports, or negative verify 뿯↽ `CONFIRMED_INCORRECT`
- `EXPIRED` status with zero community evidence 뿯↽ `EXPIRED_WITHOUT_EVIDENCE`
- Single filled report or `SUSPICIOUS` 뿯↽ `LIKELY_INCORRECT`

Unknown policy versions fail via `UnsupportedOutcomePolicyVersionException`.

## 7. Engine architecture

```text
OutcomeValidationEngine
  └── OutcomePolicy (interface)
        └── DefaultOutcomePolicy(OutcomePolicyConfig)
```

Input: `OutcomeEvidence` + `OutcomeEvaluationContext`  
Output: `OutcomeEvaluation` (immutable record)

No Spring, Kafka, or database dependencies inside `com.parkio.parking.outcome`.

## 8. Replay model

`OutcomeSnapshot` captures `(evidence, context, evaluation)` at evaluation time.

`OutcomeReplayer.replay(snapshot)` rebuilds the engine for the snapshot's policy
version and re-evaluates. `OutcomeReplayComparison` asserts parity for calibration
and audit workflows.

Replay never mutates prior snapshots; new evaluations append via `OutcomeHistoryPort`.

## 9. Persistence boundary

`OutcomeHistoryPort` defines append-only outcome history:

- `append(OutcomeSnapshot)`
- `findLatest(UUID parkingSpotId)`
- `findAll(UUID parkingSpotId)`
- `OutcomeHistoryPort.noop()` for default wiring

**Deferred:** JPA table / migration for durable outcome snapshots. Until then, history
is in-memory in tests only.

`DecisionAuditRecord` remains the immutable decision audit trail; outcome history is
separate.

## 10. Observability

`OutcomeValidationMetrics` implements `OutcomeObserverPort` with bounded tags:

- `parkio.parking.outcome.classification` (`classification` enum), one per evaluation
- `parkio.parking.outcome.validation_window` (`open=true`)
- `parkio.parking.outcome.expired_without_evidence`
- `parkio.parking.outcome.processing.duration`

Never spot IDs, user IDs, or exact confidence values in metric tags.

Hot-path orchestration is not wired in WP-05.10; metrics activate when an observer
records evaluations.

## 11. Trust integration (future — WP-05.11)

`OutcomeTrustConsumerPort` is a noop extension point. Trust Engine will consume
validated `OutcomeEvaluation` records; outcome validation must not mutate trust
scores directly.

## 12. Calibration integration (future)

Offline calibration (WP-05.6 / WP-05.15) may join `OutcomeSnapshot` history with
shadow decision audits. Outcome validation does not feed back into `DecisionResult`
or authority selection in WP-05.10.

## 13. Search integration (future)

Search ranking and filters are unchanged. Outcome prepares labeled history for future
quality signals without altering `ParkingSpot.isVisibleForSearch`.

## 14. Backward compatibility

Unchanged in WP-05.10:

- Decision Engine, authority path, shadow/calibration/audit
- Availability Engine
- `ParkingSpot` lifecycle, claim/verify flows, expiration job
- Search, API, Kafka contracts
- Rewards and trust stubs

## 15. Tests

Package tests cover timeline mapping, classification boundaries, clock injection,
determinism, policy config, replay parity, port contract, package independence, and
metrics tagging. Full `:services:parking-service:test` suite must remain green.
