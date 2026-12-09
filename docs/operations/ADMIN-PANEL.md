# Parkio Administration System

> Production-oriented admin panel for hosted beta. Enforced server-side; the UI only reflects roles.

## Architecture

| Concern | Owner |
|---------|--------|
| Admin user/search/sessions/roles/audit/bootstrap | **auth-service** (`/api/v1/admin/**`) |
| Waitlist subscription visibility + confirmed CSV | **gateway-service** (`/api/v1/waitlist/admin/**`, `/api/v1/waitlist/export`) |
| Platform KPIs | **analytics-service** (`/api/v1/analytics/**`) |
| Moderation queue | **moderation-service** (`/api/v1/moderation/**`) |
| Edge RBAC | **gateway** (`RouteAuthorizationRules`) |
| Web UI | **frontend/apps/web** `/admin/*` |

Database-per-service is preserved. Auth never queries parking/media DBs; admin UI composes cross-domain views via existing APIs and case-linked IDs.

### Suspend / reactivate sync

Admin status changes apply in auth-service, then emit `UserSuspended` / `UserRestored` on `parkio.moderation.action` (nil moderation case id) so user-service and notification-service stay consistent. Auth inbox-claims the event id so Kafka redelivery is a no-op. If the account's last status change is stamped later than auth-service's clock (a moderation event from a service whose clock runs ahead), the action is refused with `409 CONFLICT` and emits nothing. If the account changes while the action runs, for example erasure starts, the save fails its `@Version` check and the transaction rolls back, so no event or audit row is written. The client then gets `409 CONFLICT`; only the refresh endpoint answers its own lost race as `401 INVALID_REFRESH_TOKEN`.

### Accounts being deleted or deleted

An account in `ERASURE_IN_PROGRESS` or `ERASED` refuses suspend, reactivate, resend verification and role grants with `400 INVALID_ADMIN_ACTION`, and writes no event, audit row or email for them. Revoking sessions or roles still works, because it only takes access away. The user detail page shows only those actions for such an account.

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
- Cannot suspend one's own account (`400 INVALID_ADMIN_ACTION`) or the last SUPER_ADMIN who can sign in (`409 LAST_SUPER_ADMIN`)
- A moderation `UserSuspended` for a SUPER_ADMIN account applies only when the deciding moderator is an active SUPER_ADMIN; auth-service ignores it otherwise (user-service and gamification still apply it, so moderation should refuse such a decision up front). A moderation event never changes a `BANNED` account
- Cannot suspend, reactivate, resend verification to or grant a role to an account being deleted or deleted
- Role changes and state mutations write immutable `admin_audit_events` rows

## First SUPER_ADMIN bootstrap (Azure / VPS)

Never ship default passwords. Promote an **existing ACTIVE + verified** account:

```bash
# On the VPS (Docker network can reach auth-service:8081)
export PARKIO_ADMIN_BOOTSTRAP_ENABLED=true
export PARKIO_ADMIN_BOOTSTRAP_TOKEN='<long-random-secret>'
# recreate auth-service so env is loaded, then:
./scripts/bootstrap-super-admin.sh admin@example.com
```

The script POSTs to `/internal/auth/admin/bootstrap-super-admin` with `X-Gateway-Auth` and `X-Parkio-Admin-Bootstrap-Token`. Disable bootstrap after success (`PARKIO_ADMIN_BOOTSTRAP_ENABLED=false`).

## Web routes

| Path | Role |
|------|------|
| `/admin` | ADMIN+ dashboard |
| `/admin/users`, `/admin/users/:id` | user management |
| `/admin/waitlist` | notification waitlist visibility (not application accounts) |
| `/admin/security` | security summary |
| `/admin/audit` | audit trail |
| `/admin/system` | env / observability guidance |
| `/admin/analytics` | existing analytics page |
| `/admin/moderation` | existing moderation page (MODERATOR+) |

Legacy `/analytics` and `/moderation` redirect into `/admin/*`.

### Re-sending suspensions (one-shot, owner's step)

A service that consumes `UserSuspended` but was deployed after an account was suspended never saw that suspension. The consumer this is for is gamification (#896, branch `fix/gamification-analytics-consistency`), which keeps suspended accounts off its leaderboards: **#896 must be released first**. auth-service can then send `UserSuspended` once more for every account that is `SUSPENDED` now. Running it is the owner's step; it is never part of a deploy.

It is a one-shot command in the auth-service image, selected by the `suspension-reemission` profile: its own small context (database, outbox and inbox only) with no web server, no Kafka listener, no scheduler and no outbox relay, so it does not join a consumer group or serve anything next to the running service. It runs once, logs one line of counts and exits: `0` done, `1` a batch failed, `2` refused or could not start, `3` stopped at the batch cap (run it again). It is a dry run unless told otherwise.

What it sends: one `UserSuspended` per suspended account on `parkio.moderation.action`, with the nil case and moderator id the admin API uses, `occurredAt` = the account's `status_changed_at` (the Unix epoch when that is empty), and a fixed `eventId` per account and suspension time. It only writes them to auth-service's outbox; the running auth-service publishes them. A consumer that has seen a newer status change for the account ignores it (every consumer orders status events by `occurredAt`); a consumer that has seen this `eventId` skips it. auth-service records the `eventId` in its own inbox when it appends the event, so its consumer does not apply it again and a second run sends nothing new. Side effect: notification-service adds one more in-app "account suspended" notice for each of these accounts.

1. **Dry run.** On the host, in the deployment directory, with the production file set:
   ```bash
   docker compose <the production -f files> run --rm --no-deps \
     -e SPRING_PROFILES_ACTIVE=suspension-reemission \
     -e PARKIO_AUTH_SUSPENSION_REEMISSION_DRY_RUN=true \
     auth-service 2>&1 | tee -ia suspension-reemission.log; echo "exit=${PIPESTATUS[0]}"
   ```
   The line `UserSuspended re-emission DRY_RUN batches=… scanned=… emitted=… alreadyEmitted=… complete=… failed=…` holds counts only, no account ids. `scanned` should equal `SELECT count(*) FROM auth_users WHERE status = 'SUSPENDED'`.
2. **Execute.** The same with `PARKIO_AUTH_SUSPENSION_REEMISSION_DRY_RUN=false`. Each batch (`PARKIO_AUTH_SUSPENSION_REEMISSION_BATCH_SIZE`, default 200) commits on its own; a run stops after `PARKIO_AUTH_SUSPENSION_REEMISSION_MAX_BATCHES` (default 50). Exit `1` or `3`: run it again; what was sent is skipped (`alreadyEmitted`).
3. **Check.** `SELECT count(*) FROM outbox_events WHERE event_type = 'UserSuspended' AND published = false` drops to 0 as the running auth-service publishes. In gamification, the suspended accounts leave the leaderboards.

Within 30 days (auth-service's inbox retention) a second run is a no-op; after that it sends the same event ids again, which consumers skip only while their own inbox still holds them, so do not schedule it.

## Environment variables

| Variable | Default | Purpose |
|----------|---------|---------|
| `PARKIO_ADMIN_BOOTSTRAP_ENABLED` | `false` | Allow one-time SUPER_ADMIN bootstrap |
| `PARKIO_ADMIN_BOOTSTRAP_TOKEN` | empty | Shared secret for bootstrap header |
| `PARKIO_RL_ADMIN_REPLENISH` / `BURST` | 20 / 40 | Gateway rate limit for `/api/v1/admin/**` |

## Deployment (Azure hosted-beta)

1. Pull release tag; rebuild **auth-service**, **gateway-service**, and **web** image.
2. Apply Flyway V20 on next auth-service start (`SUPER_ADMIN` role + `admin_audit_events`).
3. Bootstrap SUPER_ADMIN; disable bootstrap env.
4. Smoke: login as admin → `https://app.../admin` → users search → suspend with reason → audit shows event.
5. Confirm USER receives 403 on `/api/v1/admin/dashboard`.

## Rollback

- Frontend-only: redeploy previous web image (API remains compatible if unused).
- Backend: do not drop V20 in place; disable admin routes by redeploying gateway without admin rule only if emergency (prefer feature-flag via removing admin JWT roles instead).

## Known limitations

- No historical fake charts — dashboard uses live counts only.
- The dashboard's verified and unverified counts leave out accounts that are erased or being erased (erasure clears email verification, #809); the total and the status breakdown still include them.
- Parking/media/notification deep lists require new ADMIN list APIs (not added); use moderation case linkage and Grafana for ops.
- Grafana stays SSH-tunneled (not public).
- Gamification point editing is intentionally out of scope (ledger via moderation sanctions only).

## Security notes

- Authorization is server-side on every admin endpoint.
- Waitlist export/list/summary are served by the gateway's local `@RestController` and are enforced by `WaitlistAdminSecurityWebFilter` (WebFlux), not only by Spring Cloud Gateway GlobalFilters.
- Gateway strips client `X-User-*` and re-injects from JWT.
- Internal bootstrap never routed publicly.
- Audit APIs do not allow edit/delete.
- Passwords, token hashes, and raw refresh tokens are never returned.
- Waitlist admin/export never returns verification/withdrawal tokens or hash fields; CSV is confirmed-only with formula-injection escaping and `Cache-Control: no-store`.
- The confirmed CSV is filtered by confirmation date (`confirmedFrom` inclusive, `confirmedTo` exclusive; the old `createdFrom`/`createdTo` are refused with 400 `WAITLIST_EXPORT_FILTER_INVALID`). It is streamed in keyset pages of 1,000 rows, starts with a UTF-8 BOM, and stops at `PARKIO_WAITLIST_EXPORT_MAX_ROWS` (default 50,000). `X-Parkio-Export-Row-Limit`, `X-Parkio-Export-Matching-Rows` and `X-Parkio-Export-Truncated` report the cap; the admin page shows a notice when the export was truncated. The matching rows are counted when the export starts, so a row confirmed while it streams can appear in the file without being counted, and a row withdrawn meanwhile can be counted but missing from the file. The admin page saves the file with its UTF-8 BOM, and its date fields take local time.
- Waitlist subscriptions are not application accounts; do not treat confirmed waitlist rows as `UserRegistered`.
- Summary counts on `/admin/waitlist` are **global** (all statuses); table filters do not change those totals.
