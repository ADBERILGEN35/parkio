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
- The owner can end the spot in every state before the terminal ones, pending included
  (`POST /parking/spots/{id}/withdraw`). It becomes `EXPIRED` with
  `parking_spots.end_reason = 'WITHDRAWN_BY_OWNER'` and a history row of that reason; a photo
  check, an approval or a queue decision that arrives later changes nothing. An open case about
  a spot that was published stays in moderation-service, with `spotEndReason` `WITHDRAWN_BY_OWNER`,
  until staff close it; the case of a spot that was never published closes by itself (next section).
- `REVIEW_FAILED` is the explicit alternative to "pending forever" or "publish stale".
  It is a platform failure, not a contributor penalty — no points are deducted and the
  owner is invited to resubmit.

## Human review: the spot review queue

A spot the AI gate could not decide on (`PENDING_REVIEW`) waits in the spot review queue on
**Admin › Moderation** (#808). parking-service serves the queue
(`GET /api/v1/parking/review-queue`, MODERATOR or ADMIN at the gateway and in the service): the
spots in review that have a photo and can still be published, oldest first, at most 100, each
with its submission time (`createdAt`, the spot's real age) and `publishableUntil`
(`createdAt + max-publishable-age`), and, read with parking-service's clock when the queue is
answered, `approvalTooLate` (an approval would no longer publish the spot, by the rule the
approval applies) and `reviewSecondsLeft` (whole seconds left for a publishing approval, rounded
down; 0 when too late), so a reviewer's wrong clock cannot move the deadline. A moderator opens
the photo through the spot's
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

A spot that already has a decision is refused with 409 `INVALID_CASE_STATE`. A queue decision
checks again under the spot's lock, which every decision on the spot takes, so of two queue
decisions made at the same moment, or a queue decision racing a case decision that commits
first, only one is recorded. A decision on a spot's case from the case list is not refused after
a queue decision: a case users reported stays open so staff can still take a published spot
down. parking-service applies decisions in the order they arrive, so the spot ends in one state,
and the audit shows both.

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
in the photo is handled through a separate case about the user (next section). moderation-service
opens no new case for the spot (a late AI result or a report is recorded without one). A case a moderator
already decided keeps its decision when parking-service then fails the spot as stale. The failure
and an AI result, report or decision about the same spot take the spot's lock in
moderation-service, so they never interleave: no case is left open on a failed spot.

A spot whose photo the automatic check refuses closes the same way: parking-service sets it to
`REJECTED` and publishes `ParkingSpotRejectionApplied` with `source=AI`; moderation-service closes the
spot's and its photo's open cases as `EXPIRED` with reason `AI_REJECTED`. The refusal of a photo no spot
uses opens no case. The refusal of a spot that is already published changes nothing in parking-service,
so its case stays open and staff decide it. A spot its owner takes back while it still waits for its
review closes this way too, with reason `WITHDRAWN_BY_OWNER` (`ParkingSpotExpired` whose
`previousStatus` is a pending one).

### A case about the person who shared a spot

A decision on a spot's case is about the spot. Rejecting a published spot through a case already
costs the person the documented points and trust. To suspend them, or to take more, an administrator
opens a case about them: **Admin › Moderation**, "Open a case about the person", on the case about the
spot or its photo (open or closed) or on the spot in the review queue. The page asks for a reason, and
shows whose account it is only in the new case, which offers the account decisions.

- ADMIN or SUPER_ADMIN only; a MODERATOR sees neither the step nor what it led to.
- An account has at most one open case: when there already is one, the page shows that one, and its
  reason stays.
- Every step is a row of `sharer_case_links` (who, when, why, both cases and the spot). The two
  cases show each other, so an appeal can be traced back to the spot.
- The spot is still decided by itself, and the person is told nothing about the new case before a
  decision in it.
- "It is no longer known who shared this spot" (`409 SPOT_OWNER_UNKNOWN`): the account was deleted,
  the spot is from before moderation V20, or its notes were deleted 90 days after its last case
  closed (D-P1). Nothing brings that back.

**Spots that failed before #814 (once, after deploying it).** Before that release
moderation-service acknowledged `ParkingSpotReviewFailed` without acting on it, so a spot that
failed earlier can still have an open case, and a decision on it is recorded and sent but ignored
by parking-service. parking-service sends those failures again, through its own outbox, so
moderation-service closes the cases the same way it closes new ones. No step reads another
service's database.

What the re-emission sends: one `ParkingSpotReviewFailed` per spot now in `REVIEW_FAILED`, with
the spot's recorded failure (previous status, reason and time from its status history). Each
spot's event has a fixed `eventId`, and a spot whose event is already in the outbox is skipped,
so a second run appends nothing new; moderation-service's inbox and handler ignore a repeat as
well. Left out: spots of erased owners (moderation-service's own erasure closes their cases, and
the runner's own `ERASED_OWNER_SPOTS` mode the ones it could not reach; see
[An erased owner's spots](#an-erased-owners-spots)) and spots
without a `REVIEW_FAILED` status-history row (reported as `withoutHistory`). Only
moderation-service acts on the event; analytics, notification, gamification and ai-validation
ignore it, so owners are not notified again.

1. **Before you start.** Both services run the release that ships #814. moderation-service must
   run it first: an earlier image acknowledges the events without acting on them again, and a
   second run skips a spot whose event is already in parking-service's outbox (while the outbox
   keeps it, 7 days by default).
2. **Count on moderation-service (read-only, prints counts only).**

   ```sql
   -- connected to parkio_moderation
   BEGIN READ ONLY;
   SELECT (SELECT count(*) FROM spot_review_failures)                          AS recorded_failures,
          count(*) FILTER (WHERE c.status IN ('OPEN', 'IN_REVIEW'))            AS still_open,
          count(*) FILTER (WHERE c.status = 'EXPIRED')                          AS expired,
          (SELECT count(*)
             FROM moderation_cases m
             JOIN media_spot_links l ON l.media_id = m.target_id
             JOIN spot_review_failures r ON r.parking_spot_id = l.parking_spot_id
            WHERE m.target_type = 'MEDIA' AND m.status IN ('OPEN', 'IN_REVIEW')) AS still_open_media
   FROM moderation_cases c
   JOIN spot_review_failures f ON f.parking_spot_id = c.target_id
   WHERE c.target_type = 'PARKING_SPOT';
   ROLLBACK;
   ```

   Before the re-emission, `recorded_failures` counts only the failures since the deploy, so the
   spots that failed earlier are not in it yet. `still_open_media` counts open photo cases of a
   failed spot that are still on the media.
3. **Dry run on parking-service.** Start parking-service once with the runner on, as the only
   parking-service, so the stack's scheduled jobs do not run twice (the same one-off runner pattern
   as [legacy-policy-reset.md](legacy-policy-reset.md)). First the shell with the registry sign-in, as in
   [Commands on the production host](../../HOSTED-BETA-RUNBOOK.md#commands-on-the-production-host). The command starts
   with a rehearsal: when that is refused, parking-service keeps running.

   ```bash
   w=scripts/parkio-prod-compose.sh
   $w --dry-run up -d --no-build --no-deps parking-service && $w stop parking-service && $w run --rm --no-deps \
     -e PARKIO_PARKING_REVIEW_FAILURE_REEMISSION_ENABLED=true \
     -e PARKIO_PARKING_REVIEW_FAILURE_REEMISSION_DRY_RUN=true \
     parking-service 2>&1 | tee -ia review-failure-reemission.log
   ```

   Keep the output: `run --rm` removes the container when it stops, so its lines are not in
   `docker logs parkio-parking-service-1` afterwards; `tee -ia` appends every run's output to the
   file (`-i` keeps it writing through Ctrl-C). The file holds spot ids and counts, no user id; keep
   it with the run's evidence. Wait for the line `Review failure re-emission DRY_RUN`, stop the
   container (Ctrl-C), and `scripts/parkio-prod-compose.sh start parking-service`, also when the
   container ended with an error: parking is off until then. A dry run writes nothing. The line reports `scanned` (failed spots of owners not erased), `emitted` (the events
   an execution would append), `alreadyInOutbox`, `withoutHistory`, `noLongerEligible`,
   `erasedOwnerSpots`, `complete`, `startAfter` and `lastSpotId`. One run walks at most
   `..._BATCH_SIZE` × `..._MAX_BATCHES` spots (200 × 50 = 10,000 by default); past that it stops
   with `complete=false`, and the next run goes on with `..._START_AFTER` (step 4).
4. **Execute.** The same, with `PARKIO_PARKING_REVIEW_FAILURE_REEMISSION_DRY_RUN=false`. Each batch
   (`..._BATCH_SIZE`, default 200 spots) is its own transaction; a run stops after `..._MAX_BATCHES`
   (default 50). When the line says `complete=false`, run it again with
   `-e PARKIO_PARKING_REVIEW_FAILURE_REEMISSION_START_AFTER=<the line's lastSpotId>`: it goes on
   after the last spot the previous run reached, until a line says `complete=true`. Without it a
   run starts from the first spot again, and the spots already sent still count towards the cap, so
   past 10,000 spots it would stop at the same place every time. `failed=true` means a batch rolled
   back (the warning before the line names where; `lastSpotId` is the last spot of the last batch
   that committed): fix the cause and run it again with the same `START_AFTER`. A dry run past the
   cap goes on the same way. Stop the container once the line is logged; parking-service relays
   whatever is left in its outbox after it starts again.
5. **Check.** Once parking-service's outbox has sent them (no unpublished
   `ParkingSpotReviewFailed` rows: `SELECT count(*) FROM outbox_events WHERE event_type =
   'ParkingSpotReviewFailed' AND NOT published;` on parkio_parking), repeat step 2:
   `recorded_failures` is now at least the execution's `emitted` (spots that failed after the
   deploy are sent too, and keep the failure already recorded), and `still_open` and
   `still_open_media` must be 0.
   Events moderation-service could not handle land in `parkio.dlt.moderation`.
   `SpotReviewFailureExpiryJob` stays as a safety net: every 15 minutes it closes, as `EXPIRED`,
   the open case of any spot with a recorded failure (at most 200 a pass) and counts the ones it
   could not close in `parkio_moderation_review_failure_expiry_failed_total`.

Decisions made on those spots before #814 stay in the audit as recorded; parking-service ignored
them. A `MEDIA` case opened before #821 for the spot's photo is reached too: the event carries the
spot's `mediaId`, so moderation-service links the photo to the spot and moves that case onto it,
where it closes as `EXPIRED` (or closes on the media when the spot already has a case of its own).

**Spots of erased owners.** The re-emission leaves out `REVIEW_FAILED` spots whose owner was
erased (`erasedOwnerSpots` in its line), as the erasure path sends nothing for them.
moderation-service closes those spots' moderation in its own erasure handling instead (#841),
finding them from the owners it keeps from `ParkingSpotCreated` (V20) and from the owner's own
cases, and V19 closed the cases earlier erasures left with the sentinel owner; both record the
spot with reason `OWNER_ERASED`, so the step 2 count sees them. A spot created before V20 whose
open case carries no owner id is closed by the same runner in its `ERASED_OWNER_SPOTS` mode (it
re-emits every spot the sentinel owns as `OWNER_ERASED`). See
[An erased owner's spots](#an-erased-owners-spots) for those steps.

**Cases of spots the automatic check refused (once, after deploying the release that closes them; again
after a rollback below it).** Earlier releases left the case of such a spot open, although no decision
about it has any effect. moderation-service alone cannot tell it from the case of a published spot, which
must stay, so parking-service's own record is read first. Only spot ids are carried between the databases;
keep them in the session and report counts only. Step 3 writes to the production database: do it only with
the owner's approval.

1. **The open spot cases.** An empty result means there is nothing to do for spots; go to step 5.

   ```sql
   -- connected to parkio_moderation
   BEGIN READ ONLY;
   SELECT string_agg(DISTINCT quote_literal(target_id), ', ') AS spot_ids
   FROM moderation_cases
   WHERE target_type = 'PARKING_SPOT' AND status IN ('OPEN', 'IN_REVIEW');
   ROLLBACK;
   ```

2. **Which of them the automatic check refused.** The result is one line, ready for step 3. `refused` 0
   means none of them. Spots refused before `rejection_source` existed (parking V27) are found by their
   status history. `refused_otherwise` counts open cases of spots that a moderator or the legacy policy
   reset rejected: they are not part of this step, a moderator judges them (a report may have opened or
   joined them), and no decision changes the spot.

   ```sql
   -- connected to parkio_parking
   BEGIN READ ONLY;
   WITH rejected AS (
       SELECT s.id, coalesce(s.rejected_at, s.moderation_decided_at, s.updated_at) AS ended_at,
              coalesce(s.rejection_source = 'AI_POLICY',
                       EXISTS (SELECT 1 FROM parking_spot_status_history h
                               WHERE h.spot_id = s.id AND h.new_status = 'REJECTED'
                                 AND h.reason = 'AI_REJECTED')) AS by_ai
       FROM parking_spots s
       WHERE s.status = 'REJECTED' AND s.id IN (<spot_ids from step 1>)
   )
   SELECT string_agg(format('(%L::uuid, %L::timestamptz)', id, ended_at), ', ')
              FILTER (WHERE by_ai) AS refused_spots,
          count(*) FILTER (WHERE by_ai) AS refused,
          count(*) FILTER (WHERE NOT by_ai) AS refused_otherwise
   FROM rejected;
   ROLLBACK;
   ```

3. **Record them.** psql answers `INSERT 0 <refused>`; the number is lower when some were recorded before.

   ```sql
   -- connected to parkio_moderation
   BEGIN;
   INSERT INTO spot_review_failures (parking_spot_id, reason, failed_at)
   SELECT spot.id, 'AI_REJECTED', spot.ended_at
   FROM (VALUES <refused_spots from step 2>) AS spot (id, ended_at)
   ON CONFLICT (parking_spot_id) DO NOTHING;
   COMMIT;
   ```

   No case is changed by hand: the review-failure expiry job closes them on its next passes (every 15
   minutes, 200 spots a pass), under the spot's lock, as `EXPIRED`.
4. **Check** after 20 minutes: run steps 1 and 2 again; `refused` must be 0.
5. **Photo cases.** Cases an AI result opened on a photo that no spot used (query 1 of the next section,
   "Photos with two cases from before #821") are dismissed by a moderator with **Approve** and the note `No
   spot uses this photo`, after step 2 of that section shows that the photo has no spot. A case that a
   user's report opened (query 1 does not list it) or joined is judged on its merits.

**Photos with two cases from before #821 (once).** Before #821 one AI-rejected spot photo opened two
cases: one on the photo (`MEDIA`) and one on the spot. The re-emission above closes both when the
spot is `REVIEW_FAILED`. A spot the AI rejected is `REJECTED` and is not re-emitted, so its pair
stays open until the steps above close the spot's case and a moderator closes the photo's case. Run this
after the re-emissions, so only what they leave is closed by hand.

How a pair is found: an AI result's case has a severity no other source gives the same reason
(`NOT_A_PARKING_SPOT` is `HIGH`, `ILLEGAL_OR_RISKY` is `MEDIUM` or `LOW`; a media rejection's is
`MEDIUM`, a report's or a community signal's `CRITICAL`). moderation-service did not keep which spot
a photo belonged to before V16 (`media_spot_links`), and its inbox keeps no payloads, so the link
comes from ai-validation-service's own results. Each query is read-only and runs on its own
service's database. Only photo and spot ids are carried between them, never a user id. Keep the ids
in the session and report counts only.

1. **Count the open photo cases an AI result opened.** 0 means there is nothing to do.

   ```sql
   -- connected to parkio_moderation
   BEGIN READ ONLY;
   SELECT count(*) AS open_ai_photo_cases
   FROM moderation_cases
   WHERE target_type = 'MEDIA' AND status IN ('OPEN', 'IN_REVIEW')
     AND (reason, severity) IN (('NOT_A_PARKING_SPOT', 'HIGH'),
                                ('ILLEGAL_OR_RISKY', 'MEDIUM'), ('ILLEGAL_OR_RISKY', 'LOW'));
   ROLLBACK;
   ```

   Otherwise run it again with, in place of its `SELECT count(*)` line,
   `SELECT string_agg(quote_literal(target_id), ', ') AS photo_ids`.
2. **Find those photos' spots.** The result is one line, ready for step 3. An empty result means
   none of the photos belongs to a spot: there is no pair, stop here.

   ```sql
   -- connected to parkio_aivalidation
   BEGIN READ ONLY;
   SELECT string_agg(DISTINCT format('(%L::uuid, %L::uuid)', media_id, parking_spot_id), ', ')
              AS photo_spots
   FROM ai_validation_results
   WHERE parking_spot_id IS NOT NULL AND media_id IN (<photo_ids from step 1>);
   ROLLBACK;
   ```

3. **Count the pairs.**

   ```sql
   -- connected to parkio_moderation
   BEGIN READ ONLY;
   WITH photo_spots (media_id, parking_spot_id) AS (VALUES <photo_spots from step 2>),
   photo_cases AS (
       SELECT m.id,
              EXISTS (SELECT 1 FROM user_reports r WHERE r.case_id = m.id) AS reported,
              -- NULL when no AI result opened a case on the spot for the same reason
              bool_or(s.status IN ('OPEN', 'IN_REVIEW')) AS spot_case_open
       FROM moderation_cases m
       JOIN photo_spots p ON p.media_id = m.target_id
       LEFT JOIN moderation_cases s
              ON s.target_type = 'PARKING_SPOT' AND s.target_id = p.parking_spot_id
             AND s.reason = m.reason AND s.severity <> 'CRITICAL'
       WHERE m.target_type = 'MEDIA' AND m.status IN ('OPEN', 'IN_REVIEW')
         AND (m.reason, m.severity) IN (('NOT_A_PARKING_SPOT', 'HIGH'),
                                        ('ILLEGAL_OR_RISKY', 'MEDIUM'), ('ILLEGAL_OR_RISKY', 'LOW'))
       GROUP BY m.id
   )
   SELECT count(*) FILTER (WHERE spot_case_open)                           AS open_pairs,
          count(*) FILTER (WHERE NOT spot_case_open)                       AS spot_case_closed,
          count(*) FILTER (WHERE spot_case_open IS NOT NULL AND reported)  AS with_user_reports,
          count(*) FILTER (WHERE spot_case_open IS NULL)                   AS no_spot_case
   FROM photo_cases;
   ROLLBACK;
   ```

   `open_pairs` is the number of duplicate pairs. `spot_case_closed` counts photo cases left open
   after the spot's case was closed; they are duplicates too. `with_user_reports` counts the ones
   among both that a user also reported, and `no_spot_case` the photo cases that are the only case
   about their photo: a moderator judges those two groups on their merits, not as duplicates.
4. **Close the photo's case of each duplicate.** For the case ids, run step 3 again with
   `SELECT id FROM photo_cases WHERE spot_case_open IS NOT NULL AND NOT reported;` as its last
   `SELECT`. On **Admin › Moderation**, filter the cases by status (Open, then In review), open the
   ones whose target type is Photo, check the case id in the detail, and resolve each with
   **Approve** and the note `Duplicate of the spot's case (#821)`. Do not close cases with SQL: the
   decision is the audit trail.
5. **Check.** Run step 3 again with the same `photo_spots`: `open_pairs` + `spot_case_closed` must
   equal `with_user_reports` (0 and 0 without reports). Record the counts of both runs on #821.

`APPROVE` dismisses the photo's case (status `REJECTED`) and has no effect outside
moderation-service. It records the decision and sends only `ModerationCaseResolved`, which
gamification-service and notification-service, its only consumers, act on for a `USER` target. No
spot event is sent, so the spot does not change, and the uploader loses no points or trust and is
not notified. Decide the spot's case as usual. If the AI rejected the spot, do not decide its case: neither
decision changes the spot (`REJECTED` is terminal), but a **Reject** would write a decision against the owner
that they can appeal, about a refusal no person made (moderation-service records the owner it knows on the
case, owner decision D-B2). No points or trust are taken, because that also needs parking-service's
confirmation. The steps in "Cases of spots the automatic check refused" above close it without a decision.

**Rollback.** From the release that ships the queue, moderation-service stores `AI_UNCERTAIN`
cases, which an earlier moderation-service image cannot load (its case list fails). That
release adds no migration, so the schema check does not catch it: recovery is a forward fix,
and the release's pin evidence must not name the earlier moderation-service image as its
rollback. The same holds from the release that ships #814: its `EXPIRED` cases cannot be loaded
by an earlier image. Its migration V17 adds a table and a nullable column that an earlier image
ignores, so here too the schema check passes and recovery is a forward fix. V19 (#841) is data
only and writes nothing the #814 release cannot read (`EXPIRED` cases, `spot_review_failures`
rows), and V20 (#841) adds a table (`spot_owners`) an earlier image ignores, so moderation-service
can go back to the #814 release; the cases it closed stay closed. While the earlier image runs it
acknowledges `ParkingSpotCreated` without keeping the owner, so the spots created meanwhile are
like the spots created before V20 (see [An erased owner's spots](#an-erased-owners-spots)), and the
erasures it runs leave their owners' `spot_owners` rows behind and their spots' cases open. After
moving forward again, check `SELECT count(*) FROM spot_owners o JOIN erased_user_tombstones t ON
t.auth_user_id = o.owner_user_id;` (read-only, a count) and, when it is not 0, replay those users'
erasures (a coordinator replay runs the same erase): that closes their spots and deletes the rows.
An erasure of the owner of a spot created meanwhile reaches only the cases that carry the owner's
id; run the `ERASED_OWNER_SPOTS` re-emission again for the rest, through to `complete=true` as in
its steps (spots it already sent are skipped). An earlier moderation-service image handles that re-emission's events as ordinary review
failures, so do not run it while one consumes.

**Rolling deploy of V20.** The same holds while instances of an earlier image and of this release
consume side by side: from the first instance of this release (which applies V20) until the last
earlier one stops. A `ParkingSpotCreated` an earlier instance takes is acknowledged without
keeping the owner, so that spot is like a spot created before V20 (its open case counts in
`unreachable_open_cases` in [An erased owner's spots](#an-erased-owners-spots)); the dropped events
are not replayed, as that would pay the upload reward again. An erasure an earlier instance runs
closes none of the owner's spots and leaves the owner's `spot_owners` rows. Once only this release
runs, use the same check as after a rollback (the `spot_owners` count above) and, when it is not 0,
the same replay. Such an erasure also rewrites the owner's own open spot cases to the sentinel,
which no replay finds again; count them, read-only, with `SELECT count(*) FROM moderation_cases
WHERE target_type = 'PARKING_SPOT' AND status IN ('OPEN', 'IN_REVIEW') AND owner_user_id =
'00000000-0000-4000-8000-000000000001';` (V19 left none, so any are from the window or a
rollback): their spots are the sentinel's in parking-service, so the `ERASED_OWNER_SPOTS`
re-emission, run once only this release consumes, closes them. Hosted beta runs one moderation-service
container, which Compose stops before it starts the new one, so there the window is empty; it
opens only with more than one instance.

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
| An AI result decides only about the photo the spot shows | `AiValidationEventsKafkaConsumer` compares the result's `mediaId` with the spot's photo before it claims the inbox row. A result for another photo is logged, counted (processing outcome `OTHER_PHOTO`) and acknowledged; it is never applied |
| A review-queue decision changes only a spot in review | `ParkingApplicationService.applyModeratorDecision`: a decision with `fromReviewQueue: true` applies only to a `PENDING_REVIEW` spot. Any other spot is left as it is (processing outcome `NOT_IN_REVIEW`, or `UNKNOWN_SPOT` for a spot parking-service does not know), and the record is acknowledged instead of retried into the dead-letter topic |
| A moderator never decides on a spot they submitted | moderation-service `ModerationApplicationService.decideSpotReview` / `resolveCase` refuse it with 403 `OWN_SPOT_DECISION` before anything is recorded (`decideSpotReview` always asks parking-service's internal submitter check; `resolveCase` compares the case's owner id when the case carries one, and asks otherwise; 503 `PARKING_UNAVAILABLE` when that check cannot run). Backstop: `ParkingApplicationService.applyModeratorDecision` ignores and acknowledges a decision whose `moderatorUserId` submitted the spot (processing outcome `OWN_SPOT`), so the spot is not published and no `ParkingSpotActivated` reaches gamification's upload reward |
| An erased owner's spot never stays open without its photo | `AccountErasureHandler` locks the user's spots and ends the open ones before it clears their photos, in the same transaction: pending → `REVIEW_FAILED`, published → `EXPIRED`, history reason `OWNER_ERASED`, version bumped, no event (#816). A spot without a photo loads only in a closed status, so a late verdict about it settles as `REVIEW_ALREADY_FAILED` or `NO_CHANGE`. V44 ended the rows an earlier erasure left open; the expiry job ends a later one once its time is up. See [An erased owner's spots](#an-erased-owners-spots) for what is written |
| An erased owner's spot case does not stay open to take a decision nobody applies | moderation-service `AccountErasureHandler` → `SpotOwners`, in the erasure transaction: the owner's spots (from `spot_owners`, kept from `ParkingSpotCreated`, and from the owner's own cases) are all locked first, in spot-id order; each is recorded in `spot_review_failures` (`OWNER_ERASED`), its open cases (an AI result's, a report's, a community signal's) and its linked photos' cases close as `EXPIRED`, a later decision is refused with 409 `CASE_EXPIRED`, and the owner's `spot_owners` rows are deleted. A `ParkingSpotCreated` arriving after the erasure closes its spot the same way (`ParkingSpotCreatedHandler`). V19 closed the cases of earlier erasures (#841). A spot created before V20 whose case carries no owner id is closed by parking-service's one-off `OWNER_ERASED` re-emission (`ReviewFailureReemissionRunner`, mode `ERASED_OWNER_SPOTS`, off by default), which moderation-service handles with the same `SpotOwners` code (see [An erased owner's spots](#an-erased-owners-spots)) |
| One broken elapsed spot never stops expiry | `ParkingApplicationService.expireElapsedSpots`: each spot runs in its own transaction; one the job cannot load or update is logged (`Spot expiry skipped`), counted and left as it was, and the rest of the batch goes on (#816). Candidates are picked earliest expiry first (`ParkingSpotJpaRepository.findExpiredCandidates`), so a spot that always fails takes a slot of every batch; a full batch of them (`PARKIO_PARKING_EXPIRY_BATCH_SIZE`, 100) stops expiry for every spot behind them. A run goes on batch after batch while spots expire, for at most `PARKIO_PARKING_EXPIRY_MAX_RUN` (30 s) |
| Event-driven architecture preserved | retries and failures are published through the outbox onto `parkio.parking.spot`; no service is called directly for them. Decisions reach parking-service only as events; moderation-service asks parking-service's read-only submitter check (#808) before it records a queue decision, or a decision on a spot case that does not carry the owner's id |

## An erased owner's spots

Account erasure ([PRIV-001](../architecture/priv-001-account-data-erasure.md)) moves every spot
the user owns to the erased-user sentinel and clears its photo, description and address.
parking-service cannot load an open spot without its photo, so erasure first ends the user's open
spots, in the same transaction (#816). It locks all of the user's spots before that, the taken ones
too, so a driver who gives one back at the same moment comes before the deletion or after it:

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

Before erasure locked the taken spots too, it could still leave a published spot open without its photo
when a driver gave that spot back at the same moment. The expiry job ends such a row the same way once
its time is up, and logs `Ended an open spot without a photo` once.

**moderation-service closes the moderation of the erased owner's spots (#841, owner decision
2026-12-06).** parking-service publishes no event for the spots erasure ends, and it does not need
to: moderation-service keeps each spot's owner from `ParkingSpotCreated` (`spot_owners`, V20: spot
id, owner id and the spot's creation time) and closes the owner's spots itself, in its erasure
transaction (`AccountErasureHandler` → `SpotOwners`, the same erase a restore replay runs), before
it rewrites the owner id to the sentinel. It never writes the owner onto a case:
`moderation_cases.owner_user_id` is whom `ParkingSpotRejectedByModerator` names, and gamification
penalises that user.

- The owner's spots are those `spot_owners` names and those of the owner's own open
  `PARKING_SPOT` cases (a community rejection or verification records the owner on its case).
- It takes the lock of every one of those spots (#814), in ascending spot-id order, before it
  writes anything, so it cannot deadlock with a use case that holds one spot's lock.
- It records each spot in `spot_review_failures` with reason `OWNER_ERASED` (a failure already
  recorded is kept), with or without a case. From then on every decision on the spot is refused
  with 409 `CASE_EXPIRED`, from the case list and from the queue, a decision that loaded the spot
  case before the erasure committed included, and no new case opens for it (an AI result or a
  report arriving later opens nothing).
- It closes the spot's open cases as `EXPIRED` with the spot's reason, whoever opened them (an AI
  result, a report, a community signal), and the open `MEDIA` cases of the photos linked to the
  spot (`media_spot_links`) on the media, as #814 does. Nobody decided: no decision is recorded
  and no event is published.
- It deletes the owner's `spot_owners` rows.
- A spot's `ParkingSpotCreated` can arrive after its owner's erasure (events are not ordered across
  topics). moderation-service then finds the owner's tombstone, writes no owner row, and closes the
  spot's moderation the same way (`ParkingSpotCreatedHandler`). The owner fence orders the two: the
  erasure holds it exclusively and the event handler shared, so the erasure either finds the row
  or the handler finds the tombstone.
- The inbox drops a redelivered `ParkingSpotCreated`, and a second one about the same spot keeps
  the first owner row. A redelivered request, a coordinator replay or a restore replay changes
  nothing more; owner rows and open cases a restored backup brought back are closed and deleted
  the same way.

Nothing this writes carries the time of the erasure either; the code that closes the spots has no
clock. A case closes at its own last change (`resolved_at` = `updated_at` =
`GREATEST(opened_at, updated_at)`), the spot's failure is stamped with the latest time moderation
already had for the spot (its creation, or the last change of an open case on it), and a lock row
it has to create gets the earliest. So the closing time the case detail shows is the case's last
change before the erasure, not the moment it closed, and the web says the spot's owner was erased
(it may have been published). V19 closed, the same way, the open spot cases (and their photos'
cases) an earlier erasure left with the sentinel as owner: parking-service had already ended every
open spot of those owners (erasure since #816, V44 before it), so no live spot is behind them.

**A moderator who still has a closed case open.** A decision or an assignment made after the
erasure is refused with 409 `CASE_EXPIRED` and records nothing. One exception: a photo's (`MEDIA`)
case, or an assignment, loaded before the erasure committed takes no spot lock, so it fails on the
case's version instead and gets 409 `CONFLICT` ("modified concurrently; please retry"). Nothing is
recorded or sent either; reloading the case shows it `EXPIRED`, and a retry gets `CASE_EXPIRED`.

**Spots created before V20: closed by a one-off re-emission from parking-service (#841).** A spot
created before V20 has no `spot_owners` row, so the owner's erasure reaches only a case that
carries the owner's id, not one an AI result or a report opened. Such a case stayed open after its
owner's erasure; a decision on it asked parking-service's submitter check, was recorded and sent,
and parking-service ignored it (`REVIEW_ALREADY_FAILED`, or `NOT_IN_REVIEW` from the queue). The
same holds for the spots of an erasure an earlier moderation-service image ran (rolling deploy or
rollback window, above). `ParkingSpotCreated` is not re-emitted to backfill `spot_owners`: it would
pay gamification's upload reward again.

Instead, parking-service re-emits, once, the end of every spot the erasure sentinel owns: the
opt-in `ReviewFailureReemissionRunner` in its own mode, `ERASED_OWNER_SPOTS` (owner decision,
2026-12-06). For each spot it appends one `ParkingSpotReviewFailed` to parking-service's own outbox:

- reason `OWNER_ERASED`; owner field: the sentinel only, never the erased user;
- `occurredAt`: the time the spot's status history records its end: its `OWNER_ERASED` row (written
  one microsecond after the spot's last update, never at the erasure), or, for a spot that had
  already failed, expired, been filled or rejected before its owner was erased, the row that moved
  it into that status. Never the clock and never the erasure time; `previousStatus` is the same
  row's;
- no `mediaId`: the erasure cleared the photo;
- a fixed `eventId` per spot, in its own name namespace (distinct from the #814 re-emission's), so a
  re-run is skipped under the spot's lock and a repeat is dropped by `uq_outbox_events_event_id`
  and by moderation-service's inbox.

Every spot the sentinel owns is closed (erasure leaves none open: pending → `REVIEW_FAILED`,
published → `EXPIRED`, V44 for earlier erasures), so the runner checks each one again under its row
lock (still the sentinel's, still closed), in batches of `..._BATCH_SIZE` (200) spots, each in its
own transaction, and stops after `..._MAX_BATCHES` (50). A run that stops there reports the last
spot it reached (`lastSpotId`), and the next run goes on after it (`..._START_AFTER`). A spot
without such a history row is reported (`withoutHistory`, a WARN line with its spot id in the run's
output) and not sent.

The event is the one moderation-service already consumes for a spot that takes no more decisions,
and it pays nothing: only moderation-service acts on it (notification, analytics, gamification and
ai-validation ignore the event type, and moderation-service never reads its owner field), so
nobody is notified and nobody, the sentinel included, is penalised or rewarded. For reason
`OWNER_ERASED` moderation-service closes the spot exactly as the owner's erasure would have
(`SpotOwners`, the same code): it takes the spot's lock (a lock row it creates gets `occurredAt`),
records the spot as ended with `OWNER_ERASED` (a failure already recorded is kept) at the latest of
`occurredAt` and the last change of an open case on it, closes the spot's open cases, whoever
opened them, and the open cases of the photos linked to it (`media_spot_links`) as `EXPIRED` at
their own last change, and refuses any later decision with 409 `CASE_EXPIRED`. Nothing it writes
takes the clock, so no time of the erasure or of the re-emission is written either (only the inbox
keeps when the event was consumed, as for every event). A spot the owner's erasure already closed
keeps what that erasure wrote. An `OWNER_ERASED` event without `occurredAt` (parking-service never
sends one) is logged and dropped, never closed with the clock.

Still not reached: a photo's case still on the media whose spot-level AI result never arrived, or
arrived before V16 (the erasure and the re-emission find photos through `media_spot_links`, which
that result writes since V16, and the event carries no photo), and a spot reported as
`withoutHistory`. The photo cases from before V16 are closed by the "Photos with two cases from
before #821" steps in [Human review](#human-review-the-spot-review-queue).

**Closing them (once, after deploying #841's re-emission).**

1. **Before you start.** moderation-service runs this release first: an earlier image (#843)
   handles an `OWNER_ERASED` event as an ordinary review failure, which stamps the case with the
   clock and leaves the linked photo cases open, and its inbox then drops the event for good. Then
   parking-service runs it too. Run the re-emission as the only parking-service (as in the #814
   steps above).
2. **Count (read-only, counts only).** On parkio_parking, how many spots the sentinel owns, by
   status:

   ```sql
   -- connected to parkio_parking
   BEGIN READ ONLY;
   SELECT status, count(*) FROM parking_spots
   WHERE owner_user_id = '00000000-0000-4000-8000-000000000001'
   GROUP BY status ORDER BY status;
   ROLLBACK;
   ```

   All of them must be closed statuses (`REVIEW_FAILED`, `EXPIRED`, `FILLED`, `REJECTED`); an open
   one is a bug to report, not to run over. On parkio_moderation, `unreachable_open_cases` below,
   and the two queries after it for the open cases on those spots. One run walks at most
   `..._BATCH_SIZE` × `..._MAX_BATCHES` spots (200 × 50 = 10,000 by default): with a larger total,
   expect `complete=false` and go on with `..._START_AFTER` (steps 3 and 4), or set
   `-e PARKIO_PARKING_REVIEW_FAILURE_REEMISSION_MAX_BATCHES=<total / 200 + 1>` on every run.
3. **Dry run.**

   In the shell of [Commands on the production host](../../HOSTED-BETA-RUNBOOK.md#commands-on-the-production-host), with
   a rehearsal first, as in the #814 steps:

   ```bash
   w=scripts/parkio-prod-compose.sh
   $w --dry-run up -d --no-build --no-deps parking-service && $w stop parking-service && $w run --rm --no-deps \
     -e PARKIO_PARKING_REVIEW_FAILURE_REEMISSION_ENABLED=true \
     -e PARKIO_PARKING_REVIEW_FAILURE_REEMISSION_MODE=ERASED_OWNER_SPOTS \
     -e PARKIO_PARKING_REVIEW_FAILURE_REEMISSION_DRY_RUN=true \
     parking-service 2>&1 | tee -ia erased-owner-reemission.log
   ```

   Keep the output, as in the #814 steps: `run --rm` removes the container, so neither the totals
   line nor the WARN lines naming `withoutHistory` spots are in `docker logs
   parkio-parking-service-1` afterwards. `tee -ia` appends every run's output to the file (spot ids and
   counts, no user id; keep it with the run's evidence). Wait for the line
   `Erased-owner spot re-emission DRY_RUN`, stop the container (Ctrl-C) and
   `scripts/parkio-prod-compose.sh start parking-service`, also after an error. A dry run writes nothing. `scanned` is the
   number of sentinel spots the run walked: the step 2 total when the line says `complete=true`,
   at most the cap otherwise. `emitted` is the events an execution would append, then
   `alreadyInOutbox`, `withoutHistory`, `noLongerEligible`, `complete`, `failed`, `startAfter` and
   `lastSpotId`. With `complete=false`, repeat the dry run with
   `-e PARKIO_PARKING_REVIEW_FAILURE_REEMISSION_START_AFTER=<the line's lastSpotId>` and add up
   the totals until a line says `complete=true`.
4. **Execute.** The same with `PARKIO_PARKING_REVIEW_FAILURE_REEMISSION_DRY_RUN=false` (and no
   `START_AFTER` on the first run). When the line says `complete=false`, run it again with
   `-e PARKIO_PARKING_REVIEW_FAILURE_REEMISSION_START_AFTER=<the line's lastSpotId>`, until a line
   says `complete=true`. Without it a run starts from the first spot again and the spots already
   sent count towards the cap, so past 10,000 spots it would stop at the same place every time.
   `failed=true` means a batch rolled back (the warning before the line names where; `lastSpotId`
   is the last spot of the last batch that committed): fix the cause and run it again with the same
   `START_AFTER`. `grep 'Erased-owner spot re-emission' erased-owner-reemission.log` lists every
   run's totals line and each `withoutHistory` spot.
5. **Verify.** Once parking-service's outbox has sent them (`SELECT count(*) FROM outbox_events
   WHERE event_type = 'ParkingSpotReviewFailed' AND NOT published;` on parkio_parking is 0), run the
   two queries below again: the second must return no rows. Events moderation-service could not
   handle land in `parkio.dlt.moderation`. `unreachable_open_cases` then counts only cases of
   owners who were not erased (and any `withoutHistory` spot's case).

The outbox keeps a sent event for 7 days by default; a run after that appends the spot's event
again with the same `eventId`, and moderation-service's inbox drops it (or, once its own retention
has purged the id, the handler finds the spot already recorded and its cases closed, and changes
nothing).

Count what an erasure could not reach (read-only, moderation database, counts only):

```sql
-- connected to parkio_moderation: open spot cases an owner's erasure cannot reach
BEGIN READ ONLY;
SELECT count(*) AS unreachable_open_cases,
       -- a report and the case it opens share their creation time; a report that only fed
       -- a case an AI result opened has a later one and is not counted
       count(*) FILTER (WHERE EXISTS (SELECT 1 FROM user_reports r
                                      WHERE r.case_id = c.id AND r.created_at = c.opened_at))
           AS opened_by_a_report
FROM moderation_cases c
WHERE c.target_type = 'PARKING_SPOT' AND c.status IN ('OPEN', 'IN_REVIEW')
  AND c.owner_user_id IS NULL
  AND NOT EXISTS (SELECT 1 FROM spot_owners o WHERE o.parking_spot_id = c.target_id)
  AND NOT EXISTS (SELECT 1 FROM spot_review_failures f WHERE f.parking_spot_id = c.target_id);
ROLLBACK;
```

That is an upper bound: most of those spots' owners are not erased. Which cases belong to an
erased owner takes parking-service's spot ids: two read-only queries, each on its own service's
database, carrying spot ids only.

```sql
-- connected to parkio_parking: every spot of an erased owner (the erasure sentinel owns them;
-- all are closed: REVIEW_FAILED, EXPIRED, FILLED or REJECTED)
SELECT id FROM parking_spots
WHERE owner_user_id = '00000000-0000-4000-8000-000000000001';

-- connected to parkio_moderation: their cases that are still open
SELECT id, status, opened_at FROM moderation_cases
WHERE target_type = 'PARKING_SPOT' AND status IN ('OPEN', 'IN_REVIEW')
  AND target_id IN (<the spot ids above>);
```

Before the `ERASED_OWNER_SPOTS` re-emission the second query returns the pre-V20 cases above (or,
for a moment, one whose `ParkingSpotCreated` is still on its way). After it, and once its events are
sent, it must return no rows. A row left is a `withoutHistory` spot's case (its spot id is in the
runner's WARN line): report it with the counts only.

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
| `parkio_parking_expired_before_approved_count_total` | live invariant violations | `ParkioSpotExpiredBeforeApproval`: any rise within an hour pages |
| `parkio_parking_expired_before_approved` | stored rows expired without publication, except those their owner withdrew (`end_reason`; an image from before V66 counts them too) | none: rows from before V16 can keep it above 0. A rise belongs to the counter above |
| `parkio_parking_moderation_overdue_count` | spots still pending more than 5m past `max-publishable-age`, counted from the database whether or not the timeout job runs | `ParkioSpotReviewOverdue`: above 0 for 10m |
| `parkio_parking_moderation_pending_oldest_seconds` | longest-waiting submission | above `max-publishable-age` plus a few job intervals, the timeout job is not running (`ParkioSpotReviewOverdue` alerts on that). Above `review-timeout` is informational: such a spot still waits in the [spot review queue](#human-review-the-spot-review-queue) and can be decided until `max-publishable-age` |
| `parkio_parking_moderation_review_sla_breach_count_total` | human review SLA elapsed while the spot could still be published | sustained non-zero |
| `parkio_parking_moderation_pending_count` | backlog depth | sustained growth |
| `parkio_parking_moderation_queue_latency_seconds` | submission → verdict, tagged by outcome | p95 regression |
| `parkio_parking_moderation_processing_duration_seconds` | verdict handling cost, tagged by outcome | p95 regression |
| `parkio_parking_moderation_retry_count_total` | bounded AI-gate retries, tagged by attempt | sustained non-zero |
| `parkio_parking_moderation_timeout_count_total` | deadlines breached, tagged by status | sustained non-zero |
| `parkio_parking_moderation_timeout_job_skipped_count_total` | spots the timeout job could not load or update; each stays pending and the rest of its batch goes on | any increase: find `Moderation timeout skipped` in the log; `ParkioSpotReviewOverdue` fires once such a spot is past the age |
| `parkio_parking_expiry_job_skipped_count_total` | elapsed spots the expiry job could not load or update; each stays as it was and the rest of its batch goes on. A spot that always fails is skipped, and counted, in every batch, and takes one of its 100 slots each time | any increase: find `Spot expiry skipped` in the log, one line a run for each such spot, with the stack trace in the first of them. Do not edit such rows by hand; open an issue with the cause and counts only, never spot ids |
| `parkio_parking_expiry_overdue_count` | open spots that ended more than 5m ago, counted from the database whether or not the expiry job runs. The map already leaves them out; their `EXPIRED` status, history row and event are late | above 0 for some minutes: the job is off (`PARKIO_PARKING_EXPIRY_ENABLED`), has stopped, is behind, or cannot expire these spots (`Spot expiry skipped` in the log) |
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
docker logs parkio-parking-service-1 2>&1 | grep '<spot-uuid>'

# Everything that failed review in the last deploy
docker logs parkio-parking-service-1 2>&1 | grep 'Moderation failed terminally'

# Spots the timeout job could not process (WARN, with the spot id and the cause)
docker logs parkio-parking-service-1 2>&1 | grep 'Moderation timeout skipped'

# Elapsed spots the expiry job could not process (WARN, with the spot id; the first line of a spot has the cause)
docker logs parkio-parking-service-1 2>&1 | grep 'Spot expiry skipped'

# The re-emission runners (#814, #841) run in a one-off container that is removed at its end, so
# `docker logs` does not have their lines: grep the file the run's output was tee'd into
grep 'Review failure re-emission' review-failure-reemission.log
grep 'Erased-owner spot re-emission' erased-owner-reemission.log

# The invariant alarm — this should return nothing, ever
docker logs parkio-parking-service-1 2>&1 | grep 'Invariant violated'
```

## Validation on a local stack

**Only on a local stack:** the hosted beta is production, and step 1 stops the photo check for everybody. The
commands run in `docker/`. `$API` is `http://localhost:8080`, `$TOKEN` a bearer token of a disposable account.

1. **Stall moderation.** Stop the AI consumer so no verdict can arrive:

   ```bash
   docker compose -f docker-compose.yml -f docker-compose.apps.yml stop ai-validation-service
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
   docker compose -f docker-compose.yml -f docker-compose.apps.yml start ai-validation-service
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
   docker logs -f parkio-parking-service-1 2>&1 | grep -E 'Moderation retry|Moderation review SLA|Moderation failed'
   ```

   Expect two retry lines, then one terminal failure, then `status: "REVIEW_FAILED"`.
   Confirm the apps show "Not reviewed in time" ("Review failed" in an older phone build) rather
   than an indefinite "Under review".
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
   (`parkio_outbox_publish_success_total`, `parkio_outbox_deadlettered_total`).
3. The timeout job will retry overdue spots on its own, and fails any spot that reached
   `max-publishable-age`; nothing needs to be re-driven by hand to prevent indefinite
   pending. After a deploy that includes #807, every spot pending longer than that,
   however old, fails on the first runs, oldest first, one batch per run. A spot the job
   cannot load or update is skipped on every run and stays pending; see
   [ParkioSpotReviewOverdue](alert-response-runbook.md#parkiospotreviewoverdue).
4. Spots already in `REVIEW_FAILED` are terminal by design. They are not resurrected
   automatically — the owner resubmits, which is deliberate: republishing a spot whose
   physical availability is stale would be wrong.
