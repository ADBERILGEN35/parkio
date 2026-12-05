# Spot Moderation Lifecycle Runbook

How a parking spot travels from submission to visibility, what can go wrong, and how to
validate the pipeline on hosted beta.

## The rule this design exists to enforce

**A spot's advertised visibility window is never consumed while it waits on moderation.**

Previously `expires_at` was stamped at creation (`created_at + 10m`) and never recomputed,
so the moderation pipeline spent the user's visibility: a spot approved at T+9m was visible
for one minute, and a spot approved after T+10m was published already expired. Worse, the
lazy-expiry path ran on ordinary reads, so an owner simply opening their own pending spot
expired it — after which the arriving verdict was silently discarded, because the spot was
no longer in a pending status.

**Second rule: never publish an availability report that is already too old to trust.**

Even a correct late approval must not grant a fresh TTL for a stale observation. Approvals
past `max-publishable-age` (default 30 minutes from `created_at`) become `REVIEW_FAILED`
with reason `STALE_BEFORE_PUBLICATION`.

**Third rule: no spot waits longer than that.** A spot still pending (AI gate or human
review) at `max-publishable-age` fails the same way, with the same reason, on the next
timeout-job run: waiting longer could never publish it. This deliberately reverses the
earlier "a review SLA breach never rejects" design (owner decision 2026-12-02, #807), which
let a review wait for months while each breach pushed its deadline 15 minutes further.

## Timeout policy (defaults)

| Window | Env | Default | Purpose |
|---|---|---|---|
| Active / advertised TTL | `PARKIO_SPOT_ACTIVE_DURATION` | `10m` | User-visible lifetime after publication |
| AI validation timeout | `PARKIO_MODERATION_VALIDATION_TIMEOUT` | `2m` | First AI gate budget |
| AI retry backoff | `PARKIO_MODERATION_VALIDATION_RETRY_BACKOFF` | `1m` | Added per retry attempt × attempt number |
| Max AI attempts | `PARKIO_MODERATION_MAX_VALIDATION_ATTEMPTS` | `3` | Then `REVIEW_FAILED` |
| Human review SLA | `PARKIO_MODERATION_REVIEW_TIMEOUT` | `15m` | After AI → `PENDING_REVIEW`; a breach is recorded (metric, log) and re-arms the window, never past the max publishable age |
| Max publishable age | `PARKIO_MODERATION_MAX_PUBLISHABLE_AGE` | `30m` | Hard ceiling from submission; a spot still pending at this age fails as `REVIEW_FAILED` |

Worst-case AI path under defaults: `2m + 3m + 4m + 5m ≈ 14m` (each retry's deadline is the
timeout plus the backoff times the attempt number), under the 30m publishable ceiling. Every
pending deadline is capped at that ceiling. Human review gets 15m after an uncertain AI
result; a breach re-arms the window up to the 30m ceiling, where the spot fails.

These windows are **not** shared with other moderation domains (user reports, media, etc.).

## States

```
                          ┌──────────────► REJECTED (terminal)
                          │
PENDING_VALIDATION ───────┼──────────────► ACTIVE ──► VERIFIED / SUSPICIOUS
   │  (AI gate)           │                  ▲          │
   │                      │   TTL starts ────┘          ▼
   │                      │   here, once,            FILLED / EXPIRED (terminal)
   │                      │   only if still fresh
   ▼                      │
PENDING_REVIEW ───────────┘
   │  (human)
   ▼
REVIEW_FAILED (terminal)
  reasons: MODERATION_RETRIES_EXHAUSTED | STALE_BEFORE_PUBLICATION | OWNER_ERASED
  (older history rows may carry MODERATION_REVIEW_TIMEOUT, which is no longer emitted)
```

- `activated_at` is the publication instant and the TTL start. It is `NULL` while pending
  and is written **exactly once**; that is what makes duplicate approvals idempotent.
- `expires_at` is **NULL while pending** (column is nullable after V16). It is set only at
  publication. Clients must never render a countdown for pending / null expiry.
- AI approval and human moderator approval share the same `publishFromPending` domain path
  — one TTL calculation, one freshness check.
- `REVIEW_FAILED` is the explicit alternative to "pending forever" or "publish stale".
  It is a platform failure, not a contributor penalty — no points are deducted and the
  owner is invited to resubmit.

## Human review: the spot review queue

A spot the AI gate could not decide on (`PENDING_REVIEW`) waits in the spot review queue on
**Admin › Moderation** (#808). parking-service serves the queue
(`GET /api/v1/parking/review-queue`, MODERATOR or ADMIN at the gateway and in the service): the
spots in review that have a photo and can still be published, oldest first, at most 100, each
with its submission time (`createdAt`, the spot's real age) and `publishableUntil`
(`createdAt + max-publishable-age`). A moderator opens the photo through the spot's
`media-access-url` endpoint, which lets moderators in while the spot is pending moderation.

moderation-service records a decision
(`POST /api/v1/moderation/spot-reviews/{spotId}/decision`, `APPROVE` or `REJECT`, with an
optional internal note of at most 1000 characters) like any case resolution: on the spot's open
case if it has one, otherwise on a review case it opens and resolves at once (reason
`AI_UNCERTAIN`, one per spot). The case, its `moderation_decisions` row and the
`ModerationCaseResolved` event are the audit trail; the approved or rejected spot event takes
the decision to parking-service through the outbox, with `fromReviewQueue: true`. The audit
records what the moderator decided, not its effect: a late approval is audited as `APPROVE`
while parking-service fails the spot.

A moderator may not decide on a spot they submitted (owner decision, 2026-12-03): approving
their own spot would publish it and earn them its upload reward. moderation-service refuses
such a decision with 403 `OWN_SPOT_DECISION` before it records anything, from the queue and on
any case about a spot (`POST /api/v1/moderation/cases/{caseId}/resolve`, every action): the
spot's open case stays open, no review case is opened and no event is published. A case that
carries the spot owner's id is checked locally; for the queue and any other spot case,
moderation-service asks parking-service (`GET /internal/parking/spots/{spotId}/submitter-check`,
service to service with the shared `X-Gateway-Auth` secret), which answers yes or no and never
names the owner. When parking-service cannot answer, the decision is refused with 503
`PARKING_UNAVAILABLE`; a spot parking-service does not know (404 `SPOT_NOT_FOUND`) is nobody's.
The queue marks a spot the reading moderator submitted with `submittedByYou: true`, and the web
page shows it with its decision closed and says why. As a backstop, parking-service ignores and
acknowledges a moderator decision whose `moderatorUserId` submitted the spot (processing outcome
`OWN_SPOT`): the spot stays as it is, and no `ParkingSpotActivated` reaches gamification's
upload reward.

A spot that already has a decision is refused with 409 `INVALID_CASE_STATE`. That check is not
atomic: two decisions made at the same moment (two from the queue, or one from the queue and one
on the spot's open case from the case list) can both be recorded. parking-service applies them
in the order they arrive, so the spot still ends in one state, and the audit shows both.

parking-service applies a queue decision only to a spot that is still in `PENDING_REVIEW`. It
ignores, logs and acknowledges a queue decision about a spot in any other state (processing
outcome `NOT_IN_REVIEW`: a queue decision neither publishes a spot still waiting for the AI
check nor takes down a published one) and about a spot it does not know (`UNKNOWN_SPOT`, for
example an erased one), so neither goes to the dead-letter topic. A decision on a case applies
as before.

The queue does not change the time limit (owner decision, 2026-12-03): an approval publishes
only before `max-publishable-age`, checked with parking-service's clock when the approval
arrives, and a spot nobody decides fails at that age as before. The web page closes a row's
decision at `publishableUntil`, checks the time again on every click, and does not promise a
publication: it warns when moderation-service recorded the approval at or after
`publishableUntil`. The note stays with the decision and is not sent to the owner. The review
case carries no owner id, so a rejection from the queue deducts no points.

**Rollback.** From the release that ships the queue, moderation-service stores `AI_UNCERTAIN`
cases, which an earlier moderation-service image cannot load (its case list fails). That
release adds no migration, so the schema check does not catch it: recovery is a forward fix,
and the release's pin evidence must not name the earlier moderation-service image as its
rollback.

**Deploy order.** From the same release, moderation-service asks parking-service before it
records a queue decision, or a decision on a spot case that does not carry the owner's id.
Deploy parking-service with or before moderation-service, and do not roll parking-service back
alone past this release: an earlier parking-service has no submitter check, so moderation-service
refuses those decisions with 503 `PARKING_UNAVAILABLE` until parking-service is back on this
release. Cases about users and media are not affected.

Pipeline bookkeeping the owner cannot see (a recorded review SLA breach, a scheduled AI retry)
does not move the spot's `updated_at`, so an old spot in review never looks new; the web shows a
spot in review with its submission age.

## Guarantees and where they are enforced

| Guarantee | Enforced by |
|---|---|
| Pending spots never expire | `ParkingSpot.markExpired` / `isTimeExpired` refuse pending / null `expiresAt`; expiry batch query filters to `ACTIVE/VERIFIED/SUSPICIOUS`; `expireIfElapsed` skips pending |
| TTL starts exactly once | `ParkingSpot.startLifetime` returns early when `activatedAt != null` |
| Delayed but still-fresh approval grants the full window | `startLifetime` computes `now + activeDuration` when still publishable |
| Approval past max age never publishes | `publishFromPending` → `REVIEW_FAILED` / `STALE_BEFORE_PUBLICATION` |
| Duplicate events change nothing twice | consumer inbox dedupes by `eventId`; domain transitions only fire from pending statuses |
| Stale events cannot overwrite newer state | `isStaleModerationEvent` compares the event's `occurredAt` against `moderation_decided_at` |
| Rejected/expired/failed never become visible | those statuses are terminal; every publish path guards on `status.isPendingModeration()` |
| Moderation never hangs forever | `ModerationTimeoutJob` → bounded retries → `REVIEW_FAILED`; any spot still pending at `max-publishable-age` → `REVIEW_FAILED` / `STALE_BEFORE_PUBLICATION`. The claim query selects by age as well as by deadline, oldest first, with no lower age bound. Each spot runs in its own transaction: one the job cannot load or update is logged, counted and left pending (`ParkioSpotReviewOverdue` reports it), and the rest of the batch goes on |
| A late verdict for a failed review changes nothing | `applyAiValidationResult` / moderator decisions log and ignore it (processing outcome `REVIEW_ALREADY_FAILED`); the consumer's inbox row stays claimed and the record is acknowledged. A verdict racing the job loses on the row's optimistic lock and is ignored on redelivery |
| A review-queue decision changes only a spot in review | `ParkingApplicationService.applyModeratorDecision`: a decision with `fromReviewQueue: true` applies only to a `PENDING_REVIEW` spot. Any other spot is left as it is (processing outcome `NOT_IN_REVIEW`, or `UNKNOWN_SPOT` for a spot parking-service does not know), and the record is acknowledged instead of retried into the dead-letter topic |
| A moderator never decides on a spot they submitted | moderation-service `ModerationApplicationService.decideSpotReview` / `resolveCase` refuse it with 403 `OWN_SPOT_DECISION` before anything is recorded (`decideSpotReview` always asks parking-service's internal submitter check; `resolveCase` compares the case's owner id when the case carries one, and asks otherwise; 503 `PARKING_UNAVAILABLE` when that check cannot run). Backstop: `ParkingApplicationService.applyModeratorDecision` ignores and acknowledges a decision whose `moderatorUserId` submitted the spot (processing outcome `OWN_SPOT`), so the spot is not published and no `ParkingSpotActivated` reaches gamification's upload reward |
| An erased owner's spot never stays open without its photo | `AccountErasureHandler` ends the user's open spots before it clears their photos, in the same transaction: pending → `REVIEW_FAILED`, published → `EXPIRED`, history reason `OWNER_ERASED`, version bumped, no event (#816). A spot without a photo loads only in a closed status, so a late verdict about it settles as `REVIEW_ALREADY_FAILED` or `NO_CHANGE`. V44 ended the rows an earlier erasure left open. See [An erased owner's spots](#an-erased-owners-spots) for what is written and the known gap |
| One broken elapsed spot never stops expiry | `ParkingApplicationService.expireElapsedSpots`: each spot runs in its own transaction; one the job cannot load or update is logged (`Spot expiry skipped`), counted and left as it was, and the rest of the batch goes on (#816). Candidates are picked earliest expiry first (`ParkingSpotJpaRepository.findExpiredCandidates`), so a spot that always fails takes a batch slot on every run; a full batch of them (`PARKIO_PARKING_EXPIRY_BATCH_SIZE`, 100) stops expiry for every spot behind them |
| Event-driven architecture preserved | retries and failures are published through the outbox onto `parkio.parking.spot`; no service is called directly for them. Decisions reach parking-service only as events; moderation-service asks parking-service's read-only submitter check (#808) before it records a queue decision, or a decision on a spot case that does not carry the owner's id |

## An erased owner's spots

Account erasure ([PRIV-001](../architecture/priv-001-account-data-erasure.md)) moves every spot
the user owns to the erased-user sentinel and clears its photo, description and address.
parking-service cannot load an open spot without its photo, so erasure first ends the user's open
spots, in the same transaction (#816):

- A spot waiting on moderation (`PENDING_VALIDATION`, `PENDING_REVIEW`) moves to `REVIEW_FAILED`.
  Its decision watermark (`moderation_decided_at`) becomes at least its last update (a later
  watermark is kept). A verdict still on its way changes nothing: an AI result or a moderator
  decision checks for `REVIEW_FAILED` before it compares the watermark, so it is ignored as
  `REVIEW_ALREADY_FAILED`. The spot leaves the spot review queue, which lists only spots in review.
- A published spot (`ACTIVE`, `VERIFIED`, `SUSPICIOUS`) moves to `EXPIRED`, with `expires_at`
  capped at its last update.
- Each change bumps `version`, so a copy another transaction loaded earlier fails its optimistic
  lock, and writes a history row with reason `OWNER_ERASED`. No event is published, no outcome is
  evaluated and no failure counter is recorded.

Nothing erasure writes carries the time of the erasure. `erased_user_tombstones` keeps the user
id with that time and is never purged, so a spot or history row stamped with it could be joined
back to the user. `updated_at` is left as it was, and the history row is stamped one microsecond
after the spot's last recorded change, so it still sorts last. V44 ended, the same way, the open
spots an erasure left without a photo before this fix.

**Known gap: the moderation case of an erased owner's spot in review stays open.** With #835,
moderation-service closes a spot's open case when it hears `ParkingSpotReviewFailed`, and erasure
publishes no event. A moderator can still decide on that case: moderation-service records the
decision, and parking-service ignores it (processing outcome `REVIEW_ALREADY_FAILED`), so the
spot stays `REVIEW_FAILED` and nothing is published. Closing these cases needs a decision across
services: parking-service publishing `ParkingSpotReviewFailed` with reason `OWNER_ERASED`, or
moderation-service's own erasure handler closing the erased owner's open spot cases.

## V16 migration safety

V16 is additive (new columns + nullable `expires_at` + indexes). It does **not**
auto-rescue historical `EXPIRED` rows that transitioned directly from pending — that
mutation is too easy to get wrong against incomplete history and would risk republishing
stale availability.

**Before deploy**, run the read-only diagnostic:

[`sql/v16-moderation-lifecycle-predeploy-diagnostic.sql`](sql/v16-moderation-lifecycle-predeploy-diagnostic.sql)

**After review**, if fresh incorrectly-expired rows still exist within max-publishable-age,
apply the separately reviewed remediation:

[`sql/v16-moderation-lifecycle-remediation.sql`](sql/v16-moderation-lifecycle-remediation.sql)

## Metrics

All on parking-service `/actuator/prometheus`.

| Metric | Meaning | Alert |
|---|---|---|
| `parkio_parking_expired_before_approved_count_total` | live invariant violations | **any non-zero → page** |
| `parkio_parking_expired_before_approved` | stored rows expired without publication | **any non-zero → page** |
| `parkio_parking_moderation_overdue_count` | spots still pending more than 5m past `max-publishable-age`, counted from the database whether or not the timeout job runs | `ParkioSpotReviewOverdue`: above 0 for 10m |
| `parkio_parking_moderation_pending_oldest_seconds` | longest-waiting submission | above `max-publishable-age` plus a few job intervals, the timeout job is not running (`ParkioSpotReviewOverdue` alerts on that). Above `review-timeout` is informational: such a spot still waits in the [spot review queue](#human-review-the-spot-review-queue) and can be decided until `max-publishable-age` |
| `parkio_parking_moderation_review_sla_breach_count_total` | human review SLA elapsed while the spot could still be published | sustained non-zero |
| `parkio_parking_moderation_pending_count` | backlog depth | sustained growth |
| `parkio_parking_moderation_queue_latency_seconds` | submission → verdict, tagged by outcome | p95 regression |
| `parkio_parking_moderation_processing_duration_seconds` | verdict handling cost, tagged by outcome | p95 regression |
| `parkio_parking_moderation_retry_count_total` | bounded AI-gate retries, tagged by attempt | sustained non-zero |
| `parkio_parking_moderation_timeout_count_total` | deadlines breached, tagged by status | sustained non-zero |
| `parkio_parking_moderation_timeout_job_skipped_count_total` | spots the timeout job could not load or update; each stays pending and the rest of its batch goes on | any increase: find `Moderation timeout skipped` in the log; `ParkioSpotReviewOverdue` fires once such a spot is past the age |
| `parkio_parking_expiry_job_skipped_count_total` | elapsed spots the expiry job could not load or update; each stays as it was and the rest of its batch goes on. A spot that always fails is skipped, and counted, on every run, and takes one of the batch's 100 slots each time | any increase: find `Spot expiry skipped` in the log. Do not edit such rows by hand; open an issue with the cause and counts only, never spot ids |
| `parkio_parking_moderation_failed_count_total` | spots moved to `REVIEW_FAILED`, tagged by `reason` and `path`: `timeout_job` (the timeout job) or `late_verdict` (a verdict after `max-publishable-age`) | `ParkioSpotReviewExpired`: `STALE_BEFORE_PUBLICATION` from `timeout_job` in the last hour |
| `parkio_parking_consumer_dlq_count_total` | records dead-lettered to `parkio.dlt.parking` | any non-zero |

A rising DLQ count is the leading indicator: dead-lettered verdicts leave spots pending,
which the timeout job then picks up as retries and eventually failures.

## Structured logs

Every transition logs one line from `ParkingApplicationService` carrying `spotId`,
`moderationRequestId` (the upstream event id), the `from->to` transition, `reason`,
`attempt`, `queueLatencyMs` and `processingMs`. No secrets or user content are logged.

```bash
# Trace one spot end to end
docker compose logs parking-service | grep '<spot-uuid>'

# Everything that failed review in the last deploy
docker compose logs parking-service | grep 'Moderation failed terminally'

# Spots the timeout job could not process (WARN, with the spot id and the cause)
docker compose logs parking-service | grep 'Moderation timeout skipped'

# Elapsed spots the expiry job could not process (WARN, with the spot id and the cause)
docker compose logs parking-service | grep 'Spot expiry skipped'

# The invariant alarm — this should return nothing, ever
docker compose logs parking-service | grep 'Invariant violated'
```

## Hosted-beta validation

Use a disposable account. `<API>` is `https://<PARKIO_DOMAIN>`, `$TOKEN` a bearer token
for that account.

1. **Stall moderation.** Stop the AI consumer so no verdict can arrive:

   ```bash
   docker compose stop ai-validation-service
   ```

2. **Create a spot** (upload media first, then):

   ```bash
   curl -fsS -X POST "$API/api/v1/parking/spots" \
     -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
     -H "Idempotency-Key: $(uuidgen)" \
     -d '{"mediaId":"<media-uuid>","latitude":41.0082,"longitude":28.9784,
          "suitableVehicleTypes":["SEDAN"],"parkingContext":"STREET_PARKING",
          "legalStatus":"LEGAL"}' | jq '{id, status, expiresAt}'
   ```

   Expect `status: "PENDING_VALIDATION"` and `expiresAt: null`.

3. **Wait past the old 10-minute window (but under 30m), then confirm it did not expire.**
   Poll the owner view — this is the exact path that used to expire the spot:

   ```bash
   curl -fsS "$API/api/v1/parking/my-spots/<spot-id>" \
     -H "Authorization: Bearer $TOKEN" | jq '{status, expiresAt}'
   ```

   Expect `status` still `PENDING_VALIDATION`, `expiresAt` still `null`, and
   `parkio_parking_expired_before_approved_count_total` still `0`.

4. **Approve it** and confirm the TTL starts only now:

   ```bash
   docker compose start ai-validation-service
   # …or, for the human path, resolve the spot's moderation case with APPROVE.
   curl -fsS "$API/api/v1/parking/my-spots/<spot-id>" \
     -H "Authorization: Bearer $TOKEN" | jq '{status, expiresAt}'
   ```

   Expect `status: "ACTIVE"` and `expiresAt ≈ now + PARKIO_SPOT_ACTIVE_DURATION` — a full
   window, measured from approval, for approvals still within max-publishable-age.

5. **Timeout and retry.** On a scratch deployment, set
   `PARKIO_MODERATION_VALIDATION_TIMEOUT=1m`, `PARKIO_MODERATION_MAX_VALIDATION_ATTEMPTS=2`
   and `PARKIO_MODERATION_REVIEW_TIMEOUT=2m`, keep `ai-validation-service` stopped, create a
   spot and watch:

   ```bash
   docker compose logs -f parking-service | grep -E 'Moderation retry|Moderation review SLA|Moderation failed'
   ```

   Expect two retry lines, then one terminal failure, then `status: "REVIEW_FAILED"`.
   Confirm the apps show "Review failed" rather than an indefinite "Under review".
   For the human path, leave a spot in `PENDING_REVIEW`: each breach re-arms the review
   window, so with `PARKIO_MODERATION_REVIEW_TIMEOUT=2m` expect a
   `Moderation review SLA breached` line about every 2 minutes (about 14 in all; the 15m
   default gives one), then a terminal failure with reason `STALE_BEFORE_PUBLICATION` once
   it reaches `max-publishable-age` (30m).

6. **Cleanup.** Delete the disposable account's spots, restore the moderation env values,
   redeploy, and confirm `parkio_parking_moderation_pending_oldest_seconds` returns to
   normal.

## Recovering a stalled pipeline

1. Check `parkio_parking_consumer_dlq_count_total` and redrive per
   [`dlq-redrive-runbook.md`](dlq-redrive-runbook.md).
2. Confirm `ai-validation-service` is healthy and its outbox relay is publishing
   (`parkio_outbox_publish_success`, `parkio_outbox_deadlettered`).
3. The timeout job will retry overdue spots on its own, and fails any spot that reached
   `max-publishable-age`; nothing needs to be re-driven by hand to prevent indefinite
   pending. After a deploy that includes #807, every spot pending longer than that,
   however old, fails on the first runs, oldest first, one batch per run. A spot the job
   cannot load or update is skipped on every run and stays pending; see
   [ParkioSpotReviewOverdue](alert-response-runbook.md#parkiospotreviewoverdue).
4. Spots already in `REVIEW_FAILED` are terminal by design. They are not resurrected
   automatically — the owner resubmits, which is deliberate: republishing a spot whose
   physical availability is stale would be wrong.
