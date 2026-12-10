# gamification-service

Points, badges and leaderboards

- **Package:** `com.parkio.gamification`
- **Default port:** `8085` (override with `SERVER_PORT`)

## Architecture

This service follows clean architecture. Source lives under
`src/main/java/com/parkio/gamification`:

| Layer            | Responsibility                                                        |
|------------------|-----------------------------------------------------------------------|
| `domain`         | Enterprise rules: entities, value objects, domain services, ports.    |
| `application`    | Use cases / orchestration of domain logic.                            |
| `infrastructure` | Adapters: persistence, messaging, external clients, configuration.    |
| `presentation`   | Inbound adapters: REST controllers, request/response models.          |
| `shared`         | Cross-cutting helpers scoped to this service only.                    |

> This service owns its own models. Domain models are **not** shared across services.

## Responsibilities

gamification-service owns **points, level rules, reward/penalty rules, contribution
score and access policy**. It does not own parking lifecycle, user profiles, auth,
media or notifications (ai-context/03). `user_id` everywhere means the platform-wide
**authUserId**.

## API

`/me/*` endpoints read the gateway-injected `X-User-Id` and fail closed (`401`) if
absent/invalid.

| Method & path | Purpose |
|---------------|---------|
| `GET /api/v1/gamification/me/progress` | Total points + current level |
| `GET /api/v1/gamification/me/points` | Total points + recent ledger entries (`refund: true` marks an entry that gives back an earlier one) |
| `GET /api/v1/gamification/me/level` | Current level + points to next level |
| `GET /api/v1/gamification/me/access-policy` | Access policy from the current level rule |
| `GET /api/v1/gamification/levels` | All level definitions |
| `GET /api/v1/gamification/leaderboard?limit=` | Top users by points (limit capped) |

Unknown users get a **default** progress (0 points, level 1) without a row being
written on read.

## Rules as data

Point values and level thresholds are **seeded in Flyway migrations**, not hardcoded:
`level_rules`, `reward_rules`, `penalty_rules`. The handlers select a rule *key*; the
*value* comes from the database (ai-context/02). Seeded rewards: upload owner +5;
verified owner +20 / verifier +5; claimed owner +30 / claimer +10. Seeded penalty:
rejected (illegal/risky) owner −25 (fake/spam penalties seeded but not yet wired).

## Event handling (inbox) and outbox

Inbound parking events are consumed **idempotently** via `inbox_events` (by
`eventId`) and each point change is also idempotent via `point_transactions.idempotency_key`:

- `ParkingSpotCreated` → owner upload reward
- `ParkingSpotVerified` (AVAILABLE) → owner + verifier rewards
- `ParkingSpotClaimed` → owner + claimer rewards
- `ParkingSpotRejectedByModerator` (naming the owner) + `ParkingSpotRejectionApplied`
  (source `MODERATOR`) → owner penalty, once per spot (`spot_rejection_penalties`); a rejection
  confirmed after the published spot ended (`appliedAfterEnd = true`) is charged the same way
- `ModerationDecisionReversed` (an accepted appeal) → gives back, once per case, what the
  decision cost the appellant (see "Refunds and the trust ledger")
- `ParkingSpotClaimUndone` (a mistaken claim taken back) → reverses the latest claim rewards of
  the spot that are not reversed yet: owner and claimer points, owner trust gain

Community `ParkingSpotVerified(result=ILLEGAL_OR_RISKY)` signals are recorded as
processed but award/deduct no points. Legacy `ParkingSpotRejected` events are
ignored. The rejection penalty needs a moderator's decision that names the owner and,
once parking-service is known to publish `ParkingSpotRejectionApplied`, that event too, so
a decision parking-service ignored costs nothing; AI rejections penalise no one. Details
and release order: `docs/architecture/event-contracts.md` (rejection penalty section).
Rows of `spot_rejection_penalties` are deleted after the inbox retention plus
`parkio.gamification.rejection-penalty.retention-margin` (30 + 15 days); decisions still waiting
after `waiting-alert-after` (1h) are the gauge `parkio.gamification.rejection.penalty.waiting.count`
and handled moderator applied events are the counter `parkio.gamification.rejection.applied.moderator`.
Alert `GamificationRejectionPenaltiesWaiting` (parking-service stopped sending the applied event)
fires when waiting decisions keep rising and no moderator applied event was handled for 6h.

Each point change appends to the outbox: `PointsEarned` / `PointsDeducted` and
`UserLevelChanged` (on level change). Nothing read the per-change `contribution_snapshots` row
or the `ContributionScoreUpdated` event, so neither is written any more; the table keeps older
rows until account erasure deletes them. The inbound
event DTOs are **local copies** of parking-service's payloads (contracts are
duplicated, never shared). A Kafka consumer/publisher is not wired yet — handlers are
invoked directly.

## Refunds and the trust ledger

A refund never edits a ledger row. It is a new `point_transactions` row with the source type of
the row it gives back, the opposite direction, the amount that row actually applied (the total
never went below zero, so a penalty may have taken less than its rule) and
`reverses_transaction_id` naming it; a unique index allows one refund per row. Totals, levels
and the points events follow the normal path; the events of a refund carry the causing event's
id (`ModerationDecisionReversed` or `ParkingSpotClaimUndone`) as `relatedEventId`.

Every trust change is recorded in `trust_adjustments` (unique `idempotency_key`, rule key, delta
actually applied after clamping to 0..100, related event, case and spot). The ledger, not the
inbox, makes a redelivered trust change a no-op, also after the inbox row was deleted. A trust
refund gives back the recorded delta, or, for a penalty older than the ledger, the rule's amount;
trust never goes above 100. Points penalties decided on a USER case record `related_case_id`.

What an accepted appeal gives back: a spot rejection (`REJECT`, stored `MARK_RISKY`): the
owner's penalty row of that spot and its trust loss; `DEDUCT_POINTS`: the deduction recorded for
the case (a case decided before `related_case_id` existed gives nothing back); `REDUCE_TRUST`: the
recorded trust loss or the rule's 15; `SUSPEND_USER`: nothing here (auth-service lifts it).
Account erasure deletes a user's `trust_adjustments` rows.

## Backlog (not yet implemented)

- Kafka consumer (parking events) + outbox relay (publish to Kafka).
- Contribution-score **decay** over a rolling window (currently the snapshot tracks
  lifetime points); a scheduled job will recompute it.
- Wiring of the seeded fake/spam penalties to moderation events.

## Run locally

From the repository root:

```bash
./gradlew :services:gamification-service:bootRun
```

## Build & test

```bash
./gradlew :services:gamification-service:build
```

## Docker

```bash
docker build -f services/gamification-service/Dockerfile -t parkio/gamification-service .
docker run -p 8085:8085 parkio/gamification-service
```
