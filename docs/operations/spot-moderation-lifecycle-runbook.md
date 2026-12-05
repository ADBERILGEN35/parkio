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
  reasons: MODERATION_RETRIES_EXHAUSTED | STALE_BEFORE_PUBLICATION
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

When a spot fails its review (`REVIEW_FAILED`), moderation-service consumes
`ParkingSpotReviewFailed` and closes the spot's open case as `EXPIRED` (#814), keeping
parking-service's reason (`expiryReason`, e.g. `STALE_BEFORE_PUBLICATION`). Nobody decided, so
nothing is audited as a decision and no event is sent; the case leaves the open queue and the
web case detail says why it closed. From then on every decision on the spot is refused with 409
`CASE_EXPIRED` (owner decision, 2026-12-05: a late approve and a late reject alike, from the
case list or the queue), because parking-service would ignore it. Abuse or illegal content seen
in the photo is handled through a separate case about the user. moderation-service opens no new
case for the spot (a late AI result or a report is recorded without one). A case a moderator
already decided keeps its decision when parking-service then fails the spot as stale. The failure
and an AI result, report or decision about the same spot take the spot's lock in
moderation-service, so they never interleave: no case is left open on a failed spot.

**Spots that failed before #814 (once, after deploying it).** Before that release
moderation-service acknowledged `ParkingSpotReviewFailed` without acting on it, so a spot that
failed earlier can still have an open case, and a decision on it is recorded and sent but ignored
by parking-service. After the deploy, an operator with database access runs, in one psql session:

1. **Count (read-only, prints counts only).** The parking and moderation databases are separate,
   so psql carries the failed spots in a variable (`\gset`) instead of printing them.

   ```sql
   -- connected to parkio_parking
   BEGIN READ ONLY;
   SELECT count(*) AS review_failed_spots,
          coalesce(string_agg(format('(%L::uuid, %L, %L::timestamptz)', id, reason, failed_at), ','),
                   '(NULL::uuid, NULL::text, NULL::timestamptz)') AS failed_rows
   FROM (
       SELECT DISTINCT ON (s.id) s.id,
              left(coalesce(h.reason, 'UNKNOWN'), 64) AS reason,
              coalesce(h.created_at, s.moderation_decided_at, s.updated_at) AS failed_at
       FROM parking_spots s
       LEFT JOIN parking_spot_status_history h
              ON h.spot_id = s.id AND h.new_status = 'REVIEW_FAILED'
       WHERE s.status = 'REVIEW_FAILED'
       ORDER BY s.id, h.created_at
   ) failed \gset
   ROLLBACK;
   \echo review_failed_spots = :review_failed_spots

   -- \connect to parkio_moderation (its own host and user)
   BEGIN READ ONLY;
   WITH failed(spot_id, reason, failed_at) AS (VALUES :failed_rows)
   SELECT count(*) FILTER (WHERE c.status IN ('OPEN', 'IN_REVIEW'))       AS still_open,
          count(*) FILTER (WHERE c.resolution_action IS NOT NULL
                             AND c.resolved_at > f.failed_at)            AS decided_after_failure,
          count(*) FILTER (WHERE c.status = 'EXPIRED')                     AS expired
   FROM moderation_cases c
   JOIN failed f ON f.spot_id = c.target_id
   WHERE c.target_type = 'PARKING_SPOT';
   ROLLBACK;
   ```

   `still_open` is what the import closes. `decided_after_failure` counts decisions parking-service
   ignored before #814; they stay in the audit as recorded.
2. **Import (owner decision, 2026-12-05).** Still connected to parkio_moderation:

   ```sql
   BEGIN;
   INSERT INTO spot_review_failures (parking_spot_id, reason, failed_at, recorded_at)
   SELECT spot_id, reason, failed_at, now()
   FROM (VALUES :failed_rows) AS failed(spot_id, reason, failed_at)
   WHERE spot_id IS NOT NULL
   ON CONFLICT (parking_spot_id) DO NOTHING;
   COMMIT;
   ```

   It writes only `spot_review_failures`, the same row the event writes, so it is safe to repeat
   and to run while events arrive (a spot keeps its first failure). It carries spot ids, reasons
   and times, no user data. It does not touch the cases.
3. **Close and check.** `SpotReviewFailureExpiryJob` closes the open case of each imported spot as
   `EXPIRED` with the imported reason, without a decision or an event, on its next pass (a minute
   after start, then every 15 minutes; at most 200 spots a pass). Moderators' decisions on those
   spots get 409 `CASE_EXPIRED` from the import on. Repeat the count after a pass: `still_open`
   must be 0.

`MEDIA` cases opened before #821 are not linked to their spot, so neither the count nor the job
sees them. Such a case stays open for a moderator; a decision on a `MEDIA` case reaches no spot.

**Rollback.** From the release that ships the queue, moderation-service stores `AI_UNCERTAIN`
cases, which an earlier moderation-service image cannot load (its case list fails). That
release adds no migration, so the schema check does not catch it: recovery is a forward fix,
and the release's pin evidence must not name the earlier moderation-service image as its
rollback. The same holds from the release that ships #814: its `EXPIRED` cases cannot be loaded
by an earlier image. Its migration V17 adds a table and a nullable column that an earlier image
ignores, so here too the schema check passes and recovery is a forward fix.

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
| Event-driven architecture preserved | retries and failures are published through the outbox onto `parkio.parking.spot`; no service is called directly for them. Decisions reach parking-service only as events; moderation-service asks parking-service's read-only submitter check (#808) before it records a queue decision, or a decision on a spot case that does not carry the owner's id |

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
