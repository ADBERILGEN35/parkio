# gamification-service

Points, trust, levels and leaderboards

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
rejected (illegal/risky) owner −25; a moderator's `DEDUCT_POINTS` takes the fake (−25) or the spam
(−15) penalty, by the reason of the case.

## Event handling (inbox) and outbox

Inbound parking events are consumed **idempotently** via `inbox_events` (by
`eventId`) and each point change is also idempotent via `point_transactions.idempotency_key`:

- `ParkingSpotActivated` → owner upload reward (`ParkingSpotCreated` pays it only for a spot that is
  already public, which no new spot is)
- `ParkingSpotVerified` (AVAILABLE) → owner + verifier rewards
- `ParkingSpotClaimed` → owner + claimer rewards
- `ParkingSpotRejectedByModerator` (naming the owner) + `ParkingSpotRejectionApplied`
  (source `MODERATOR`) → owner penalty, once per spot (`spot_rejection_penalties`); a rejection
  confirmed after the published spot ended (`appliedAfterEnd = true`) is charged the same way; a
  rejection with `wasPublished = false` (rejected before anyone could see the spot, C17) charges
  nothing but still completes the spot, so a duplicate changes nothing (absent counts as true)
- `ModerationDecisionReversed` (an accepted appeal) → gives back, once per case, what the
  decision cost the appellant (see "Refunds and the trust ledger")
- `ParkingSpotClaimUndone` (a mistaken claim taken back) → reverses the rewards of the named
  claimer's claim only (the claimer's latest unreversed claim reward names the claim event; the
  owner's row and trust gain of that same event): owner and claimer points, owner trust gain

Community `ParkingSpotVerified(result=ILLEGAL_OR_RISKY)` signals are recorded as
processed but award/deduct no points. Legacy `ParkingSpotRejected` events are
ignored. The rejection penalty needs a moderator's decision that names the owner and
parking-service's `ParkingSpotRejectionApplied`, in either order, so a decision
parking-service ignored costs nothing; AI rejections penalise no one. The penalty's events
name the applied rejection (`relatedEventId`) in both orders, which is how
notification-service tells the rejection and its cost in one notice. Details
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
duplicated, never shared). The `*KafkaConsumer` classes call the handlers, and
`GamificationOutboxRelay` publishes the outbox.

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

The order of a change and its reversal does not matter (C16, V21). What a decision cost is taken
from the records and given back exactly. Without a record, a penalty known to be older than the
trust ledger gets the rule's amount back: a spot rejection with a points row but no trust row, or an
account case whose `caseResolvedAt` is before `trust_ledger_start.started_at` (written by V21 in the
same Flyway run as V20; a `DEDUCT_POINTS` also needs `caseReason`, and without the two fields gives
nothing back). Otherwise the penalty was not handled yet: every accepted appeal leaves a row in
`appeal_reversals` (case, appellant, spot), and a penalty handled after it takes nothing (the
owner's rejection penalty of that spot, the case's `DEDUCT_POINTS` or `REDUCE_TRUST`); a
redelivered reversal finds the row and changes nothing. An appeal of a spot rejected without a
charge (C17) is a no-op and leaves no row. An undo that finds no claim reward of the named claimer
leaves a row in `claim_undo_marks` (spot, claimer, owner, claim time); the first claim of that spot
by that claimer that arrives afterwards (claim time within one second; any time when the undo
carries no `claimedAt`) earns nothing and records its event id there, so the mark cancels at most
one claim and its redelivery earns nothing either. Both tables are kept until account
erasure, which deletes the user's rows in them and in `trust_adjustments`.

Every `PointsEarned`, `PointsDeducted` and `TrustScoreUpdated` caused by a refund or an undone
claim carries `refund = true` and the reversal or undo event's id as `relatedEventId`.

Known bound: the total never goes below zero, so the amounts can interleave. An owner at 0 who gets
a claim reward (+30) and then a rejection penalty (-25, total 5) has the undo of the claim take only
the 5 it can; the accepted appeal then gives back the 25 the penalty took, ending at 25 instead of
0. The gain is at most one reward and needs a penalty in between; it is accepted. Likewise a
`DEDUCT_POINTS` older than the ledger is given back by the rule's amount, which can exceed what a
deduction cut short at zero took, by at most that amount, in favour of the user whose appeal was
accepted.

## Backlog (not yet implemented)

- Contribution-score **decay** over a rolling window (today points count for
  a lifetime); a scheduled job would recompute it.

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
