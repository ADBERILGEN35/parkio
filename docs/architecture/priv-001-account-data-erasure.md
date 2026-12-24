# PRIV-001 — Account and user-data erasure

Operational privacy workflow for authenticated self-service account deletion.
This document describes **implemented behavior**. It is not a GDPR/KVKK legal
opinion.

Feature flag (default **off**): `parkio.privacy.account-erasure.enabled`
(`PARKIO_ACCOUNT_ERASURE_ENABLED`). Flag off rejects **new** requests with
`ACCOUNT_ERASURE_DISABLED`. In-flight erasures continue via Kafka retries.
Completed erasures are never reversed.

## Lifecycle

`ACTIVE` → `ERASURE_IN_PROGRESS` (login blocked, refresh revoked, session epoch
bumped) → `ERASED` (email replaced with `erased-{uuid}@invalid.localhost`,
password randomized) after **all** participant acks. A deletion that an operator starts for somebody who asks by
e-mail also begins at `PENDING_VERIFICATION`, `SUSPENDED` or `BANNED`.

After the erasure request commits, auth-service also removes the account's login-throttle state from
Redis (failure counters, waits and known-client markers; CL-F15 v2, `docs/architecture/login-throttling.md`),
best effort: the counters expire within 24 h and the markers within 14 days on their own. The request's own
password check runs on that throttle (#563): while Redis is unavailable, `DELETE /api/v1/account` fails closed
(500) before any erasure starts, as login and change-password do. Failed logins and repeated `DELETE` requests
during the pending window can recreate failure counters and waits (at most 24 h); they cannot recreate
known-client markers. Of the marker's four writers (`docs/architecture/login-throttling.md`), a login, a
change-password and a refresh-token rotation are refused for a non-active account before the marker is
written (the erasure request has also revoked the account's refresh tokens), and a password reset is
refused for an account that is being erased; a deletion request never marks a client known.

The count of the mails that went to the address (`auth:mail-count:v1:{kid}:…`, a keyed digest of the address)
is not removed: it ends by itself 24 h after the last of them.

User-visible statuses: `IN_PROGRESS`, `COMPLETE`, `FAILED_RETRYING`.

Coordinator: **auth-service**. It does not write other service databases.

## API

- `DELETE /api/v1/account` — JWT + password confirmation; user id from token only. Answers 202 with the deletion
  state and ends every session of the account. It leaves the browser's refresh cookie in place, as `logout-all`
  does (auth-service README): a web client signs its browser out afterwards with `POST /api/v1/auth/logout`,
  naming the deleted account in `expectedUserId`, so that an account signed in meanwhile keeps its session
- `GET /api/v1/account/deletion-status`
- The last active SUPER_ADMIN is refused (`409 LAST_SUPER_ADMIN`), as for a suspension or a role change
- No endpoint for an administrator. For somebody who asks by e-mail and cannot sign in, an operator runs a one-shot
  command on the host; it starts the same deletion without the password check, needs the same switch and takes the id and the stored address
  ([account-deletion-by-email.md](../operations/account-deletion-by-email.md))
- Gateway route `account-erasure` (`/api/v1/account/**`) is authenticated
- Internal: `POST /internal/erasure/acks`, `POST /internal/erasure/replay`
  (`X-Gateway-Auth`)

## Mobile app

The profile asks `GET /account/deletion-status` and shows "Delete account" as the last row of the account section only
after a 200. With the switch off (403 `ACCOUNT_ERASURE_DISABLED`), or when the request fails, there is no row and no
message; the next visit asks again. So the feature needs no app release to be turned on or off.

The screen (`app/(main)/profile/delete-account.tsx`) says what goes and what stays, then asks for the password. Its texts
are `account-deletion-copy.json` in `@parkio/types`; they follow the policy matrix below, so change them together.
`features/account/deleteAccount.ts` sends the request:

| Answer | App |
|---|---|
| 202, or 403 `ACCOUNT_ERASURE_IN_PROGRESS` | signs this device out by the normal sign-out, then a signed-out page says that the deletion has started |
| 400 `CURRENT_PASSWORD_INCORRECT` (older: 401 `INVALID_CREDENTIALS`) | message at the password field, which is emptied; still signed in |
| 429 | the message and wait of the password change |
| 409 `LAST_SUPER_ADMIN` | the message of the error catalogue; still signed in |
| 5xx, 409 `CONFLICT`, no answer | says that it is not known whether the request arrived; the person can send it again |
| after that, any request of the app finds the session refused | cleans up as after a 202; signed-out page: the deletion has probably started |
| 401 without an earlier unanswered request | an ordinary end of the session |

An answer that arrives after another account has signed in on the device changes nothing.

## Durable command

Outbox event `UserErasureRequested` → Kafka `parkio.privacy.erasure` (14d).
Payload: `eventId`, `erasureRequestId`, `authUserId`, `occurredAt` (no email).
Participants ack over Kafka `UserErasureAcknowledged`, published only from an
outbox row committed with the local erase (U05,
[erasure-ack-outbox-contract.md](erasure-ack-outbox-contract.md)). The
contract's rollout status separates source merge, deployment and production
acceptance. On `api` `89f66ca4` all eight participants are merged and none of
their source acks over HTTP. All eight were deployed on parkio-civo-prod on
2026-10-12 and passed the PRIV-001A production acceptance (see the contract's
rollout status).
Incomplete work stays `FAILED_RETRYING` / `IN_PROGRESS`. Never mark `COMPLETE`
without every participant `SUCCESS` ack.

Participants: `user`, `parking`, `media`, `moderation`, `gamification`,
`notification`, `analytics`, `ai-validation`.

Idempotency: repeat `DELETE` returns existing status; handlers tombstone-first;
acks upsert by `(erasure_request_id, service_name)`.

## Web app

The address for an app store's "delete your account" link is `https://<app host>/delete-account`. Signed out, it leads
through sign-in and back. It is useful only while the switch is on: with the switch off it leads to the profile, so give
it to a store after `PARKIO_ACCOUNT_ERASURE_ENABLED=true`, not before.

The profile page asks `GET /account/deletion-status` on a visit and shows "Delete account" as the last row of the account
card only after a 200. With the switch off (403 `ACCOUNT_ERASURE_DISABLED`), or when the request fails, there is no row
and no message, and the next visit asks again. So one expected 403 per profile visit is normal while the switch is off,
and no web release is needed to turn the feature on or off.

`DeleteAccountPage.tsx` says what goes and what stays, then asks for the password. Its texts are
`account-deletion-copy.json` in `@parkio/types`; they follow the policy matrix below, so change them together.

| Answer | Page |
|---|---|
| 202, or 403 `ACCOUNT_ERASURE_IN_PROGRESS` | signs out as "Sign out of all devices" does; `/deletion-requested` says that the deletion has started |
| 400 `CURRENT_PASSWORD_INCORRECT` (older: 401 `INVALID_CREDENTIALS`) | message at the password field, which is emptied; still signed in |
| 429 | how long to wait, as at a password change |
| 5xx, no answer, 409 `CONFLICT` (another request at that moment) | says that it is not known whether the request arrived; it can be sent again |
| 401 to the first request | an ordinary end of the session: sign-in, then back to the page |

A request without an answer is remembered for as long as the session lasts, on every page. When the server then ends the
session (401 to any request of the app), `/deletion-requested` says that the deletion has probably started, and that a
sign-in which works shows that the account was not deleted. It is forgotten when the session is renewed, because a deletion
revokes the refresh tokens in its own transaction, and when the visitor signs out. A page load forgets it too.

`/deletion-requested` opens over a filled-in share form without asking, and the form's details are not kept in the tab. The
sign-in page after it does not name other reasons for the end of the session.

An answer that arrives after another account has signed in in the browser changes nothing in the page. The refresh cookie
is the server's part: while the 202 clears it, a late one signs the next account out of the browser. The request is sent
without credentials, which prevents that only while the API is on another origin than the app. The release image has the
API on the app's own origin, so the 202 must have stopped clearing the cookie before the switch is turned on.

## Policy matrix (summary)

| Area | Policy |
|------|--------|
| Auth credentials / refresh / reset tokens | Hard delete / revoke; user row retained as ERASED tombstone without recoverable email |
| Admin audit log (`admin_audit_events`) | Retain who did what to which account id, when and with which result. When the erasure completes, the moderation case id and its reason code are cleared from the decisions about the account and from those it made, so the log no longer names the case. 90 days after the deletion was requested, the reason an administrator typed and the other personal parts of the rows about the account are cleared too, in dry run by default (see "Audit rows of deleted accounts" below) |
| User profile, Saved Places, favourites, recents, preferences, vehicle | Hard delete |
| ParkingSession | Hard delete (including active) |
| Community spots | Retain shared fact; `owner_user_id` → sentinel `00000000-0000-4000-8000-000000000001`; photo, description and address cleared. An open spot is ended first: pending → `REVIEW_FAILED`, published → `EXPIRED` (history reason `OWNER_ERASED`), stamped only with times the spot already had, never the erasure time (#816) |
| User-owned media | Delete metadata + object storage |
| Moderation cases | Retain; identities → sentinel. Before that, the moderation of the owner's spots is closed: their open cases, whoever opened them, and their linked photo cases close as `EXPIRED`, reason `OWNER_ERASED`, each spot recorded as ended, stamped only with times moderation already had (a case's own times, the spot's creation), never the erasure time (#841). The spots of erased owners created before moderation V20, which the erasure cannot find, are closed the same way by a one-off operator re-emission from parking-service (`ParkingSpotReviewFailed`, reason `OWNER_ERASED`, owner field the sentinel only, `occurredAt` the end the spot's own status history records, never the clock or the erasure time). The free text the user wrote in reports and appeals is deleted, not only detached; where the user acted as staff (a case decision, an appeal they resolved, a case assigned to them, a case they opened about the person who shared a spot), their id becomes the sentinel and the decision, its time, outcome and note stay (owner decision D-P7). Staff answers never show the text of an erased reporter or appellant, and show a staff id found among the erased accounts as the sentinel, so text and staff ids an erasure before D-P7 left stored stay hidden. `ErasureBackfillJob` deletes that text and replaces those ids with the sentinel at rest (D-P7), with the reporter or appellant id the first erasure handler kept on a row that collided with a sentinel row, and an erased id that a case copy loaded before an erasure wrote back into the case's target, owner or assignee (erasure now gives every case it rewrites a new version, so such a copy fails instead): it finds erased users through `erased_user_tombstones`, so it has no period, and it ships in dry run (counts per column, changes nothing) until `PARKIO_MODERATION_ERASURE_BACKFILL_DRY_RUN=false`. The text it deletes cannot be restored |
| Moderation spot owners (`spot_owners`: spot id → owner id, spot creation time; kept from `ParkingSpotCreated` only so erasure can find the owner's spots) | Hard delete, once the erasure has used them. Not retained with the sentinel: they are a lookup, not audit, and the spots' end is kept in `spot_review_failures` without a user id. A `ParkingSpotCreated` that arrives after the owner's erasure writes no row (#841). The spot-notes retention (`SpotNotesRetentionJob`, D-P1) also deletes a spot's row once the spot and its last case are 90 days gone; it ships in dry run. Once its dry run is off, a later erasure of the owner no longer finds those spots, so a report on such a spot without a recorded end can open a case that carries no owner id (none is stored; parking-service ignores its decision) |
| Gamification progress | Delete / de-identify |
| Notification tokens/prefs | Hard delete |
| Analytics rows with `user_id` | Delete |
| Ranking evaluations | No user id — retain aggregates |
| Gateway waitlist | Email-only, not `authUserId` — out of this workflow. A person leaves it with the link in their mail, or an administrator takes them off ([ADMIN-PANEL.md](../operations/ADMIN-PANEL.md)) |
| SPA telemetry | Designed without user id / coords / facility ids |
| Backups | Not mutated. Local copies are kept 14 days, offsite copies up to about 42 days (deleted at 35 days, recoverable for 7 more; see backup-runbook.md). Ledger `erasure-tombstones.json` in stamp |
| Erasure transport copies (published outbox rows, erasure command and ACK records, dead-lettered records) | Not erased; bounded by transport retention (see "Transport copies" below) |
| Earlier events on the domain topics (for example `parkio.parking.spot`) | Not erased; topic retention 7 or 30 days in source; not covered by B6 (see "Transport copies" below) |

## Per-service handlers

With U05, each participant inserts `erased_user_tombstones` first, then mutates
its own DB, and queues its `SUCCESS` ACK in its outbox in the same transaction;
the relay publishes the ACK after commit. A failure rolls back the erase and the
ACK together, so the consumer retries. Media is the exception. It acks only
after three conditions hold:
- every stored version of the user's objects is confirmed gone;
- its metadata is deleted;
- every object write the user's uploads sent is accounted for.

Its owner write fence refuses uploads and other media writes once the erasure
has started. Each upload's PUT is transmitted at most once. A PUT whose
outcome is unknown keeps the erasure pending until its object is observed, and
no time limit settles it. The contract records the exact guarantee and its
known limitations, including the network-path assumption. Sentinel:
`00000000-0000-4000-8000-000000000001`.

**Known defect (U05), fixed in source:** before U05 each participant sent
`POST /internal/erasure/acks` inside the erase transaction, so a rollback or
commit failure after that call left auth with a false `SUCCESS`. All eight
participants' fixes are merged on `api` `89f66ca4` (see the contract's rollout
status). A service still running an image built from earlier source keeps the
defect until it is redeployed. All eight fixed images were deployed on
parkio-civo-prod on 2026-10-12 and passed the PRIV-001A production acceptance
(see the contract's rollout status).

Each erase targets every copy of the user id in the participant's product tables:
- Parking shadow ledger rows (trust, fraud, pending reward), the trust snapshot and
  their calibration copies are deleted, not rewritten to the sentinel (owner
  decision D-C1); parking V50 deletes the rows earlier erasures had rewritten,
  and each parking shadow job run deletes those an older image writes after a
  rollback, before it claims anything.
- Sentinel rewrites never skip rows: moderation V14 exempts the sentinel from
  reporter and appellant uniqueness.

Some copies still remain after `SUCCESS`:
- the tombstone;
- the ACK row and earlier event copies in the outbox and on Kafka, until the
  existing transport retention removes them;
- sentinel-rewritten shared facts, which no longer hold the user id.

The contract's "What remains after SUCCESS" lists them and how each IT checks
them.

`ErasedPersonColumnsPostgresIT` in each participant and in auth-service watches
the columns that a later migration adds. It writes the account into every column
whose name says that it holds a person (`…user_id`, `…_by`, `email`, `reviewer`),
runs the erasure and lists the columns that still have the account
(`PersonColumns` in the test fixtures of `platform/parkio-platform`). A new one
makes it red, until the erasure reaches the column or the test and this document
say why it stays. A person under another kind of name is not found this way, for
example the `target_id` of a moderation case; the other erasure ITs check those
that exist.

| Service | Group | Local action |
|---------|-------|----------------|
| user | `parkio.user.erasure` | Hard-delete profile, places, favourites, recents, prefs, vehicle, trust projection |
| parking | `parkio.parking.erasure` | Hard-delete sessions, search/view logs, verifications, idempotency rows; open spots ended first (pending → `REVIEW_FAILED`, published → `EXPIRED`, history reason `OWNER_ERASED`, no event, no erasure time written, #816); spots retained with sentinel owner and `media_id` null; trust/fraud/reward shadow rows, trust snapshot and calibration copies deleted (D-C1), and outcomes of the sentinel's spots never claimed by those jobs again |
| media | `parkio.media.erasure` | One transaction hides (soft-deletes) the user's media and opens a durable erasure job. Then, outside it: remove every stored version and delete marker of each object a row names (the photo and its small copy), confirm with a fresh listing, and delete that media row and its validation results; empty the `media/<userId>/` key namespace of earlier versions; do the same for every recorded object write; ack and drop the job only when nothing is left. Retried with backoff; an object that cannot be confirmed gone (object lock, another bucket) keeps it pending |
| moderation | `parkio.moderation.erasure` | Retain cases/reports/appeals/violations; rewrite reporter/owner/target-USER ids to sentinel. Before that, the owner's spots (from `spot_owners` and the owner's own cases) are all locked, recorded in `spot_review_failures` (`OWNER_ERASED`) and their open cases closed as `EXPIRED`, no event, no erasure time written; then the owner's `spot_owners` rows are deleted (#841). A spot created before moderation V20 whose case carries no owner id is closed afterwards, the same way, by parking-service's one-off `OWNER_ERASED` re-emission for the sentinel's spots (operator-run, spot moderation lifecycle runbook; it carries no user id and no erasure time). The user's report and appeal text is deleted first; where the user decided as staff, `moderation_decisions.moderator_id`, `appeals.resolver_moderator_id`, `moderation_cases.assigned_moderator_id` and `sharer_case_links.opened_by` become the sentinel, and the decisions stay (D-P7). Each case or appeal row it rewrites gets a new version, so a copy loaded before the erasure fails instead of writing the id back into a case or resolving an appeal whose events would name the user. What erasures before D-P7 left (that text, and erased ids in `user_reports.reporter_user_id`, `appeals.appeal_user_id`, `appeals.resolver_moderator_id`, `moderation_decisions.moderator_id`, `sharer_case_links.opened_by`, and the USER `target_id`, `owner_user_id` and `assigned_moderator_id` of `moderation_cases`) is cleaned by `ErasureBackfillJob`, in dry run by default |
| gamification | `parkio.gamification.erasure` | Delete progress/trust/contribution snapshots; anonymize `point_transactions` |
| notification | `parkio.notification.erasure` | Delete tokens, prefs, notifications, delivery attempts |
| analytics | `parkio.analytics.erasure` | Delete `analytics_events` and `user_analytics_snapshots`; daily/parking aggregates untouched |
| ai-validation | `parkio.ai-validation.erasure` | `requested_by_user_id` → sentinel |

Left unchanged (no account user id): ranking evaluation tables, analytics daily/parking snapshots, AI findings without requester id.

Also left unchanged: the reviewer columns of the municipal registry in parking-service (`municipal_link_review_audit.reviewer`, `municipal_link_candidates.reviewed_by`, `municipal_facility_aliases.created_by`, `municipal_link_candidate_generation_runs.operator_user_id`). They hold the account id of the administrator who reviewed a car park record; the reasons beside them are about car parks, not about people. The review and generation endpoints are off by default.

`waitlist_admin_actions.actor_user_id` in gateway-service stays too: the account id of the administrator who took an entry off the waiting list, kept as the actor of an `admin_audit_events` row is. The row holds the entry's id, no address and no name.

## Audit rows of deleted accounts

This is a project decision (2026-12-23), not a legal opinion.

**Rule.** A row of `admin_audit_events` about an erased account loses its personal parts 90 days after the deletion was requested, or 90 days after the row was written when that is later (a refused action on a deleted account is recorded too). The row itself stays, because it is the only proof of what an administrator did.

| Column | After the period |
|--------|------------------|
| `occurred_at`, `actor_user_id`, `actor_roles`, `action_type`, `target_resource_type`, `target_resource_id`, `result` | stay: who did what to which account id, when and with which result |
| `reason` (free text an administrator typed, or the reason code of a moderation case) | cleared |
| `correlation_id`, `trace_id` | cleared; the request logs they point to are kept for 7 days by default |
| `metadata_json` | keeps `role`, `revokedCount`, `errorCode` and `origin`, only as codes and numbers; everything else is cleared: `sessionId`, `caseId`, `caseReason`, the e-mail address in a bootstrap row, unknown or unreadable content |

**Why 90 days.** It is the period the project already uses for moderation's notes about ended spots, for notifications and for photo check results. It leaves time to look into a complaint about an administrator, and it is longer than the 30-day appeal window. A shorter period than those 30 days is refused at start. Backups still hold the cleared text until they expire themselves, up to about 42 days later. The account id can stay: auth-service keeps the same id in `erased_user_tombstones` and on the emptied account row for good, so that a restored backup cannot bring the account back, and nothing beside it says who the person was.

**What is left alone.** A refused action on an account id that does not exist: the id belongs to nobody, so the row stays as it is, with its reason. Rows about an account that is not `ERASED` or has no tombstone: living accounts, a deletion still in progress, an account a restored backup brought back until it is erased again (its first deletion time then counts). Rows an erased administrator wrote about another account belong to that account; the administrator's id stays, without a name or address behind it.

**How.** `ErasedAccountAuditRetentionJob` in auth-service, in the shape of the other clean-up jobs: `PARKIO_AUTH_ERASED_ACCOUNT_AUDIT_RETENTION_ENABLED` (true), `_DRY_RUN` (true), `PARKIO_AUTH_ERASED_ACCOUNT_AUDIT_RETENTION` (`P90D`) and `_BATCH_SIZE` (1000 rows per hourly run). In dry run it only counts. The operator's steps are in [ADMIN-PANEL.md](../operations/ADMIN-PANEL.md), "Clearing audit rows about deleted accounts". For the rows about an account, it also covers what erasures completed before auth-service cleared case ids left behind; the decisions such an account made about others keep their case id.

**Other services.** The reason typed in the admin panel is stored only in auth-service; the events it publishes do not carry it. Notes that staff wrote on moderation cases and appeals stay without a period, on rows that no longer name the user (D-P7). `outbox_recovery_audit` in the nine services holds an operator's name and reason about a stuck event, not about an account.

**For a lawyer to confirm:**
- 90 days for the typed reason: long enough to answer a complaint or claim, and not longer than needed;
- backups holding the cleared text for up to about 42 more days;
- the rest of the row, with the account id, staying without a time limit;
- the id of an administrator who deleted their own account staying on the rows they wrote;
- who decides that rows are held longer while a complaint or claim is open;
- staff notes on moderation cases and appeals staying without a period (D-P7);
- whether the privacy text has to name this log and its period.

## Transport copies

Owner decision B6 (2026-10-03) accepts the source-policy bounds below for the erasure transport
copies that remain after `SUCCESS`:
- the published outbox rows, which include the ACK row and earlier event rows;
- the erasure command and ACK records on `parkio.privacy.erasure`;
- dead-lettered records.

This is a privacy-owner decision about the documented source configuration. It is not a legal
approval, and it does not state that the live broker was checked.

| Copy | Where | Bound set in source |
|------|-------|---------------------|
| Published outbox rows (the ACK row, earlier event copies) | `outbox_events` in all nine services | `RetentionCleanupJob` deletes published rows after `PARKIO_OUTBOX_RETENTION`, default `P7D`. The job is on by default (`PARKIO_OUTBOX_RETENTION_ENABLED`). |
| Erasure requests and ACKs | Kafka topic `parkio.privacy.erasure` | `retention.ms` 14 days, set when auth-service creates the topic |
| Dead-lettered records | Kafka DLT topics `parkio.dlt.<service>` (auth, user, parking, gamification, moderation, notification, analytics, aivalidation) | `retention.ms` 14 days, set when each service creates its DLT |
| Dead-lettered media records | `parkio.dlt.media` | `retention.ms` 14 days, set when media-service creates its DLT (3 partitions), since #199. Before #199 no service provisioned this topic, so source set no bound, and with broker auto-creation off (`docker/docker-compose.yml`) dead-lettering for media could fail. B6 named the eight DLTs above; this topic now has the same source bound. |

Not covered by B6: the domain topics also carry copies of earlier events about the user (for
example a spot or session event with the user id). Their retention in source is:
- 7 days: `parkio.auth.user`, `parkio.user.profile`, `parkio.media.media`,
  `parkio.notification.notification`, `parkio.aivalidation.result`;
- 30 days: `parkio.parking.spot`, `parkio.parking.session`, `parkio.gamification.score`,
  `parkio.moderation.case`, `parkio.moderation.action`.

Accepting or shortening those bounds needs a separate owner decision.

Limits of these bounds:

- Kafka deletes whole log segments. A record stays until every record in its segment is older
  than the retention, so it can outlive 14 days by up to the segment roll interval. That is
  `segment.ms`, broker default 7 days; no Parkio topic sets it.
- The provisioning code sets `retention.ms` only when it creates a topic. A topic that already
  existed, or that a broker auto-created, keeps its own configuration. Nobody has checked the
  live broker's topic configuration for this decision.
- A shorter bound needs a separate decision and a tested configuration change, for example a
  smaller `segment.ms` and `retention.ms` on these topics.

## Resurrection prevention

Tombstones store **only** `auth_user_id` + `erased_at`. Retention must exceed
backup retention (14 days locally, up to about 42 days offsite) so a restored dump can be locked again.

`scripts/backup-databases.sh` exports `erasure-tombstones.json`.
`scripts/lib/erasure-tombstones.sh` `parkio_replay_erasure_tombstones` applies
the ledger onto a restore target and sets matching `ACTIVE` auth users to
`ERASURE_IN_PROGRESS`. Auth `POST /internal/erasure/replay` then creates the erasure
request and event for each tombstoned account that has no request in the restored database,
also for accounts that were not `ACTIVE` in the backup. Its order and limits:
[backup-restore.md](../operations/backup-restore.md), "Restore Order".

Same email may register **after** `ERASED` as a **new UUID**. Tombstones prevent
`UserRegistered` from recreating the old profile.

## Observability

Metrics (no user-id labels): `parkio.erasure.requested`, `.completed`,
`.failed`, timer `.duration`, gauge `.stuck` (1h SLA). Alert `AccountErasureStuck`.
Only while the GCS evidence store is enabled (off by default): gauge
`parkio.erasure.store.bucket.check.age`, alert `ErasureEvidenceBucketCheckFailing`.

Operational SLA: complete within **1 hour** under normal load. Not a legal SLA.

## PRIV-001A — invite-production synthetic acceptance harness (source)

Operator-only tooling to create **one disposable synthetic principal** so a
later, separately authorized runtime package can exercise
`DELETE /api/v1/account` without inventing ad-hoc production SQL.

| Item | Contract |
|------|----------|
| Purpose | Safe create → verify → login path for PRIV-001 runtime acceptance |
| Scripts | `scripts/acceptance/create-priv001-synthetic-principal.sh`, `scripts/acceptance/inspect-priv001-synthetic-residue.sh`, `scripts/lib/priv001-synthetic.sh` (+ runtime dep `scripts/lib/dark-gateway-url.sh`) |
| Immutable release | Staged under `/opt/parkio/invite-production/releases/<sha>/` via narrow allowlist in `parkio_stage_runtime_release` (`docker/**` + those four paths only). Operator copies only — not auto-executed on deploy, startup, Compose, systemd, cron, or post-deploy hooks. Production runtime acceptance remains a separate authorization. |
| Staging regression | `scripts/test-invite-production-priv001-release-staging.sh` (positive layout, negative path guards, no-auto-execution proof) |
| Synthetic domain | Exact `priv001a-<id>@priv001a.parkio.invalid` (IANA `.invalid`; not `real-e2e.parkio.local`) |
| Registration | Canonical `POST /api/v1/auth/register` only |
| Verification | Allowlisted managed-auth SQL inside the reviewed lib (not a public API) |
| Login | Canonical `POST /api/v1/auth/login` |
| Erasure | Still only `DELETE /api/v1/account` + `GET /api/v1/account/deletion-status` |
| Opt-in | `--environment invite-production` **and** `--confirm-synthetic-only` required |
| Gateway | Dark allowlist `http://127.0.0.1:8080` only |
| Secrets | Password / JWT / refresh never printed; evidence JSON scanned |
| Public backdoor | None — no “mark verified” HTTP endpoint, no magic header, no global bypass env |
| Global verification bypass | None |
| Ad-hoc operator SQL | None — no `--sql` channel |
| Resend | `ResendEmailSender` skips outbound send for the exact synthetic suffix only; account stays `PENDING_VERIFICATION` until the allowlisted mutation |
| Cleanup | Harness does **not** delete rows; runtime acceptance uses canonical erasure |
| Inspection | Read-only counts/classifications; no email/hash/token dumps |
| Runtime status | Harness hotfix source remediated on `api`; live acceptance complete for erasure semantics; **final PROD-DEPLOY-01A closure blocked** until hotfix deploy |

Managed-DB verification guards (all required, fail-closed):

- environment + synthetic-only confirm
- exact synthetic email allowlist
- `PENDING_VERIFICATION` + `email_verified=false`
- `created_at` within max-age window (default 900s)
- no `erased_user_tombstones` / `erasure_requests` for the row
- scalar subquery → multi-row match errors; zero-row → no UUID returned
- `sslmode=disable` refused; credentials via env (`PGPASSWORD`), never argv

Regression: `scripts/test-priv001-synthetic-principal.sh` (wired into invite-production deploy preflight). CI erasure semantics remain covered by `AccountErasureHttpIntegrationTest`.

### PRIV-001A civo-production mode

The single production host `parkio-civo-prod` runs the Compose project `parkio`. Its gateway is not published on the host, and its databases are local containers. `--environment civo-production` adapts the same harness to that topology.

| Item | Contract |
|------|----------|
| Opt-in | `--environment civo-production` **and** `--confirm-synthetic-only`. The host name (`hostname` or `hostname -s`) must be `parkio-civo-prod`. `PARKIO_PRIV001_CIVO_HOST` overrides it for tests only and prints a warning; production runs never set it. `--gateway-url` is refused. |
| Window prerequisites | The operator's separately authorized live window sets, and afterwards restores, `PARKIO_REGISTRATION_MODE=invite`, invite creation with an operator token, and `PARKIO_ACCOUNT_ERASURE_ENABLED=true`. The harness changes none of them. A window that finds the mode `open` stops: an OPEN registration never consumes the invite. |
| Before an invite exists | `create` resolves the `gateway-service`, `auth-service` and `postgres-auth` containers and reads `GET /api/v1/auth/registration-mode`. It refuses unless the mode is `INVITE`. In CLOSED mode, register would answer 403; in OPEN mode, the invite would never be consumed. Either way, a refused run leaves no invite behind. |
| Containers | Resolved by Compose labels: the project (`PARKIO_PRIV001_COMPOSE_PROJECT`, default `parkio`) and the service. Exactly one running container is required for each service. |
| Registration | Canonical `POST /api/v1/auth/register` with a **one-time operator invite**. The invite is created with `POST /internal/auth/registration-invites` (`createdBy` `priv001a`) from inside the `auth-service` container. The operator token and the gateway secret come from that container's own environment and reach curl as headers on stdin (`-H @-`). The endpoint refuses unless invite creation is enabled. After registration, a read-only query must find exactly one `priv001a` invite created since the run started, and none unconsumed. The evidence records the mode and this accounting. |
| Credentials file | Mode 600. It holds the email and password before the register call, `auth_user_id` right after it, and the tokens after login. A run that stops after registration therefore leaves a file that `erase --delete` can still use. The generated password always meets auth-service's PasswordPolicy: a lowercase letter, an uppercase letter and a digit. |
| Verification | The same allowlisted mutation, with every guard unchanged. It runs through `docker exec` into `postgres-auth`, using that container's own socket and `POSTGRES_USER` / `POSTGRES_DB`. No database credential leaves the container. |
| HTTP | Each request runs inside the `gateway-service` container (`http://localhost:8080`). The whole request (URL, headers, body, bearer) is a curl config on stdin (`curl --config -`), so no password, token or invite is put on a command line. That pipe is the only `docker exec -i`. Every other `docker exec` gets no stdin, so a caller that feeds its commands on stdin keeps them. |
| Database reads | Every SELECT runs in a read-only session (`PGOPTIONS=-c default_transaction_read_only=on`). Only the allowlisted verification writes. |
| Erasure | `scripts/acceptance/erase-priv001-synthetic-principal.sh`, civo-production only. **Binding.** The account row must hold the credentials file's allowlisted email, or after erasure `erased-<id>@invalid.localhost`. When the file has no `auth_user_id`, the account is found by that email and the id is added to the file. Exit 4 means no account holds that email: it was never registered, or it was already erased and keeps only its tombstone email. **`--delete`.** The row must be ACTIVE. A PENDING_VERIFICATION row (a create that stopped after registration) first gets the allowlisted verification, which only accepts an account registered within the last hour. The tool then logs in again, because the access token from create may have expired after 15 minutes. It requires the new token's subject to equal `auth_user_id`, then sends one canonical `DELETE /api/v1/account`. **Observation.** Read-only SELECTs give the latest request's status, each participant's ACK, the account state, and optionally other accounts' requests since the window started. The expected participants are auth-service's eight; `PARKIO_ACCOUNT_ERASURE_PARTICIPANTS` in the operator's shell is ignored, and the variable is not mapped in Compose: a shorter list would complete a deletion without one of the services. |
| `--expect` | **`COMPLETE`** passes when the latest request is COMPLETE, all eight participants acked SUCCESS, and the account is ERASED.<br>**`IN_PROGRESS --hold-seconds N`** passes when the request is still IN_PROGRESS after the hold, was never COMPLETE meanwhile, and at least one SUCCESS ACK is missing.<br>**Why a failing participant shows as IN_PROGRESS.** Participants ACK only SUCCESS, after their erase commits. A failed or stopped participant sends no ACK, so the request stays IN_PROGRESS. A FAILED ACK, which no participant sends today, would make the request FAILED_RETRYING. That fails `IN_PROGRESS`; `COMPLETE` keeps waiting, since FAILED_RETRYING is not terminal.<br>**Query failures.** Three consecutive failed queries end the observation as FAIL, with evidence. |
| Inspection | `inspect-priv001-synthetic-residue.sh` accepts civo-production. It stays read-only and auth-database-only. It now reports `participant_acks` and `erasure_request_status` in every environment, invite-production included; nothing parses the key set. |
| Not changed here | Flags, registration mode, invite creation and services. |
| Regression | `scripts/test-priv001-civo-mode.sh` runs in invite-production deploy CI.<br>**Fakes** stand in for docker, the gateway, the invite call and psql. The fake docker drains stdin on `-i`, as the real CLI does.<br>**What it checks:**<ul><li>the argv of the fake docker, curl and psql calls for secrets;</li><li>the stdin, read-only-session and mode refusals above;</li><li>the cases where create stops after registration.</li></ul>**With a Docker daemon,** a real PostgreSQL 16 section applies the auth-service migrations. It runs the verification, observation, accounting and inspection SQL through `docker exec`, and checks that a read-only session refuses a write. |

### PRIV-001A harness hotfix (managed psql defects — source remediation)

**Status (2026-08-31):** PRIV-001 **erasure semantics** were accepted live on release
`f1b9d6fa0c0ccf13bf1b0e643c7dc95c751b0735`, but the **harness release gate** was
reopened because execution required a runtime file overlay not represented in that
immutable release. Source remediation is committed on `api` after this hotfix; final
PROD-DEPLOY-01A closure remains blocked until a **separate hotfix deploy** stages the
corrected harness at an exact committed SHA (no runtime overlays).

#### Live acceptance evidence (preserved — do not reproduce)

| Field | Value |
|-------|-------|
| Acceptance ID | `PRIV001A-20260831T083909Z-a2190516` |
| Auth user ID | `64d95ca8-acef-445b-bf71-6b640533ced4` |
| Erasure request | `06318805-967e-4eba-84a2-0edc6afbb84b` |
| Register / verify / login / DELETE | PASS |
| Participant acks | 8/8 SUCCESS |
| Coordinator | COMPLETE |
| Final auth | ERASED |
| Forbidden recoverable residue | 0 |
| Real users touched | 0 |
| Runtime restart delta | 0 |

#### Failed-attempt orphan (separate from authorized acceptance)

A prior harness failure on the same release left one **abandoned** synthetic principal
(`3a393ab3-67f9-42c4-94f4-aef6ba952a7c`) in `ACTIVE` state. It was remediated through
**canonical DELETE** (not ad-hoc SQL) before the successful acceptance principal was
created. Accounting:

- `ORPHAN_SYNTHETIC_CREATED_BY_FAILED_ATTEMPT = 1`
- `ORPHAN_CANONICAL_ERASURE = COMPLETE`
- `REAL_USERS_TOUCHED = 0`

The **authorized** acceptance retained the one-principal budget
(`PRIV001A-20260831T083909Z-a2190516`). Production exercise totals may show **two**
erasure lifecycles when orphan remediation is included; only one counts as the
certified acceptance principal.

#### Discovered harness defects (release `f1b9d6f`)

1. **psql option ordering (`-tAc`)** — Clustering `-tAc` makes the next argv the `-c`
   SQL body. The broken pattern `psql … -tAc -v email=… -c "$sql"` caused `-c` to
   consume `-v` as SQL (`syntax error at or near "-"`).
   **Fix:** use separate `-t -A` flags before `-c`.

2. **psql variable expansion (`:'email'`)** — With managed `psql -c` invocation,
   `-v ON_ERROR_STOP=1` plus `:'email'` / `:'uid'` psql variables did not expand
   reliably on the production host path.
   **Fix:** `--set=ON_ERROR_STOP=1`; bind allowlist-validated email and numeric
   `max_age` as SQL literals after validation (not shell-interpolated arbitrary input);
   inspector embeds regex-validated UUID literals.

#### Immutable-release principle

- Live erasure semantics remain valid product evidence.
- Operator harness execution for **final closure** must use a **committed exact-SHA**
  immutable release with passing `release-integrity.sha256`.
- **Runtime file overlays** (deploying harness bytes outside the certified digest) are
  **not** acceptable as final closure evidence.

#### Regression coverage

`scripts/test-priv001-synthetic-principal.sh` adds deterministic regressions for:
option-ordering failure mode, hotfix invocation shape, allowlist-before-SQL injection
guards, ON_ERROR_STOP, multi-row rejection, inspector read-only proof, and (when Docker
is available in CI) ephemeral PostgreSQL managed-psql integration.

## Non-goals

Physical mobile acceptance, production deploy, PP-01, mutating backup files,
blind cross-DB SQL from one service, deleting shared parking facts, claiming
regulatory compliance by documentation alone, claiming PRIV-001 live runtime
acceptance complete from this harness package alone.
