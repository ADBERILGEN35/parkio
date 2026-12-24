# Disaster recovery runbook (R5.2)

Single-VPS hosted-beta recovery. This is **not** multi-region HA.

**Production data recovery is BLOCKED on the current code.** The restore entrypoints refuse
to decrypt or apply a backup into production because there is no verified erasure coverage
(`verifiedCoverage=false`): a restored copy could bring back accounts and data that users
have since erased. A supported, erasure-safe recovery path is open work (U02: signed erasure
checkpoints, off-host record store, restore consumer with an expose gate, measured drill).
Until it lands, the paths below that restore data are marked **BLOCKED** with the guard that
refuses them. Do not work around a refusal (for example by lowering the cutoff, editing a
stamp or restoring outside the scripts).

**Restoring a disk snapshot is a data restore too, and it is refused by default.** No script runs when
someone restores a snapshot, so this rule is the only thing that stops it. The one exception is the
loss of the production disk, with the owner's written approval, and the restored system stays closed
to users: see [Disk snapshot restore](#disk-snapshot-restore--blocked-by-default).

## Scenarios

| Scenario | Status on current code | Path |
|----------|------------------------|------|
| Bad deploy | **Refused while every app service is pinned (U13)** (no data restore); recovery is a forward fix | `scripts/rollback-hosted-beta.sh` (image tags, no DB restore). Since U13 the production list pins every app service, so it has nothing to re-point and refuses, exit 3, before anything changes ("image plan builds no service"). Its F-INV-3 refusals stay: the live schema has migrations the target release lacks, the digest pins it would start differ from the deployed release's, or the deployed release's recorded manifest is missing or unreadable (`parkio_assert_rollback_schema_compatible`). With the data restores below BLOCKED, the scripted recovery from a bad release is a forward fix: a deploy of corrected pins. A deploy of earlier pins is not an accepted rollback unless schema compatibility with the live databases is proven first |
| Data corruption (one DB) | **BLOCKED** | `restore-database.sh` refuses production apply: `parkio_restore_refuse_standalone_database` (it does not replay erasures) and `parkio_restore_refuse_unverified_production`, exit 3 |
| Full host loss | **BLOCKED** for data | `restore-hosted-beta.sh` refuses a non-dry-run production restore: `parkio_restore_refuse_unverified_production`, exit 3. Stamp preflight and `--dry-run` still run |
| MinIO only | **BLOCKED** | `restore-hosted-beta.sh --only minio` is refused: `parkio_restore_refuse_unsupported_production_scope` (restored objects would not get erasures applied), exit 3 |
| Disk snapshot of the production VM | **BLOCKED by rule**, with one emergency exception | No script is involved, so no guard refuses it: see [Disk snapshot restore](#disk-snapshot-restore--blocked-by-default) |
| Kafka/outbox poison | Supported | DLQ/outbox runbooks; no restore involved |

**One compose file set (CL-F12).**
- With the default hosted-beta profile, deploy, rollback and DR render `docker/compose.production.files` exactly, so they share one model: the production pins and settings.
- The rollback points the services that list builds back at the image tags its target manifest records, keeps this checkout's digest pins, and starts with `up --no-build`. Since U13 the list pins every app service, so there is nothing to re-point and the rollback is refused (exit 3). A pin moves back only by reverting its pin file and deploying; committed migrations are forward-fix only, so that is not an accepted rollback unless schema compatibility with the live databases is proven first.
- Start the stack only through those scripts, never with a hand-written `-f` list.
- `scripts/test-canonical-production-file-set.sh` checks the file set.
- **The rollback schema gate (F-INV-3, owner decision 2026-10-05).**
  - **What it compares.** For each service the rollback re-points, every Flyway script that the deployed release's manifest lists in `migrationVersions` must also be in the target's list. It compares script names, not a maximum version.
  - **Digest pins.** On hosted-beta and azure-hosted-beta the rollback also starts this checkout's digest pins. A pinned image's migrations are recorded nowhere, so the rollback keeps the deployed release's pins: it refuses (exit 3) when this checkout's pins differ from the record's `pinnedImages`, or when the record has none. Roll a pin through a deploy, then roll back.
  - **Where the live schema comes from.** A deploy or a rollback records the manifest of the release it starts, before any container starts, outside any checkout, in one directory per host that every deployer shares (`deployed-manifest.json`):
    - invite-production: in its runtime root, `/opt/parkio/invite-production`;
    - hosted-beta and azure-hosted-beta: in `/var/lib/parkio/<profile>`. Every user who deploys or rolls back on the host must be able to write it, for example after `sudo install -d -m 2775 -g <deployers group> /var/lib/parkio/hosted-beta`. A live deploy or rollback refuses (exit 3) before it changes anything when it cannot;
    - local-dev (`--no-hosted-beta-overlay`, a developer machine): under `${XDG_STATE_HOME:-~/.local/state}/parkio/local-dev`.
    `PARKIO_DEPLOY_STATE_DIR` overrides them, and the scripts say so. `deploy-artifacts/current.json` is not used.
  - **Record order.** A rollback records its target, with the pins that run, before it activates a release or re-points an image. When it cannot, nothing has changed. When a later step fails before the start, the previous record is restored.
  - **Fail-closed.** A missing, unreadable or malformed record or target refuses the rollback with exit 3, before anything changes. There is no override.
  - **First rollback after this change.** Until a deploy made with this change has recorded its manifest, a live rollback is refused. On hosted-beta that first deploy needs the host directory above. Dry runs do not exercise the gate, and say so.

The refusals live in `scripts/lib/restore-safe-preflight.sh` and are explained in
[restore-safe-preflight.md](restore-safe-preflight.md). The only restores the scripts allow
are synthetic, destination-bound isolated fixtures (`--isolated-fixture` with a matching
ticket) and the separately authorized isolated drill in
[restore-drill-01-isolated-database.md](restore-drill-01-isolated-database.md), which does not
start any application.

## Per-service acceptable rollback (N-16)

Pinned application images on the hosted-beta production file set
([docker/compose.production.files](../../docker/compose.production.files)).
Current and prior digests below are copied from the pin files; they are not invented.
The current digests are the 73e0d8428b97 release pins; each prior digest is the rollback named in that service's pin
record: the previous pin, from the 2d0258b44c74 release (#1143).
**Acceptable rollback** means an immutable prior digest that operations may treat as a recovery
target without a separate schema-compatibility proof. When no prior registry digest exists, or
the pin file labels the prior image unusable, the cell is **none / forward fix**.

Committed Flyway migrations are forward-fix only for every service that owns a database.
scripts/rollback-hosted-beta.sh refuses while every app service is digest-pinned (U13, exit 3).
Re-pointing any service to an earlier image remains **not an accepted rollback** unless schema
compatibility with the live databases is proven first (F-INV-3 above).

| Service | Pin file | Current digest | Prior digest recorded in pin comments | Acceptable rollback | Schema / notes |
|---------|----------|----------------|---------------------------------------|---------------------|----------------|
| gateway-service | [gmp-release-pins](../../docker/docker-compose.gmp-release-pins.yml) | ghcr.io/adberilgen35/parkio/gateway-service@sha256:9fd54b75f3ed6300d4479ea927bda363acd57b617861dee7548babbe24c192db | ghcr.io/adberilgen35/parkio/gateway-service@sha256:7761610f50863faec4a622fb5bde0550888fc1fb484164b713fcd776634fe648 | **none / forward fix** | Prior live digest exists; not an accepted automatic rollback without schema proof. First in release order. An image before #1152 mails the waitlist without a daily limit, also to people who still wait for their queued mail. One before #1162 does not start while the waitlist's database is away. |
| media-service | same | ghcr.io/adberilgen35/parkio/media-service@sha256:b65be2a2387e2c7c08c8bd4fa13a4783e56eaa65708ad99f693a725a65f05fb9 | ghcr.io/adberilgen35/parkio/media-service@sha256:8327525dc131d1a6f63159c5bae84797e830594437ebeff7b59ab679f6c133a3 | **none / forward fix** | Prior live digest exists; not an accepted automatic rollback without schema proof. Before parking-service in release order: an image before #1047 acknowledges `ParkingSpotDeleted` and keeps the photo. Once `PARKIO_PARKING_RETENTION_ENDED_SPOTS_DRY_RUN` is off, set it to true again and let parking-service's outbox and the consumer group `parkio.media.spot` run empty before rolling back past #1047. |
| parking-service | same | ghcr.io/adberilgen35/parkio/parking-service@sha256:a3a08aa23c00a10e7cebbe168a5fa34aa1f0f9d348af121a46c620a378713a94 | ghcr.io/adberilgen35/parkio/parking-service@sha256:45905f7fe9bd5850b66edce2eff3880597d7b9673b89e9b47dabc619fdc50525 | **none / forward fix** | Prior live digest exists; not an accepted automatic rollback without schema proof. Images before 55cd9d16222f are not a recovery target: they are behind the live schema since V44 (#837). An image before #917 leaves moderator rejections without their penalty (#1042). An image before #969 lacks the photo-use endpoint: media-service then answers 503 to every photo delete. Once `PARKIO_OUTCOME_HISTORY_RETENTION_DRY_RUN` is off, an image before #1045 starts the trust of reporters with deleted outcomes over. An image before #1088 alarms for every İZUM gap again, the known ones included. An image before #1104 keeps the moderator's id on rejected spots when it erases that account: repeat the update of V63 by hand after the next step forward. After moderation, media and gamification in release order. An image before #1157 counts no claims, keeps the spot when its owner says "I left", shows a withdrawn spot as expired, ends sessions at 72 hours and leaves the claims of a deleted account until a newer image has run for two days. The database does not go back with it: only `scripts/parking-database-upgrade.sh return` does that, and only before `finish`. |
| user-service | [app-release-pins](../../docker/docker-compose.app-release-pins.yml) | ghcr.io/adberilgen35/parkio/user-service@sha256:39099bf8b7474ea1443ea13b1dc5f879ddd12751c8fdc1b13bf86278bdf2f620 | ghcr.io/adberilgen35/parkio/user-service@sha256:56a36eddd1902455cdfe8922b7b12627006499cb5f347c5babab9a4face8e43b | **none / forward fix** | Prior live digest exists; not an accepted automatic rollback without schema proof. |
| gamification-service | same | ghcr.io/adberilgen35/parkio/gamification-service@sha256:afc71e217d168379c083b427965684bf077fabd2ac62ac96e797646ff9b066fa | ghcr.io/adberilgen35/parkio/gamification-service@sha256:13562814226828569f23412895660bd75cecb6f858f8b3415ea638379fc94fed | **none / forward fix** | Prior live digest exists; not an accepted automatic rollback without schema proof. An image before #963 is no way back once an appeal has been accepted. An image before #1042 sends a second notice again when the applied rejection arrives before the moderator's decision, and in the other order as long as no image before #1042 has handled an applied rejection (table `event_producer_milestones` is empty); the points are taken once either way. Before parking in release order. |
| notification-service | same | ghcr.io/adberilgen35/parkio/notification-service@sha256:31009442c2590c5cabb11e06746277559ff655b57c2954a3ab4462b0f39b29ed | ghcr.io/adberilgen35/parkio/notification-service@sha256:5c1d3c74be3aa58df00c8181f8f506350054d5613407f3682c69853b70c4a3e7 | **none / forward fix** | Prior live digest exists; not an accepted automatic rollback without schema proof. Before web in release order. |
| moderation-service | same | ghcr.io/adberilgen35/parkio/moderation-service@sha256:a02125b85411eaacf2f2addeaaf85aa51334ecbffe86fe29b7f6181c576fae90 | ghcr.io/adberilgen35/parkio/moderation-service@sha256:46d7b2219e4967fa962aae807fefd929ef589b69aa3b13567f030516d5a7a468 | **none / forward fix** | Prior live digest exists; not an accepted automatic rollback without schema proof. Images before 55cd9d16222f are not a recovery target: they cannot load `EXPIRED` cases (#835), and images before 3e2a5ec45fa3 cannot load `AI_UNCERTAIN` cases either (#823). The schema check catches neither. Rolling it back past #993 while an auth-service with #988 runs reopens a gap: roll auth-service back with it, or first; and publish or accept the loss of unpublished `ModerationDecisionReversed` outbox rows before that (#964). With an image before #1047 parking-service's ended-spot retention deletes nothing. An image before #1100 leaves the case of a spot open that the automatic check refused (lifecycle runbook). Before parking and auth in release order. An image before #1165 shows a case about the person who shared a spot as an ordinary account case. When an administrator's account is deleted while it runs, their id stays in `sharer_case_links.opened_by` until `ErasureBackfillJob` runs without its dry run. |
| ai-validation-service | same | ghcr.io/adberilgen35/parkio/ai-validation-service@sha256:a94f339f1d23520bf0d10f87a0fa6d7c3ef2b90fe7e408db9b9bd3af2931d177 | ghcr.io/adberilgen35/parkio/ai-validation-service@sha256:11689a584db4bbf46766014e7668a2fb0868fe27ba4fa269d074b6a7eb20b86c | **none / forward fix** | Prior live digest exists; not an accepted automatic rollback without schema proof. An image before #1059 can stay stuck after one dropped connection to the Claude API: every later photo check fails until a restart. If `AiVisionCircuitBreakerOpen` stays with category `timeout` while the provider is up, restart ai-validation-service. |
| analytics-service | same | ghcr.io/adberilgen35/parkio/analytics-service@sha256:00141629246057310cd9027fafc24358e7ee71d07e1641e1f7847e69a5145383 | ghcr.io/adberilgen35/parkio/analytics-service@sha256:b70bb4150fbc93f613a85b5592ed78718d5587402d2552dd66ac1281dc8450ab | **none / forward fix** | Prior live digest exists; not an accepted automatic rollback without schema proof. |
| auth-service | [auth-release-pin](../../docker/docker-compose.auth-release-pin.yml) | ghcr.io/adberilgen35/parkio/auth-service@sha256:41a42463f733705bb8a7bddea1a2437f7d2c89da0cf2ce783a1597c76f32dc3c | ghcr.io/adberilgen35/parkio/auth-service@sha256:01924b2fe4be9d2078ce521bf383e69e1486da511c11a251a0368167529aa433 | **none / forward fix** | Prior live digest exists; not accepted without schema proof. Needs PARKIO_LOGIN_THROTTLE_HMAC_KEY. An image before #988 dead-letters `UserSessionsRevoked` outbox rows after 10 attempts, and nothing sends them again by itself. An image before #1037 leaves the moderation case in the audit rows of an account whose deletion completes while it runs: after rolling forward, clear `caseId` and `caseReason` in `metadata_json` and the column `reason` by hand, in the `admin_audit_events` rows with `"origin":"MODERATION"` about that account and in those it decided. Two texts of the web admin pages are wrong with such an image (#1044). An image before #1096 has no clean-up of audit rows; rows it has cleared stay cleared. After gateway and moderation, before web in release order. An image before #1152 sends mails and takes registrations without the limits of today, and does not take back the suspension of a SUPER_ADMIN that it refused. |
| web | [web-release-pin](../../docker/docker-compose.web-release-pin.yml) | ghcr.io/adberilgen35/parkio/web@sha256:dfd0d2bd8074482dc5fece76116711c6c36e010764fa0f46dbdd700f9ec32ab0 | ghcr.io/adberilgen35/parkio/web@sha256:4c7a3ec59a5bac1c2837d0114c6278a04b3124d66bd1d1a64ef6cb90fc94a2f3 | **none / forward fix** | Prior live digest exists; no owner-approved rollback target is recorded. Do not pin 8d9bfca4 (CI synthetic MapTiler key) or a digest that predates #324, such as aacf9dc9. From 69232b0e780e on the image registers a service worker (#1007): an earlier image leaves it in browsers, so the undo is a web build with `VITE_SERVICE_WORKER_MODE=unregister`: change that default in the web Dockerfile, then build, publish and pin a new candidate. Last in release order. From a234b6da83f2 on the page calls the API on its own host (#1033): with an earlier image browsers use the API-host cookie again, so signed-in users sign in once more or return to the session from before the switch. |

When pin digests change, update this table, and the release named above it, to match the pin files. Keep **Acceptable rollback** as **none / forward fix** unless an owner-approved, schema-proven immutable target is recorded.

## RPO / RTO

**No production RPO or RTO is offered.** Design matrix for the remaining production recovery coverage gap (F-27 / #365): [f27-production-recovery-coverage-design-matrix.md](f27-production-recovery-coverage-design-matrix.md). Custody / platform preference (2026-10-21): [erasure-evidence-key-custody.md](erasure-evidence-key-custody.md), [n02-gcs-evidence-store-compatibility.md](n02-gcs-evidence-store-compatibility.md). Isolated #296 evidence is not production acceptance; D-DP1 and #104 HOLD remain. Backups run nightly, but while production restore is
BLOCKED no recovery time or recovery point can be promised. The U02 measured, disposable
full-recovery drill (host/state loss → fresh environment → erasure-safe recovery) has run; its
numbers are below, with the conditions they were measured under, and describe that drill only.
Proposed targets awaiting operator review are in
[backup-restore-readiness.md](backup-restore-readiness.md) §9; they are not commitments. RPO/RTO
approval remains NOT APPROVED ([backup-restore.md](backup-restore.md)).

**Measured disposable full-recovery drill (U02).** `scripts/recovery-drill.sh` (workflow
`recovery-drill.yml`) runs, on disposable infrastructure with synthetic data: a backup, erasures
after it, host loss, a fresh isolated environment and the stage-4 recovery
([restore-safe-preflight.md](restore-safe-preflight.md), Stage-4 isolated recovery). Its report
gives per-phase timings:
- RTO: from the end of the host loss to the expose gate OPEN on a COMPLETE replay;
- RPO (data): host loss minus the backup's stamp time;
- RPO (erasures): durably recorded erasures the replay did not apply.

Measured by the CI drill on the reviewed #296 head (run
[37634422144](https://github.com/ADBERILGEN35/parkio/actions/runs/37634422144), 2026-10-07, head
`fad96778`, PASS 46/46 checks):

| Measure | Value | Conditions |
|---------|-------|------------|
| RTO | 234 s (3 min 54 s) | End of host loss to the expose gate OPEN, through the fresh isolated environment (9 s), four negative evidence variants (15 s), the verified restore of 10 databases and the media bucket (91 s), starting the eight participants and the replay to COMPLETE (115 s) and the checks. It **includes the drill-only phases**: the negative variants and the checks (about 20 s). It **excludes the image build** (1081 s in this run), done before the host loss |
| RPO (data) | 165 s | **The drill's own backup-to-loss interval** (host loss minus the backup's stamp time), **not a production RPO**: in production the interval depends on the backup schedule and when the loss happens. Everything written after the backup is lost; in this drill that is only the two later erasures, which the evidence replays |
| RPO (erasures) | 0 | Durably recorded erasures the replay did not apply: none of the three. **Relative to the trusted evidence set only** ("erasure coverage verified through sequence 4": a checkpoint plus a pending record above it). No time-based coverage and no absence of later erasures is claimed |

Conditions of the run:
- **Runner:** GitHub-hosted ubuntu-24.04 with 4 vCPU and 15.6 GiB; Docker 28.0.4, Compose 2.38.2.
- **Images:** built from the head, never pushed. MinIO and mc are the pinned GHCR images. The databases run postgres:16.4-alpine, and postgis/postgis:16-3.4 for parking and for the isolated target.
- **Data:** synthetic. Four users, one row per participant and one media object each. Three were erased: one before the backup, two after it.
- **Evidence:** a single-node off-host evidence store (MinIO with object lock), exported as a bundle by the test-scope drill tool. A production export procedure is a later owner decision.

These numbers describe the isolated drill only, at this data volume. Real volumes, a production
host or a managed database would differ, so they are not a production commitment: production
recovery stays BLOCKED, `verifiedCoverage` stays false, and Slack replay and the NR budget
(#101/#103/#104, HOLD) are not covered. Re-measure with the drill when its executable inputs
change.

| Asset | Recovery on current code |
|-------|--------------------------|
| Postgres (10 service DBs) | BLOCKED (see Scenarios); isolated drill only |
| MinIO media | BLOCKED (see Scenarios) |
| Production VM disk (snapshots) | BLOCKED by rule, with one emergency exception (see Scenarios) |
| Kafka topics | Not backed up. The relays send only the outbox rows that are not published yet; a published event that no consumer had read is lost |
| App images | Rollback by image tag / digest (no data restore) |

## Incident response while data recovery is BLOCKED

Data loss or host loss is at least SEV-1 ([incident-management.md](incident-management.md)).

1. **Contain.** Keep the affected services stopped or in maintenance. Do not bring an empty or
   partially restored stack back to users.
2. **Preserve evidence.** Keep the backup stamps (local and offsite) untouched: no re-sealing,
   no `COMPLETE` edits, no pruning. Record the git SHA, the stamp names and their `COMPLETE` /
   `SHA256SUMS` state, the time of the incident and what failed. Keep a failed production disk too:
   it may hold the only complete list of erased accounts. Do not restore a disk snapshot, not even to
   look at the data, unless the
   [emergency exception](#emergency-exception-loss-of-the-production-disk) applies.
3. **Escalate.** Page the incident commander and the data/privacy owner. Restoring user data
   needs an explicit decision, and on the current code there is no supported way to carry it
   out in production.
4. **Isolated copies stay unexposed.** A copy restored for investigation (isolated drill or
   synthetic fixture) must never receive user traffic, start publishers, schedulers, relays or
   Slack, or be promoted to production.
5. **Unknown erasure tail = no exposure.** If it cannot be proven which erasures happened after
   the backup was taken, the copy must stay unexposed. Applying erasures "later", after users
   are back on a restored copy, is not an accepted procedure.

## Full host rebuild (outline)

1. Provision VPS (see `docs/operations/runtime-sizing.md`) with a new, empty disk, not one made from a
   production snapshot ([Disk snapshot restore](#disk-snapshot-restore--blocked-by-default)).
2. Install Docker and follow the [fresh-host procedure](registry-pull-recovery.md#fresh-host-procedure): checkout of the
   last pin commit, cosign, registry sign-in with the recovery credential, `docker/.env.azure-hosted-beta` from the
   secrets store, and all images. Every image is pinned by digest, so none is built on the new host.
3. Copy the backup set from the bucket. The new VM needs the `gcloud` CLI and an attached service
   account that may read the bucket (`roles/storage.objectViewer`; the nightly upload also needs
   `roles/storage.objectCreator`) and the access scope `cloud-platform`, because the default scope of a VM only
   reads storage, see [backup-runbook.md](backup-runbook.md#google-cloud-storage-offsite-gcs).
   This pulls one stamp into a new directory and verifies `SHA256SUMS` and `COMPLETE`:
   `PARKIO_ENV_FILE=docker/.env.azure-hosted-beta scripts/backup-offsite-pull.sh --stamp <stamp> --dest /var/backups/parkio/<stamp>`.
4. Run the stamp preflight only:
   `restore-hosted-beta.sh --manifest <stamp>/backup-manifest.json --dry-run`.
5. **Stop.** Restoring the data into production is BLOCKED (see Scenarios); follow the incident
   response above. Do not start the application stack on empty databases for users.

## Evidence to keep

- `backup-artifacts/backup-*.json`
- `deploy-artifacts/deploy-*.json`
- Weekly `restore-drill.sh` CI result
- Post-incident: note git SHA, manifest timestamps, and root cause

## What backups do NOT cover

- In-flight Kafka messages not yet in outbox
- Ephemeral Redis state
- Grafana/Prometheus historical data (rebuilt from scratch)
- Secrets in `docker/.env.azure-hosted-beta` (store separately)
- SPA static assets in the `web` image (rebuild from git at known SHA)
- Container images: pulled again from GHCR with the recovery credential
  ([registry-pull-recovery.md](registry-pull-recovery.md)); every app service is pinned by digest

## Exact commands

### Bad deploy (no data loss) — forward fix; the rollback is refused while every app service is pinned

Since U13 the production list pins every app service, so `scripts/rollback-hosted-beta.sh` refuses
(exit 3, "image plan builds no service") before anything changes: there is nothing to re-point.

Recover with a forward fix: merge the corrected pins through a reviewed pin PR, then fetch, pull and
start them on the host as in
[Rollback Checklist](../../HOSTED-BETA-RUNBOOK.md#rollback-checklist). Committed migrations are
forward-fix only, so a deploy of earlier pins is not an accepted rollback unless schema compatibility
with the live databases is proven first.

### Non-root volume gate on a fresh DR host (R-05 / #414)

When `scripts/parkio-prod-compose.sh up` includes the Civo non-root overlay, the volume gate runs
first. On a **fresh host** Postgres and Redis volumes may plan as `ABSENT` (`absent_bringup=self-init`)
and the first `up` initialises them. **MinIO** plans as `ABSENT` with `absent_bringup=init-chown` and
the gate **refuses** until `scripts/nonroot-volume-migration.sh init-absent --project <name> --service
minio --confirm-project <name> --evidence-dir <dir>` has created and chowned the empty
`minio-data` volume (synthetic/DR evidence only). `NEEDS_CHOWN` on existing data still blocks until
`apply` (or owner break-glass `PARKIO_SKIP_NONROOT_VOLUME_GATE=I_ACCEPT_UNMIGRATED_VOLUMES`). See
`docs/operations/nonroot-volume-migration.md` and `scripts/fresh-host-nonroot-drill.sh`.



### Single database corruption — BLOCKED

`restore-database.sh <service> <dump> --recovery-cutoff <ISO-8601-UTC>` exits 3 before decrypt
or apply on production (`parkio_restore_refuse_standalone_database`,
`parkio_restore_refuse_unverified_production`). Follow the incident response above.

**Gamification and user-service (U12): an operational limitation, not a guard.**
- **Invariant.** user-service's gamification projection keeps a per-value version. It needs
  gamification's restored row versions to be at least the ones user-service holds:
  - `user_level_progress.version` ≥ `points_version` and ≥ `level_version`;
  - `trust_scores.version` ≥ `trust_version`.
- **Backup order.** `scripts/backup-databases.sh` dumps `user` before `gamification`, which keeps
  that invariant between the two dumps. The order comes from its `SERVICES` list; it is not
  enforced or tested.
- **Unsupported.** Until a reviewed procedure exists to reconcile or reset user-service's projection
  versions, never:
  - restore or roll back the gamification database alone, or to an older backup set than the user
    database;
  - let events produced after the backup reach the restored user-service, through a DLT redrive, a
    consumer offset reset, or a consumer whose committed offset is older than those events.
- **No consistency claim.** A restore from one backup set is not claimed to give a consistent
  projection. See "Backup and restore ordering (U12)" in `docs/architecture/event-contracts.md`.
- **Coordinated restore prerequisite (U12-R decision, 2026-10-12).** If a production data restore
  is ever unblocked, the user and gamification databases are restored together from the same
  backup set, whose dumps run user before gamification. No event produced between that backup and
  the restore may reach the restored user-service: not through a DLT redrive, a consumer offset
  reset, or a consumer whose committed offset is older than those events and reads them normally.
  This is the only supported way. It is a precondition, not a consistency guarantee, and no
  procedure exists to reconcile or reset user-service's projection versions.

**Notifications switch (#721): re-queue it when notification-service's copy lags.**
- **What lags.** notification-service gates every push on its own copy of each user's
  notifications switch, built from the `NotificationsSwitchChanged` events user-service queues in
  its outbox (#666); the change with the latest `occurredAt` wins. The copy can lag the switch
  after a restore of either database, after an event left in the dead-letter topic, after a
  rollback of user-service alone, or when more than 7 days pass between the two deploys (the topic
  keeps 7 days).
- **Re-queue.** `scripts/notifications-switch-resync.sh` queues one event with the current switch,
  for every user or for one user (`--auth-user-id <uuid>`), in user-service's own outbox, with one
  `outbox_recovery_audit` row (`SWITCH_RESYNC`) each. It reads and writes only user-service's
  database. The relay publishes the events as usual; each carries the time the run started, so
  notification-service applies it as the latest change, and its inbox drops duplicates. Erased
  users are left out. `preview` runs each batch and rolls it back:

  ```bash
  PARKIO_ENV_FILE=docker/.env.azure-hosted-beta scripts/notifications-switch-resync.sh preview --all-users
  PARKIO_ENV_FILE=docker/.env.azure-hosted-beta PARKIO_OPERATOR=<operator> scripts/notifications-switch-resync.sh queue \
    --all-users --reason "<incident or ticket>" --yes
  ```

- **Batches and drain time.** `--all-users` commits one transaction per 500 users
  (`--batch-size`, at most 5000) and pauses 5s between batches (`--pause-seconds`). The relay
  publishes at most about 100 events a second, oldest first, so a batch of 500 takes about 5s to
  go out. The other events user-service queues meanwhile, erasure acknowledgements among them,
  then wait about one batch instead of the whole run. 10k users take about 100s to queue, in 20
  batches, and at least as long to publish. A shorter pause or a larger batch makes those events
  wait longer. If a run stops part way, the batches it printed are committed; running it again queues
  every user again, which is harmless.
- **What it sets.** notification-service ends up with user-service's switch as it is when the
  command runs, also where user-service is the older side. After a restore of user-service alone,
  users who turned pushes off after the backup start getting pushes again, until they switch off
  again or the command runs again from a newer user-service state. Weigh that before running it
  after such a restore. On production, pass `--target production`; the command refuses it without
  `PARKIO_CONFIRM_PRODUCTION=I_UNDERSTAND`.
- **Changes while it runs.** The command takes the event time first, waits 5s for switch changes
  already in flight to commit, and only then reads the switch. A change user-service timestamped
  before the event time is part of the value queued only if it committed within that wait. If a
  switch change took longer to commit, for example while user-service or its database was slow,
  run the command again for that user (`--auth-user-id`). A change timestamped after the event time
  has its own, newer event, which wins.

### Full stack restore (same or new VPS) — BLOCKED for data

Only the stamp preflight runs:

```bash
cd /opt/parkio
PARKIO_ENV_FILE=docker/.env.azure-hosted-beta ./scripts/restore-hosted-beta.sh \
  --manifest /var/backups/parkio/<stamp>/backup-manifest.json --dry-run
```

A non-dry-run restore exits 3 (`parkio_restore_refuse_unverified_production`), even when the
recovery cutoff equals the stamp clock.

### MinIO-only restore — BLOCKED

`restore-hosted-beta.sh ... --only minio` exits 3
(`parkio_restore_refuse_unsupported_production_scope`).

### Disk snapshot restore — BLOCKED by default

The production VM's disk is snapshotted daily, and each snapshot is kept for 14 days. The Docker
volumes are on that disk, so every snapshot restore brings user data back, with every account erased
since the snapshot, exactly like a backup.

**The rule.** Restoring from a production disk snapshot counts as a production data restore. It is
refused, like the restores above, until verified erasure coverage exists (`verifiedCoverage` is
`false` today). Outside the exception below, do not:
- create a disk, an image or a VM from a snapshot, or replace the production disk with one;
- attach such a disk to any host to copy files, volumes or a database out of it.

**What enforces it.** Only this rule; no script checks it. Whether snapshots should also leave the
data out, or be restorable by fewer people, is still open in #365
([decision memo](../architecture/n02-production-recovery-coverage-decision-memo.md), D5: S-B and S-C).

#### Emergency exception: loss of the production disk

**Today this can save the data, but it cannot reopen the site.** After a total loss of the disk, no
complete list of the accounts erased since the snapshot survives (see "The list" below).

**When it applies.** Only when the production disk is lost or has failed and cannot be repaired. It
does not cover:
- an outage, a failed boot or a bad OS change that can be repaired;
- convenience, looking at data, or drills (drills use synthetic data);
- copying data to another environment;
- a restore by the scripts: they keep refusing.

**Another VM is not covered.** The exception replaces the disk of the existing production VM. D-DP1
forbids moving real production backups "onto another host"
([f27 design matrix](f27-production-recovery-coverage-design-matrix.md) §5). Whether production itself
may be rebuilt on a new VM is a question for counsel first
([decision memo](../architecture/n02-production-recovery-coverage-decision-memo.md), D1, question 10).

**Conditions, all required:**
1. **Approval to restore.** The owner approves this incident's restore in writing, before it starts. The
   record names the snapshot and its time, the reason, and who does the work.
2. **Closed.** The restored system takes no user traffic and sends nothing out: no schedulers,
   notifications, e-mail, Slack or event relays.
3. **Erased again.** Every account erased after the snapshot is erased again in every service, media
   files included, and checked.
4. **Approval to open.** The owner then approves opening the system, also in writing.

**The list of accounts erased after the snapshot**

| Source | What it gives |
|---|---|
| `erasure-tombstones.json` in offsite backup stamps newer than the snapshot | **Partial.** Erasures up to about the time of that nightly backup. Later ones are missing |
| `erased_user_tombstones` in the auth database on the failed disk | Complete, but only if that database can still be read intact. A lost disk has none |
| Erasure evidence store | **Nothing.** It is off in production (#365) |
| The other services' tombstones, and Kafka | On the same disk, so lost with it |
| Logs | **Nothing usable.** auth-service logs an erasure's request id, not the account |

A partial list is not enough, and neither is a list compiled by hand. Until the list is complete, the
restored system stays closed. How long such a closed copy may be kept is part of the same question for
counsel.

**Steps, and what the repository supports today**

| Step | Supported |
|---|---|
| Keep the failed disk and the offsite stamps unchanged | Yes: do not delete or prune them |
| Record the approval to restore | Yes: in writing, in the incident record |
| Start from the snapshot with everything closed | **Not yet supported.** The containers restart with Docker (`restart: unless-stopped`), so booting the disk normally starts Caddy on ports 80 and 443, the schedulers and the relays. The backup cron job would run too. No tested procedure prevents this |
| Download the newer stamps' lists | **Only on the production VM,** so it waits for the step above: elsewhere it would move a real backup onto another host (D-DP1). `scripts/backup-offsite-pull.sh` downloads and checks a whole stamp ([backup runbook](backup-runbook.md)); do not decrypt its dumps |
| Read the list from the failed disk | **Not yet supported** |
| Erase the accounts again and check them | **Not yet supported in production.** The stage-4 replay does it, but only for an isolated restore with trusted evidence ([restore-safe-preflight.md](restore-safe-preflight.md)) |
| Open the system | Only when all four conditions are met |

Do not improvise the steps that are not supported. Two traps:
- **The older replay is not enough** (`parkio_replay_erasure_tombstones`, then
  `POST /internal/erasure/replay`). It misses accounts that were not `ACTIVE` in the snapshot, such as
  suspended ones. An auth-service without the fix in #857 also leaves the other accounts' data in the
  other services.
- **Starting the normal event relay sends more than erasures.** It also publishes every event that was
  waiting when the snapshot was taken.

## Contacts / secrets (owner)

- `docker/.env.azure-hosted-beta` on the VPS (not in git)
- Slack/webhook URLs for alerts
- `BACKUP_ENCRYPT_PASSPHRASE` if encryption enabled
- Access to the backup bucket in Google Cloud: no stored credential, the VM's attached service account has it
- Registry read-only recovery credential `parkio-ghcr-readonly` (user, token, expiry; custody:
  repository owner; see [registry-pull-recovery.md](registry-pull-recovery.md))
