# Parkio Administration System

> Production-oriented admin panel for hosted beta. Enforced server-side; the UI only reflects roles.

## Architecture

| Concern | Owner |
|---------|--------|
| Admin user/search/sessions/roles/audit/bootstrap | **auth-service** (`/api/v1/admin/**`) |
| Waitlist: visibility, confirmed CSV, taking a person off | **gateway-service** (`/api/v1/waitlist/admin/**`, `/api/v1/waitlist/export`) |
| Platform KPIs | **analytics-service** (`/api/v1/analytics/**`) |
| Moderation queue | **moderation-service** (`/api/v1/moderation/**`) |
| Edge RBAC | **gateway** (`RouteAuthorizationRules`) |
| Web UI | **frontend/apps/web** `/admin/*` |

Database-per-service is preserved. Auth never queries parking/media DBs; admin UI composes cross-domain views via existing APIs and case-linked IDs.

### Suspend / reactivate sync

Admin status changes apply in auth-service, then emit `UserSuspended` (with a fresh case id, which moderation-service records as a decided case the user can appeal) / `UserRestored` (with the all-zero case id: it lifts whatever suspension is in place) on `parkio.moderation.action` so user-service and notification-service stay consistent. A reactivated account whose e-mail address was never verified goes back to `PENDING_VERIFICATION` in auth-service, not to `ACTIVE`. Auth inbox-claims the event id so Kafka redelivery is a no-op. If the account's last status change is stamped later than auth-service's clock (a moderation event from a service whose clock runs ahead), the action is refused with `409 CONFLICT` and emits nothing. If the account changes while the action runs, for example erasure starts, the save fails its `@Version` check and the transaction rolls back, so no event is written and the audit log gets only the attempt's `FAILURE` row (see "Audit log"). The client then gets `409 CONFLICT`; only the refresh endpoint answers its own lost race as `401 INVALID_REFRESH_TOKEN`.

### Accounts being deleted or deleted

An account in `ERASURE_IN_PROGRESS` or `ERASED` refuses suspend, reactivate, resend verification and role grants with `400 INVALID_ADMIN_ACTION`: no event and no email, only the attempt's `FAILURE` audit row. Revoking sessions or roles still works, because it only takes access away. The user detail page shows only those actions for such an account.

### Ending sessions

Suspending, "end all sessions", ending one session and every role change raise the account's session epoch. An access token carries the epoch it was issued with, and the gateway refuses an older one with `401 TOKEN_REVOKED`.

- The gateway that relays the admin's request drops the account's cached epoch at once (`SessionEpochChangeGlobalFilter`), so the next request of an ended session is refused.
- When the epoch changes without a relayed request, the cached one lasts up to its TTL, 30 s (`SessionEpochProperties`): a suspension decided on a moderation case (it reaches auth-service over Kafka), and any other gateway instance (production runs one).
- Ending **one** session raises the epoch as well, because an access token does not name its session. The ended device is out: its refresh token is revoked. The account's other devices keep their refresh tokens, and the apps renew the access token by themselves; their users notice nothing.

### Resend verification

One verification mail per address per cooldown. Within it the resend answers `429 RATE_LIMITED` with `Retry-After` (whole seconds); it was `400 INVALID_ADMIN_ACTION` before. The public resend still says nothing about a cooldown.

The same answer comes above the mail limits of auth-service: at most 5 mails of all kinds to one address in 24 hours, and 60 an hour to all addresses. `Retry-After` is then the time until the next mail may go out, and no cooldown was started.

## Roles

| Role | Access |
|------|--------|
| `USER` | No admin APIs or `/admin` UI |
| `MODERATOR` | Moderation queue (`/admin/moderation`), elevated spot/media reads |
| `ADMIN` | Admin panel, analytics, user suspend/reactivate/sessions, grant `MODERATOR` |
| `SUPER_ADMIN` | Everything ADMIN can do + grant/revoke `ADMIN`/`SUPER_ADMIN` |

`SUPER_ADMIN` satisfies every gateway/service check that requires `ADMIN`.

### Privilege safeguards

- ADMIN cannot modify SUPER_ADMIN accounts
- ADMIN cannot grant ADMIN/SUPER_ADMIN
- Cannot remove or demote the final SUPER_ADMIN, nor the last one who can still sign in (suspended holders do not count)
- Cannot suspend one's own account (`400 INVALID_ADMIN_ACTION`) or the last SUPER_ADMIN who can sign in (`409 LAST_SUPER_ADMIN`); that one cannot delete their own account either
- Cannot remove the `USER` role (`400 INVALID_ADMIN_ACTION`): an account without it is refused by the whole app; suspending is what takes access away
- A moderation decision keeps the same rules for a SUPER_ADMIN account: auth-service applies its `UserSuspended` / `UserRestored` only when the deciding moderator is an active SUPER_ADMIN, and never suspends the last SUPER_ADMIN who can sign in. A refused one is logged and is a `FAILURE` row in the audit log. The other services do not know the account's role and apply the event; in the transaction that refuses it, auth-service sends them the status the account keeps: `UserRestored` after a refused suspension, `UserSuspended` after a refused restore (such as an appeal an ADMIN accepted). In between, a few seconds and up to 30 more for the status the gateway keeps, the app answers a refused suspension's account with `403 ACCOUNT_NOT_ACTIVE`. Not taken back: the open spots that parking-service ended, the device tokens that notification-service switched off, the two notices the user got, and the case in moderation-service. So **suspend and restore SUPER_ADMIN accounts from the admin panel**, not from a moderation case. moderation-service refuses suspending one's own account on a case, also to a SUPER_ADMIN (`403 OWN_CASE_DECISION`). A moderation event never changes a `BANNED` account
- Cannot suspend, reactivate, resend verification to or grant a role to an account being deleted or deleted
- Suspend, reactivate, "end all sessions" and role changes need a reason (`400` without one). It is optional for "resend verification" and for ending one session

### Audit log

`GET /api/v1/admin/audit-events` (and the last 10 rows on a user's page) lists `admin_audit_events` rows. Nobody can edit or delete them; only an account deletion takes something out (below):

- **Every action, refused ones too.** A done action's row is written in the action's own transaction; only that of "resend verification" follows once the mail is out and its link is stored, so if the row cannot be written, the log has a `FAILURE` row or none although the link works. When the action is refused or fails, a `FAILURE` row is written after its rollback, with the answer's error code. Only callers with an admin role are recorded; a request refused before it reaches the action (no reason, no role, the rate limit) is not.
- **Account decisions made on moderation cases.** A suspension or restore from moderation-service is recorded when auth-service applies or refuses it, under the moderator who decided, with `origin: "MODERATION"`, the case id and the case's reason code. A decision it ignores leaves only a log line: one that is older than the account's current state, one about another case, or one about a banned, deleted or being-deleted account.
- **Account deletion.** A deletion that an operator started on the host ([account-deletion-by-email.md](account-deletion-by-email.md)) has a row `ADMIN_USER_DELETION_REQUESTED` with the nil id and `HOST_COMMAND` as its actor; one that the account's owner started has none. The rows about a deleted account stay, with who did what and when. When the deletion completes, the case id and the case's reason are taken out of the moderation decisions about that account and of those it made. 90 days after the deletion was requested, the typed reason, the correlation id and the ids in `details` are taken out of the rows about that account too, once the owner has switched that on ("Clearing audit rows about deleted accounts" below).
- **`details`** holds what the action changed: `role`, `revokedCount`, `sessionId`, `errorCode`, `origin`, `caseId`, `caseReason`, each only where it applies. Nothing else of the stored `metadata_json` is returned; the address in the bootstrap row stays in the database, until the clean-up of a deleted account's rows takes it out.
- **`actorEmail` / `targetEmail`** are the accounts' current addresses, read when the page is served and never stored with the row. They are null for an account that is deleted, being deleted or unknown.

### Taking a person off the waitlist

For someone who asks by mail or has lost the link in their message: on `/admin/waitlist`, "Take someone off the list", enter the full address, look at the entry that is found and confirm.

- **What it does.** The same as the person's own link: the address, the name and an open confirmation are deleted from the entry, which stays in the counts as withdrawn. It cannot be undone; the person can sign up again. No mail goes out.
- **"Nobody on the list has the address".** The address may be spelled otherwise, or the person has left already: an entry that was withdrawn no longer holds it.
- **What it does not reach.** CSV files exported before, and backups for as long as they are kept. Delete the address from the files that are still in use.
- **After a restore from a backup.** Everybody who left after that backup was made is on the list again, whether they used their own link or were taken off here. The rows of `waitlist_admin_actions` since then are lost in the same restore, so nothing in the database shows it. Before the next mail to the list, take these people off again: the requests are in the mailbox that got them; who used their own link shows only in the mail provider's list of sent mails, by the notice that they have left.
- **Where the address goes.** In the body of the search only. The removal names the entry by its id, so the address is in no URL, no log line and no audit row. A search leaves the log line `Waitlist lookup by address; actorUserId=…, rows=…` in gateway-service.
- **Audit row.** In the gateway's own database, so not on `/admin/audit`: one row of `waitlist_admin_actions` for each entry taken off, written in the same transaction as the removal. To read them on the host (`./scripts/parkio-prod-compose.sh exec postgres-gateway sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"'`):

  ```sql
  SELECT occurred_at, action, interest_id, actor_user_id, correlation_id FROM waitlist_admin_actions ORDER BY occurred_at DESC LIMIT 20;
  ```

## First SUPER_ADMIN bootstrap (Azure / VPS)

Never ship default passwords. Promote an **existing ACTIVE + verified** account:

1. On the host, set `PARKIO_ADMIN_BOOTSTRAP_ENABLED=true` and `PARKIO_ADMIN_BOOTSTRAP_TOKEN` (a new value of `openssl rand -hex 32`) in `docker/.env.azure-hosted-beta`.
2. In the shell of [Commands on the production host](../../HOSTED-BETA-RUNBOOK.md#commands-on-the-production-host), after its rehearsal:
   ```bash
   ./scripts/parkio-prod-compose.sh up -d --no-build --no-deps --force-recreate auth-service
   # when it is healthy: both secrets from the env file, printed nowhere
   secret() { sed -n "s/^$1=//p" docker/.env.azure-hosted-beta | tail -1 | tr -d "\"'\r"; }
   PARKIO_GATEWAY_INTERNAL_SECRET="$(secret PARKIO_GATEWAY_INTERNAL_SECRET)" \
   PARKIO_ADMIN_BOOTSTRAP_TOKEN="$(secret PARKIO_ADMIN_BOOTSTRAP_TOKEN)" \
     ./scripts/bootstrap-super-admin.sh admin@example.com
   ```
3. Set `PARKIO_ADMIN_BOOTSTRAP_ENABLED=false`, empty the token, and recreate auth-service again.

The script POSTs to `/internal/auth/admin/bootstrap-super-admin` with `X-Gateway-Auth` and `X-Parkio-Admin-Bootstrap-Token`, from inside the auth-service container: production publishes no service port. The endpoint answers `409 CONFLICT` while another account holds the role, a suspended one too; deleted accounts do not count.

## Web routes

| Path | Role |
|------|------|
| `/admin` | ADMIN+ dashboard: what waits for a decision, accounts, platform activity |
| `/admin/users`, `/admin/users/:id` | user management |
| `/admin/waitlist` | notification waitlist: counts, table, CSV, taking a person off (not application accounts) |
| `/admin/security` | security summary |
| `/admin/audit` | audit trail |
| `/admin/system` | env / observability guidance |
| `/admin/analytics` | existing analytics page |
| `/admin/moderation` | existing moderation page (MODERATOR+) |

Legacy `/analytics` and `/moderation` redirect into `/admin/*`.

### Work that waits for a decision

The dashboard shows how many spots wait for a review, how many cases have no decision yet (open or in review) and how many appeals are open. Each number leads to its list on the moderation page, and the menu of the admin pages shows the sum beside "Moderation".

- The numbers come from the lists themselves (`/parking/review-queue`, `/moderation/cases`, `/moderation/appeals`), read once a minute while an admin page is open in front. A list names no total, so a full answer shows as "at least": `50+` cases or appeals, `100+` spots.
- A list that could not be read is never shown as "nothing waits": the dashboard says so, the menu shows `+` or `?`. When only a refresh fails, a number above 0 stands in the menu as it was last read, with no `+` or `?` added; if nothing waited before, the menu shows `?`.
- Nothing is sent to anybody. Whoever has no admin page open sees no number. The moderation page itself has no admin menu, so it shows none either, and a moderator without the ADMIN role never sees one.

### Re-sending suspensions (one-shot, owner's step)

A service that consumes `UserSuspended` but was deployed after an account was suspended never saw that suspension. The consumer this is for is gamification (#896, branch `fix/gamification-analytics-consistency`), which keeps suspended accounts off its leaderboards: **#896 must be released first**. auth-service can then send `UserSuspended` once more for every account that is `SUSPENDED` now. Running it is the owner's step; it is never part of a deploy.

It is a one-shot command in the auth-service image, selected by the `suspension-reemission` profile: its own small context (database, outbox and inbox only) with no web server, no Kafka listener, no scheduler and no outbox relay, so it does not join a consumer group or serve anything next to the running service. It runs once, logs one line of counts and exits: `0` done, `1` a batch failed, `2` refused or could not start, `3` stopped at the batch cap (run it again). It is a dry run unless told otherwise.

What it sends: one `UserSuspended` per suspended account on `parkio.moderation.action`, with the nil case id and no moderator id (the original decision is not looked up; a suspension in the panel sends a fresh case id and the administrator's id), `occurredAt` = the account's `status_changed_at` (the Unix epoch when that is empty), and a fixed `eventId` per account and suspension time. It only writes them to auth-service's outbox; the running auth-service publishes them. A consumer that has seen a newer status change for the account ignores it (every consumer orders status events by `occurredAt`); a consumer that has seen this `eventId` skips it. auth-service records the `eventId` in its own inbox when it appends the event, so its consumer does not apply it again and a second run sends nothing new. Side effect: notification-service adds one more in-app "account suspended" notice for each of these accounts.

1. **Dry run.** In the shell of [Commands on the production host](../../HOSTED-BETA-RUNBOOK.md#commands-on-the-production-host):
   ```bash
   scripts/parkio-prod-compose.sh run --rm --no-deps \
     -e SPRING_PROFILES_ACTIVE=suspension-reemission \
     -e PARKIO_AUTH_SUSPENSION_REEMISSION_DRY_RUN=true \
     auth-service 2>&1 | tee -ia suspension-reemission.log; echo "exit=${PIPESTATUS[0]}"
   ```
   The line `UserSuspended re-emission DRY_RUN batches=… scanned=… emitted=… alreadyEmitted=… complete=… failed=…` holds counts only, no account ids. `scanned` should equal `SELECT count(*) FROM auth_users WHERE status = 'SUSPENDED'`.
2. **Execute.** The same with `PARKIO_AUTH_SUSPENSION_REEMISSION_DRY_RUN=false`. Each batch (`PARKIO_AUTH_SUSPENSION_REEMISSION_BATCH_SIZE`, default 200) commits on its own; a run stops after `PARKIO_AUTH_SUSPENSION_REEMISSION_MAX_BATCHES` (default 50). The three variables are not mapped in Compose: they belong to this one-off run only, so give another value with `-e` as above. Exit `1` or `3`: run it again; what was sent is skipped (`alreadyEmitted`).
3. **Check.** `SELECT count(*) FROM outbox_events WHERE event_type = 'UserSuspended' AND published = false` drops to 0 as the running auth-service publishes. In gamification, the suspended accounts leave the leaderboards.

Within 30 days (auth-service's inbox retention) a second run is a no-op; after that it sends the same event ids again, which consumers skip only while their own inbox still holds them, so do not schedule it.

### Clearing audit rows about deleted accounts (owner's step)

What is cleared, what stays and why: [priv-001-account-data-erasure.md](../architecture/priv-001-account-data-erasure.md), "Audit rows of deleted accounts". auth-service runs the job every hour and right after it starts. It ships in dry run: it counts and changes nothing. It does not depend on any other clean-up job, so the order of the switches does not matter.

1. **Read the count.** The log line `retention dry run job=erased-account-audit-retention candidates=…`, or the gauge `parkio_auth_erased_account_audit_retention_dry_run_candidates`. It is the number of rows that would lose their personal parts; 0 means there is nothing to do yet.
2. **Look for a reason to wait.** While a complaint, objection or claim about a deleted account is open, leave dry run on, or set a longer period (`PARKIO_AUTH_ERASED_ACCOUNT_AUDIT_RETENTION`, in days, such as `P180D`; `P1Y`, `180` without a unit or anything under 30 days stops the service from starting). The period counts for all accounts; one account cannot be held back on its own.
3. **Switch it on.** Set `PARKIO_AUTH_ERASED_ACCOUNT_AUDIT_RETENTION_DRY_RUN=false` and recreate auth-service. **Cleared text cannot be restored**, only read from a backup while one exists: 14 days for local copies, up to about 42 days for offsite ones.
4. **Check.** `retention job=erased-account-audit-retention cleared=…` shows the rows of each run, at most `PARKIO_AUTH_ERASED_ACCOUNT_AUDIT_RETENTION_BATCH_SIZE` (1000) an hour, and 0 once all are done. The gauge is 0 outside dry run.

To stop it, set the switch back to `true`. An older auth-service image ignores these settings and reads cleared rows without trouble: they look like rows without a reason.

## Environment variables

| Variable | Default | Purpose |
|----------|---------|---------|
| `PARKIO_ADMIN_BOOTSTRAP_ENABLED` | `false` | Allow one-time SUPER_ADMIN bootstrap |
| `PARKIO_ADMIN_BOOTSTRAP_TOKEN` | empty | Shared secret for bootstrap header |
| `PARKIO_RL_ADMIN_REPLENISH` / `BURST` | 20 / 40 | Gateway rate limit for `/api/v1/admin/**` |
| `PARKIO_AUTH_ERASED_ACCOUNT_AUDIT_RETENTION_ENABLED` | `true` | The clean-up of audit rows about deleted accounts runs at all |
| `PARKIO_AUTH_ERASED_ACCOUNT_AUDIT_RETENTION_DRY_RUN` | `true` | It only counts |
| `PARKIO_AUTH_ERASED_ACCOUNT_AUDIT_RETENTION` | `P90D` | Period since the deletion was requested and since the row was written; at least 30 days, or the service does not start |
| `PARKIO_AUTH_ERASED_ACCOUNT_AUDIT_RETENTION_BATCH_SIZE` | `1000` | Rows per hourly run |

## Deployment

Like every other release: [production-release-runbook.md](production-release-runbook.md). Nothing is built on the host. After it:

1. Sign in as an administrator, open `/admin/users`, suspend a test account with a reason: `/admin/audit` shows it.
2. An account without the role gets 403 from `/api/v1/admin/dashboard`.

## Rollback

- Frontend-only: redeploy previous web image (API remains compatible if unused).
- Backend: do not drop V20 in place; disable admin routes by redeploying gateway without admin rule only if emergency (prefer feature-flag via removing admin JWT roles instead).

## Known limitations

- No historical fake charts — dashboard uses live counts only.
- The dashboard's verified and unverified counts leave out accounts that are erased or being erased (erasure clears email verification, #809); the total and the status breakdown still include them. The verification rate is verified / (verified + unverified), so it leaves them out too.
- Parking/media/notification deep lists require new ADMIN list APIs (not added); use moderation case linkage and Grafana for ops.
- Grafana stays SSH-tunneled (not public), and its container can be missing in production ([first steps](./alert-response-runbook.md#first-steps-any-alert)).
- Gamification point editing is intentionally out of scope (ledger via moderation sanctions only).

## Security notes

- Authorization is server-side on every admin endpoint.
- Waitlist export, list, summary, search and removal are served by the gateway's local `@RestController`s and are enforced by `WaitlistAdminSecurityWebFilter` (WebFlux), not only by Spring Cloud Gateway GlobalFilters.
- Gateway strips client `X-User-*` and re-injects from JWT.
- Internal bootstrap never routed publicly.
- Audit APIs do not allow edit/delete.
- Passwords, token hashes, and raw refresh tokens are never returned.
- Waitlist admin/export never returns verification/withdrawal tokens or hash fields; CSV is confirmed-only with formula-injection escaping and `Cache-Control: no-store`.
- The confirmed CSV takes `lang` (`tr` or `tr-TR`: semicolon separators, as Excel expects under a Turkish locale; anything else or none: commas). It is filtered by confirmation date (`confirmedFrom` inclusive, `confirmedTo` exclusive; the old `createdFrom`/`createdTo` are refused with 400 `WAITLIST_EXPORT_FILTER_INVALID`). It is streamed in keyset pages of 1,000 rows, starts with a UTF-8 BOM, and stops at `PARKIO_WAITLIST_EXPORT_MAX_ROWS` (default 50,000). `X-Parkio-Export-Row-Limit`, `X-Parkio-Export-Matching-Rows` and `X-Parkio-Export-Truncated` report the cap; the admin page shows a notice when the export was truncated. The matching rows are counted when the export starts, so a row confirmed while it streams can appear in the file without being counted, and a row withdrawn meanwhile can be counted but missing from the file. The admin page saves the file with its UTF-8 BOM, and its date fields take local time.
- Waitlist subscriptions are not application accounts; do not treat confirmed waitlist rows as `UserRegistered`.
- Summary counts on `/admin/waitlist` are **global** (all statuses); table filters do not change those totals.
- Each export and each page of the waitlist's table leaves one line in the log of gateway-service (`Waitlist export; …`, `Waitlist admin page read; …`): the actor's id, the filter and the number of rows, no address and no name.
