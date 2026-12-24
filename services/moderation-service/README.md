# moderation-service

Content moderation and reporting workflows

- **Package:** `com.parkio.moderation`
- **Default port:** `8087` (override with `SERVER_PORT`)

## Architecture

This service follows clean architecture. Source lives under
`src/main/java/com/parkio/moderation`:

| Layer            | Responsibility                                                        |
|------------------|-----------------------------------------------------------------------|
| `domain`         | Enterprise rules: entities, value objects, domain services, ports.    |
| `application`    | Use cases / orchestration of domain logic.                            |
| `infrastructure` | Adapters: persistence, messaging, external clients, configuration.    |
| `presentation`   | Inbound adapters: REST controllers, request/response models.          |
| `shared`         | Cross-cutting helpers scoped to this service only.                    |

> This service owns its own models. Domain models are **not** shared across services.

## Responsibilities

moderation-service owns **moderation cases, user reports, appeals, violation records
and moderation decisions**. It makes the final call on flagged content (ai-context/02)
but **never mutates** parking, user, gamification or media data directly
(ai-context/03): every outcome is emitted as an event for the owning service to react
to. `user_id` everywhere is the platform-wide authUserId. The automatic photo check
decides about a spot that still waits for it, in parking-service (publish, send to a
person, or refuse a photo that clearly shows no parking place, owner decision D-B4);
this service opens cases from its results and never decides from them.

## API

All endpoints live under `/api/v1/moderation` and require the gateway-injected
`X-User-Id` (fail closed `401` if absent/invalid). Moderator endpoints additionally
require a `MODERATOR` or `ADMIN` entry in the `X-User-Roles` header (comma-separated);
otherwise `403`. **Account-level actions require `ADMIN`** (separation of duties): see
the role matrix below. Authorization is enforced in the controller and re-checked in
the application service (defense in depth, fail closed).

### User-facing

| Method & path | Purpose |
|---------------|---------|
| `POST /reports` | File a report against a target (PARKING_SPOT / USER / MEDIA); description at most 1000 characters. Reporting one's own account or one's own spot is refused (`403 FORBIDDEN`), and a spot parking-service does not know (`404 SPOT_NOT_FOUND`); a spot report `spot_owners` does not know is checked with parking-service's submitter check before the report's transaction, and taken unchecked while parking-service cannot answer (an outage must not lose safety signals; counted in `parkio.moderation.report.unchecked` by failure kind); a second serious report from the same reporter on a target whose case is still open is refused (`409 DUPLICATE_REPORT`). One user files at most 30 reports in 24 hours (D-P6, `parkio.moderation.report-limit.*`); the next is refused with `429 RATE_LIMITED` and `Retry-After` (whole seconds until the oldest counted report leaves the window), before parking-service is asked anything. A spot that ended while published can be reported for 24 hours after it ended (`parkio.moderation.ended-spot-report-window`), later `409 SPOT_REPORT_WINDOW_CLOSED`. A USER or MEDIA target is not looked up in another service: a report naming an unknown id opens a case staff dismiss, and the limit bounds a flood. The answer is the report as `GET /reports/me` shows it, `caseState` included |
| `GET /reports/me` | The caller's newest 100 reports, newest first, each with `caseState`: `null` when the report fed no case, `OPEN` while its case waits or is in review, `CLOSED` once the case is resolved, dismissed or expired; nothing about the outcome, the action or who decided |
| `GET /cases/me` | The newest 50 decisions about the caller: RESOLVED cases about their account, and rejections of spots whose recorded owner they are; each with `appealable`, `appealStatus` and the additive `targetType` (`USER` / `PARKING_SPOT`), `spotId` (null for account cases) and `appealDeadline` (null when the decision cannot be appealed by the caller or the window is `PT0S`). Needs only `X-User-Id` (no role), so the restricted appeal session reaches it |
| `POST /appeals` | Appeal a decision listed there while it is `appealable` (note at most 1000 characters); past the window or not a decision against the caller `409 CASE_NOT_APPEALABLE`. Needs only `X-User-Id` |

### Moderator (`MODERATOR` or `ADMIN`)

| Method & path | Purpose |
|---------------|---------|
| `GET /cases` (optional `?status=`, `?page=`, `?size=`) | List cases, or filter by status (`OPEN`, `IN_REVIEW`, `RESOLVED`, `REJECTED`, `EXPIRED`). Without a status, still-open cases come first, then the rest, newest first. `OPEN` / `IN_REVIEW` without paging return every such case; other lists are paged (page 0-10000, else `400`; size 1-200, default 200) |
| `GET /cases/{caseId}` | A single case; an `EXPIRED` one carries `expiryReason` |
| `GET /cases/{caseId}/reports` (optional `?page=`, `?size=`) | The reports that fed the case, newest first: `id`, `reporterUserId`, `targetType`, `targetId`, `reason`, `description`, `caseId`, `createdAt` and `caseState` as in `GET /reports/me` (page 0-10000, size 1-200, default 200; ties ordered by id); `404 CASE_NOT_FOUND`; a case about the caller's own account (`403 OWN_CASE_DECISION`, except for `SUPER_ADMIN`) or own spot or a photo of it (`403 OWN_SPOT_DECISION`; `503 PARKING_UNAVAILABLE` when parking-service cannot say) is refused. Reporter ids are shown to staff only; `description` is null when the reporter or a USER target was erased |
| `GET /reports` (optional `?withoutCase=true`, `?page=`, `?size=`) | Every report, newest first, or with `withoutCase=true` only those that opened or fed no case (non-serious reasons, reports on a spot whose review ended); reports about the caller's own account (except for `SUPER_ADMIN`), spots moderation knows to be theirs and photos linked to them are left out before paging; a spot or photo report whose owner moderation cannot tell locally is listed with `reporterUserId` and `description` null (except for `SUPER_ADMIN`; `GET /cases/{caseId}/reports` shows it in full once parking-service settles the owner); same fields, paging and `description` rule |
| `GET /cases`, `GET /cases/{caseId}` and every staff answer with a case | A spot case whose spot ended while published (expired, filled, claimed) carries the additive `spotEndedAt` and `spotEndReason` (`EXPIRED`, `FILLED`, `CLAIMED`, or parking-service's expiry reason such as `OWNER_SUSPENDED`); the case stays open and decidable (D-B6). Every case also carries the additive `resolvedBy` (the staff member of the case's decision record; null while nobody decided it, the erased-account sentinel after that staff account's erasure; `assignedModeratorId` too, also for an erasure before D-P7) and `approvalTooLate` (`true` for a spot case approved after the spot's publishable deadline: parking-service ended the spot's review as `STALE_BEFORE_PUBLICATION`, so the approval published nothing) |
| `POST /cases/{caseId}/assign` (optional `?takeOver=true`) | Claim the case (assigns it to the caller, → `IN_REVIEW`); a case another moderator holds, or one another moderator took at the same moment, `409 CASE_ASSIGNED` unless `takeOver=true`; `409 CASE_EXPIRED` for an expired case; a case about the caller's own account (`403 OWN_CASE_DECISION`, except for `SUPER_ADMIN`) or own spot (`403 OWN_SPOT_DECISION`, from `spot_owners` first, then parking-service; when parking-service cannot answer the take goes through) is refused |
| `POST /cases/{caseId}/resolve` | Resolve with a **content** action (`APPROVE`/`REJECT`); `MARK_FILLED` and `MARK_RISKY` are retired and refused for every role (`409 INVALID_CASE_STATE`; stored `MARK_RISKY` decisions still load, are listed and stay appealable); an action that has no effect on the case's target is refused (`409 INVALID_CASE_STATE`: account actions only on USER cases, `REJECT` / `MARK_RISKY` only on spot cases, photo cases only `APPROVE`); a case about the moderator's own account is refused (`403 OWN_CASE_DECISION`, except for `SUPER_ADMIN`, who may still not suspend themselves), and one about a spot they submitted or a photo of it (`403 OWN_SPOT_DECISION`); note at most 1000 characters; a case whose spot's review ended is refused (`409 CASE_EXPIRED`, #814) |
| `POST /spot-reviews/{spotId}/decision` | Decide a spot from the review queue (#808) with `{ "decision": "APPROVE" \| "REJECT", "note"?: string }` (note at most 1000 characters). Resolves the spot's open case when no user report fed it, or else opens and resolves its `AI_UNCERTAIN` review case (a case users reported stays open for staff); `409 INVALID_CASE_STATE` when the spot already has a moderator decision, `409 CASE_EXPIRED` when the spot's review already ended (#814), `403 OWN_SPOT_DECISION` when the moderator submitted the spot, `404 SPOT_NOT_FOUND` when parking-service does not know it |
| `GET /appeals` (optional `?status=`, `?page=`, `?size=`) | Read the appeal queue: OPEN appeals first, then the rest, newest first; with `status` (`OPEN`, `ACCEPTED`, `REJECTED`; anything else `400 MALFORMED_REQUEST`) only the appeals with it, newest first (page 0-10000, size 1-200, default 200); each appeal carries the appealed decision (additive `caseTargetType`, `caseTargetId`, `caseReason`, `caseResolutionAction`, `caseResolvedAt`); `note` is null when the appellant was erased, and `resolverModeratorId` is the erased-account sentinel when that staff account was erased, also before this release (D-P7) |

### Admin only (`ADMIN`)

| Method & path | Purpose |
|---------------|---------|
| `POST /cases/{caseId}/resolve` with `SUSPEND_USER` / `RESTORE_USER` / `REDUCE_TRUST` / `DEDUCT_POINTS` | Account sanctions and trust/score overrides — `403` for `MODERATOR`; a case about an erased account (it names the erased-account sentinel, or an id erasure left in it) is refused (`409 INVALID_CASE_STATE`, D-P7) and can still be dismissed with `APPROVE` |
| `POST /cases/{caseId}/sharer-cases` with `{ "reason": <a reason a report can have> }` | From a case about a spot or a photo of it, whatever its status, open a case about the account that shared the spot (PG-18). `201` with the new USER case and its `Location`, or `200` with the case the account already has open (nothing in it changes); the account is named only there. Every step that succeeds writes a `sharer_case_links` row: both cases, the spot, the reason, who took the step and when. The spot's case is not changed. `409 SPOT_OWNER_UNKNOWN` when moderation does not know who shared the spot (from before V20, erased account, or notes deleted by `SpotNotesRetentionJob`), `409 INVALID_CASE_STATE` for a case about an account, `403 OWN_SPOT_DECISION` for the caller's own spot (`SUPER_ADMIN` too), `404 CASE_NOT_FOUND` |
| `POST /spot-reviews/{spotId}/sharer-cases` with the same body | The same from the review queue; the review keeps waiting for its decision. Also for a spot that has left the queue meanwhile (decided by a colleague, or its time ran out) |
| `GET /cases/{caseId}/sharer-cases` | What ties the two, newest first, each pair of case and spot once: for a USER case the spots that led to it, for a spot or photo case the cases opened about its sharer. `caseId`, `originCaseId` (null from the review queue), `parkingSpotId`, `reason`, `openedBy`, `openedAt`; names no account but the administrator's. `403 OWN_CASE_DECISION` when the case is about the caller (except for `SUPER_ADMIN`) |
| `POST /appeals/{appealId}/resolve` | Accept/reject an appeal. Accepting emits `ModerationDecisionReversed` once (gamification gives back the points and trust the decision took) and, for the suspension in force (D-A5), `UserRestored` with the case id; an admin's own appeal is refused (`403 OWN_CASE_DECISION`, except for `SUPER_ADMIN`) |

> Account state, trust and points are never mutated directly here — these actions emit
> events for auth/user/gamification to react to. The ADMIN gate on `resolveCase` actions
> and `resolveAppeal` is therefore the single chokepoint for all account-level effects.

### Rules

- The reporter / appellant is always the authenticated user.
- **Serious** reasons (`ILLEGAL_OR_RISKY`, `FAKE_PHOTO`, `PRIVATE_PROPERTY`,
  `ABUSE_REPORT`) open a case immediately; repeated serious reports for the same target
  feed the one still-open case (no duplicate cases); reports about one target are serialized
  by a lock, so two at the same moment cannot open two cases or count one reporter twice.
  Non-serious reports open no case (threshold-based opening is backlog); staff list them with
  `GET /reports?withoutCase=true`.
- A report is **unique** per `(reporter, target, reason)` → duplicates return `409`.
- Appeals (owner decisions D-A3, D-A6) are allowed **only** to the person a decision costs
  (`ModerationCase.appellant`): a `SUSPEND_USER`, `DEDUCT_POINTS` or `REDUCE_TRUST` decision on
  a case about their account (admin-panel suspensions included), or a `REJECT` (or stored
  `MARK_RISKY`) of a spot whose recorded owner they are; within `parkio.moderation.appeal.window`
  of the decision (`ModerationCase.isAppealableBy`). Unrelated cases return `404` (no
  information leak), un-resolved cases `409`, a decision in the user's favour, one that cost
  nothing or one past the window `409 CASE_NOT_APPEALABLE`, and a duplicate appeal `409`. The
  same rule sets `appealable` and `appealDeadline` in `GET /cases/me` and `appealable` in the
  `ModerationCaseResolved` event.
- Who pays for a rejected spot (D-B2): a moderator's `REJECT` through a case names the spot's
  owner, from the case or else from `spot_owners`, and stores it on the case; the rejection
  event carries it and gamification charges the owner. A review-queue rejection names nobody.
- `user_violations` is an append-only audit record: nothing reads it to decide or display
  anything (only the erasure rewrites it), so an accepted appeal leaves it as it is.
- `resolve` with `APPROVE` dismisses the case (`REJECTED` status); any other action
  upholds it (`RESOLVED`). Decisions and user violations are **append-only / auditable**.
- `AI_UNCERTAIN` is a case-only reason, for the spot review queue: a report that uses it
  is refused (`403`).
- A spot review decision records what the moderator decided, not its effect. parking-service
  applies it only to a spot still in `PENDING_REVIEW`, and an approval that reaches it at or
  after the spot's `max-publishable-age` fails the spot (`REVIEW_FAILED`) instead of publishing it.
- A queue decision checks again, under the spot's lock, that the spot has no decision yet, so
  two queue decisions, or a queue decision after a case decision, made at the same moment end
  with one recorded. A decision on a case users reported may still follow a queue decision
  (staff can take a published spot down); parking-service applies decisions in the order they
  arrive and ignores a queue decision once the spot has left `PENDING_REVIEW`.
- A moderator never decides on a spot they submitted (owner decision, #808): approving it
  would publish the spot and earn its owner the upload reward. A queue decision, or the
  resolution of a case about a spot, by the moderator who submitted the spot is refused with
  `403 OWN_SPOT_DECISION` before anything is recorded or sent; another moderator decides it.
  A case opened from a community rejection or verification already names the spot's owner;
  for any other spot case and for every queue decision, moderation-service asks
  parking-service (`GET /internal/parking/spots/{spotId}/submitter-check`, which answers yes
  or no and never the owner id). When parking-service cannot answer, the decision is refused
  with `503 PARKING_UNAVAILABLE` rather than recorded unchecked (fail closed); a spot
  parking-service does not know is nobody's. parking-service also ignores a decision whose
  `moderatorUserId` submitted the spot, as a backstop.
- A spot whose review ended in parking-service (`ParkingSpotReviewFailed`, #814) is never
  published, and parking-service ignores any decision about it. Its open case closes as
  `EXPIRED` with parking-service's reason (`expiryReason`), without a decision. Every later
  decision on the spot, approve or reject, from the case list or the queue, is refused with
  `409 CASE_EXPIRED` (owner decision): abuse or illegal content in the photo goes to a separate
  case about the user (`sharer-cases`, above). No new case opens on the spot; a serious report about it is recorded
  without one. A photo's case that reaches the spot later closes there too. The same holds for a spot
  whose photo the automatic check refused (`ParkingSpotRejectionApplied` with `source=AI`, reason
  `AI_REJECTED`) and for one its owner took back before it was published (`ParkingSpotExpired`, reason
  `WITHDRAWN_BY_OWNER`).
- Everything that opens, moves, decides or expires a spot's case first locks the spot's row in
  `spot_moderation_locks` (V18) for the rest of its transaction. So the spot's review failure and
  an AI result, a community signal, a report or a decision about the spot never interleave on
  different listener threads: the one that commits second sees the first, and no case is left
  open on a spot that takes no decision.
- Spots that failed before moderation-service consumed the event are sent again once by
  parking-service (`ReviewFailureReemissionRunner`, see the spot moderation runbook), and their
  cases close through the same handler. `SpotReviewFailureExpiryJob` is a safety net: it closes,
  as `EXPIRED`, the open case of any spot with a recorded failure that is still open. Each spot is
  closed in its own transaction under its lock; one it cannot close is logged with its exception,
  counted in `parkio_moderation_review_failure_expiry_failed_total` and tried again next pass.

## Events (outbox)

Each state change appends to the transactional `outbox_events` table (published
atomically with the change; `ModerationOutboxRelay` publishes it to Kafka). Emitted events:
`ModerationCaseOpenedEvent`, `ModerationCaseResolvedEvent`,
`ParkingSpotRejectedByModeratorEvent` (PARKING_SPOT case resolved with
`REJECT`/`MARK_RISKY`), `ParkingSpotApprovedByModeratorEvent` (PARKING_SPOT case
resolved with `APPROVE`; both carry `fromReviewQueue`, `true` for a spot review queue
decision), `UserSuspendedEvent` / `UserRestoredEvent` (USER case; with the additive `caseReason`,
the case's reason code, never its free text),
`AppealCreatedEvent`, `AppealResolvedEvent`, `ModerationDecisionReversedEvent` (on
`parkio.moderation.action`, keyed by the case id, with the reversed decision's `caseReason` and
`caseResolvedAt`, once per accepted appeal, unless
`parkio.moderation.appeal.reversal-enabled=false`). Accepting an appeal against the
`SUSPEND_USER` case in force (of the account's `SUSPEND_USER` and `RESTORE_USER` cases,
admin-panel suspensions included, the one decided last) also emits `UserRestoredEvent` with
the case id; an older suspension's appeal emits none (D-A5). `AppealResolvedEvent` says which
(`accountRestored`, C3 amendment "Appeal outcome"): `true` exactly when that `UserRestoredEvent`
goes out in the same transaction, from the same check; `false` for an accepted appeal that lifts
nothing and for a rejected one. A `RESTORE_USER` decision emits
`UserRestoredEvent` with the all-zero case id: it lifts the suspension in force whatever
decision set it.

## Rollback

From the release that ships the spot review queue (#808), `moderation_cases.reason` can hold
`AI_UNCERTAIN`. An earlier image does not know that value and cannot load those cases, so its
case list fails. That release adds no migration, so the schema check does not catch this: no
earlier moderation-service image is an acceptable rollback for it. Recover with a forward fix.

The same release asks parking-service's submitter check before every review-queue decision
and before every decision on a spot case that does not carry the owner's id. A
parking-service image without that endpoint answers `404` without `SPOT_NOT_FOUND`, so those
decisions are refused with `503 PARKING_UNAVAILABLE` until parking-service runs a release that
has it: deploy parking-service with or before moderation-service, and do not roll
parking-service back alone past that release.

#821 adds `media_spot_links` (V16) and moves a media case to its spot by updating the case's
`target_type` / `target_id`. An earlier image ignores the table (Flyway ignores applied
migrations it does not know) and loads moved cases as ordinary spot cases, so it is an
acceptable rollback; after it, an upload's result opens a separate `MEDIA` case again.
Pairs from before #821, or from such a rollback, are counted and closed with the spot moderation
runbook's steps ("Photos with two cases from before #821").

#814 adds `spot_review_failures` and `moderation_cases.expiry_reason` (V17) and stores
`EXPIRED` cases. An earlier image ignores the table and the nullable column, but it does not
know the `EXPIRED` status and cannot load those cases, so its case list fails once one exists.
As with `AI_UNCERTAIN`, the schema check does not catch it: no earlier image is an acceptable
rollback for this release. Recover with a forward fix. Its V18 (`spot_moderation_locks`) holds
only spot ids and is ignored by an earlier image.

#841 adds V19 (data only: closes the spot cases earlier erasures left open) and V20
(`spot_owners`), both of which the #814 release reads or ignores, so it is an acceptable
rollback. An instance of an earlier image, during a rollback or a rolling deploy, acknowledges
`ParkingSpotCreated` without keeping the owner and runs erasures that leave their owners' spots
open; the spot moderation runbook ("Rollback", "Rolling deploy of V20") has the check and the
replay for afterwards. An earlier image handles parking-service's `OWNER_ERASED` re-emission as
an ordinary review failure (clock-stamped, linked photo cases left open), so run that re-emission
only once every moderation-service instance runs this release.

The owner-decisions release (2026-12-10) adds V22 (`spot_endings`, spot ids only) and writes
`moderation_cases.owner_user_id` on a moderator's rejection; an earlier image ignores the table
and reads the column as before. It also emits `ModerationDecisionReversed`, which an earlier
image cannot route: drain the outbox before rolling back or accept those rows as dead-lettered.
Earlier images are still unusable because of `AI_UNCERTAIN` / `EXPIRED`: forward fix only.

The same release adds V23 and V24, two indexes built with `lock_timeout` (`idx_moderation_cases_staff_order`
for the staff case list order, `idx_media_spot_links_spot`), which an earlier image does not need and does
not notice. The spot-notes retention job ships in dry run: it only counts until
`PARKIO_MODERATION_SPOT_NOTES_RETENTION_DRY_RUN=false`, and the `spot_owners` rows it then deletes are gone for
good (a rollback cannot bring them back); `spot_endings` rows are never deleted. Erased staff ids shown as the
sentinel, the report limit, the ended-spot report window, `resolvedBy`,
`approvalTooLate`, the appeal `status` filter and `caseReason` are code only; consumers ignore the new field.
Rollback stays forward fix only.

The erasure backfill (`ErasureBackfillJob`, D-P7) adds no migration and ships in dry run: it only counts until
`PARKIO_MODERATION_ERASURE_BACKFILL_DRY_RUN=false`. The report and appeal text it then deletes, and the ids it
replaces, cannot be brought back: forward fix only. An earlier image, even one from before #986, shows the sentinel
where it showed the erased id: the columns have no constraint, and staff views take any well-formed id.

Closing the cases of automatically refused spots adds no migration: `AI_REJECTED` is one more reason in
`spot_review_failures` and `moderation_cases.expiry_reason`. The release before it reads both, so it is an
acceptable rollback; while it runs, a refusal leaves its case open again, which the spot moderation runbook's
steps ("Cases of spots the automatic check refused") close afterwards. The same is true of `WITHDRAWN_BY_OWNER`,
for spots their owners took back before they were published: an earlier release leaves such a case open, and staff
close it.

## Event handling (inbox)

Upstream events (see `docs/architecture/event-contracts.md`) are consumed
**idempotently** via `inbox_events` (dedup by `eventId`). Inbound DTOs are **local
copies** of producers' payloads (contracts are duplicated, never shared):

- `ParkingSpotVerified` with `ILLEGAL_OR_RISKY` → opens a `PARKING_SPOT` case
  without rejecting or penalizing the owner
- Legacy `ParkingSpotRejected` → opens the same case for already-published records
- `MediaRejected` → opens a `MEDIA` case for `IMAGE_SAFETY` (→ `FAKE_PHOTO`) or
  `PARKING_RELEVANCE` (→ `NOT_A_PARKING_SPOT`); other media rejections are ignored
- `AiValidationCompleted`: a meaningful verdict (see `event-contracts.md`) opens one case per
  photo, on the spot (#821). ai-validation reports a spot photo for the upload (no spot id)
  and for the spot; the result that names the spot links the media to it
  (`media_spot_links`) and moves a case the upload's result opened on the media to the spot.
  After a re-share of the photo the link follows the new spot (the one whose review has not
  failed, the newer one, or the one whose creation moderation saw), so a later result for the
  media alone reaches the live spot; the gap is described in `event-contracts.md`.
  Only a media object no result linked to a spot gets a `MEDIA` case, and only for a legal risk:
  the refusal of a photo no spot uses (`FAILED` / `NOT_A_PARKING_SPOT`) opens none.
- `ParkingSpotRejectionApplied` with `source=AI` → the automatic check ended a spot that was still
  waiting for it: records the end (`spot_review_failures`, reason `AI_REJECTED`) and closes the spot's
  open case and its linked photos' open cases as `EXPIRED`, without a decision or an event. It may
  arrive before or after the AI result. No such event follows a refusal of a spot that was published
  already, so that case stays open for staff. `source=MODERATOR` is ignored.
- `ParkingSpotReviewFailed` (#814) → records the failure (`spot_review_failures`, the first
  one kept) and closes the spot's open case as `EXPIRED`; the photo's case still on its media
  moves to the spot and expires with it. No event is emitted. Events from before the release
  that consumes it were acknowledged without effect; parking-service re-emits those failures
  once (spot moderation runbook), and a repeat is ignored like any redelivery. With reason
  `OWNER_ERASED` (#841, parking-service's one-off re-emission for the spots the erasure sentinel
  owns) it closes the spot as the owner's erasure would have (`SpotOwners`: spot recorded as
  ended, its open cases and its linked photos' cases `EXPIRED` at their own last change, no
  clock), which reaches the spots created before V20 that the erasure could not find.
- `ParkingSpotCreated` (#841) → keeps the spot's owner in `spot_owners` (spot id, owner id, the
  event's `occurredAt`; the first row of a spot kept). Used by account erasure, to find the
  owner's spots and close their moderation (PRIV-001), by the own-spot checks, and (owner
  decision D-B2) to name the owner on a moderator's rejection through a case, which is stored on
  the case and is whom the rejection penalises and who may appeal it. It opens no case. The
  erasure deletes the owner's rows. An event whose owner was already erased writes
  no row and closes the spot's moderation the same way (spot moderation runbook, "An erased
  owner's spots").

- `ParkingSpotExpired`, `ParkingSpotMarkedFilled`, `ParkingSpotClaimed` (D-B6) → record that a
  published spot ended (`spot_endings`, the first end kept); the spot's case is **not** closed,
  stays decidable, and shows `spotEndedAt` / `spotEndReason` to staff. `ParkingSpotClaimUndone`
  removes a recorded claim. Review failures, `OWNER_SUSPENDED` included, still close the case as
  `EXPIRED` as described above, and so does a `ParkingSpotExpired` whose `previousStatus` is
  `PENDING_VALIDATION` or `PENDING_REVIEW`: its owner took the spot back before it was published.
- `UserSuspended` on `parkio.moderation.action` (group `parkio.moderation`, D-A6) with
  `origin = ADMIN_PANEL` (auth-service's admin panel) → records a RESOLVED `SUSPEND_USER` case
  about the account with the event's `caseId`, decided by the admin (`moderation_decisions`) at
  the event's `occurredAt`, reason `ABUSE_REPORT`, plus a `user_violations` row; no event. This
  service's own events on that topic carry no origin and are ignored. Idempotent by the inbox and
  the case id; an erased user gets no case.

Handlers open a case only if no active one already exists for the target, and never on a spot
whose review ended.

A record whose handling fails is retried: while the database cannot be reached (a transient data
access, resource or transaction failure anywhere in the cause chain) with a back-off from 1 s doubling
up to 30 s, for up to 5 minutes; any other failure twice, 500 ms apart. Then it goes to
`parkio.dlt.moderation`.

## Backlog (not yet implemented)

- Threshold-based case opening for accumulated non-serious reports.

## Configuration

| Property | Env var | Default | Purpose |
|---|---|---|---|
| `parkio.parking.client.base-url` | `PARKIO_PARKING_SERVICE_URI` | `http://localhost:8083` | parking-service, asked whether a moderator submitted a spot (#808); Compose sets `http://parking-service:8083` |
| `parkio.parking.client.connect-timeout` / `read-timeout` | – | `2s` / `3s` | Bounds of that call; past them the decision is refused (`503 PARKING_UNAVAILABLE`) |
| `parkio.moderation.review-failure-expiry.enabled` | `PARKIO_REVIEW_FAILURE_EXPIRY_ENABLED` | `true` | Runs `SpotReviewFailureExpiryJob`, which closes the open cases of spots whose review failed (#814) |
| `parkio.moderation.review-failure-expiry.fixed-delay-ms` | `PARKIO_REVIEW_FAILURE_EXPIRY_FIXED_DELAY_MS` | `900000` | Pause between its passes (first pass a minute after start) |
| `parkio.moderation.review-failure-expiry.batch-size` | `PARKIO_REVIEW_FAILURE_EXPIRY_BATCH_SIZE` | `200` | Spots closed per pass at most; the rest wait for the next pass |
| `parkio.moderation.appeal.window` | `PARKIO_MODERATION_APPEAL_WINDOW` | `P30D` | How long after a decision it can be appealed; `PT0S` closes new appeals |
| `parkio.moderation.report-limit.max-reports` | `PARKIO_MODERATION_REPORT_LIMIT_MAX_REPORTS` | `30` | Reports one user may file in the window (D-P6); at least 1 |
| `parkio.moderation.report-limit.window` | `PARKIO_MODERATION_REPORT_LIMIT_WINDOW` | `PT24H` | The window of that limit; must be positive |
| `parkio.moderation.ended-spot-report-window` | `PARKIO_MODERATION_ENDED_SPOT_REPORT_WINDOW` | `PT24H` | How long after a spot ended while published it can still be reported; `PT0S` refuses at once |
| `parkio.moderation.spot-notes-retention.enabled` | `PARKIO_MODERATION_SPOT_NOTES_RETENTION_ENABLED` | `true` | Runs `SpotNotesRetentionJob` (D-P1): the `spot_owners` row of a spot gone long ago whose last case closed long ago; `spot_endings` stay (they name no one and keep the ended-spot report window, D-P6) |
| `parkio.moderation.spot-notes-retention.dry-run` | `PARKIO_MODERATION_SPOT_NOTES_RETENTION_DRY_RUN` | `true` | Only counts (gauge `parkio_moderation_spot_notes_retention_dry_run_candidates`, one log line); `false` deletes |
| `parkio.moderation.spot-notes-retention.retention` | `PARKIO_MODERATION_SPOT_NOTES_RETENTION` | `P90D` | How long after the spot's last case closed (and its end) the rows stay; never shorter than the appeal window, and never while a case is open or an appeal waits |
| `parkio.moderation.spot-notes-retention.unended-spot-margin` | `PARKIO_MODERATION_SPOT_NOTES_RETENTION_UNENDED_SPOT_MARGIN` | `P1D` | A spot without a recorded end, review failure or staff rejection counts as gone this long after its owner was noted (ISO-8601, not negative); a spot is visible for minutes |
| `parkio.moderation.spot-notes-retention.batch-size` | `PARKIO_MODERATION_SPOT_NOTES_RETENTION_BATCH_SIZE` | `1000` | Spots per delete batch |
| `parkio.moderation.spot-notes-retention.max-batches-per-run` | `PARKIO_MODERATION_SPOT_NOTES_RETENTION_MAX_BATCHES` | `50` | Batches per run; the rest wait for the next run (every 6 hours, first 5 minutes after start) |
| `parkio.moderation.erasure-backfill.enabled` | `PARKIO_MODERATION_ERASURE_BACKFILL_ENABLED` | `true` | Runs `ErasureBackfillJob` (D-P7 for erasures before it): deletes the report descriptions and appeal notes of erased users (the sentinel, or an id in `erased_user_tombstones`) and puts the sentinel in place of erased ids in `user_reports.reporter_user_id`, `appeals.appeal_user_id`, `appeals.resolver_moderator_id`, `moderation_decisions.moderator_id`, `sharer_case_links.opened_by`, and the USER `target_id`, `owner_user_id` and `assigned_moderator_id` of `moderation_cases` (a changed appeal or case gets a new version); decisions, resolutions and their notes stay. Every 6 hours, first 5 minutes after start; a run after the work is done changes nothing |
| `parkio.moderation.erasure-backfill.dry-run` | `PARKIO_MODERATION_ERASURE_BACKFILL_DRY_RUN` | `true` | Only counts (gauge `parkio_moderation_erasure_backfill_dry_run_candidates`, tag `column`, and one log line); `false` changes the rows, and deleted text cannot be restored |
| `parkio.moderation.erasure-backfill.batch-size` | `PARKIO_MODERATION_ERASURE_BACKFILL_BATCH_SIZE` | `500` | Rows per update batch, each its own transaction (at least 1) |
| `parkio.moderation.erasure-backfill.max-batches-per-run` | `PARKIO_MODERATION_ERASURE_BACKFILL_MAX_BATCHES` | `50` | Batches per run, the columns in order; the rest wait for the next run, and the log line says the run stopped there (at least 1) |
| `parkio.moderation.appeal.reversal-enabled` | `PARKIO_MODERATION_APPEAL_REVERSAL_ENABLED` | `true` | An accepted appeal emits `ModerationDecisionReversed` (refunds); `false` stops it, suspensions are still lifted |

## Run locally

From the repository root:

```bash
./gradlew :services:moderation-service:bootRun
```

## Build & test

```bash
./gradlew :services:moderation-service:build
```

## Docker

```bash
docker build -f services/moderation-service/Dockerfile -t parkio/moderation-service .
docker run -p 8087:8087 parkio/moderation-service
```
