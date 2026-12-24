# scripts

Scripts for operators, developers and CI. What a script needs, and what it refuses, is in its first lines.
`test-*` and `test_*` are the tests of the others; CI runs them. `*invite-production*` belongs to an installation
on Azure of August 2026 and `pp-01b-*` to trials for it; neither is in use.

## Production

Run them on the host, in `/opt/parkio`. The steps around them are in the
[operations pages](../docs/operations/README.md).

| Script | Purpose |
|---|---|
| `parkio-prod-compose.sh` | **The** way to use Docker Compose in production: the production file set, the host's overlays and the checks before a start. `PARKIO_ENV_FILE=docker/.env.azure-hosted-beta scripts/parkio-prod-compose.sh <command>`. |
| `preflight-hosted-beta.sh` | Checks an env file before anything is built or started: placeholders, weak or repeated secrets, addresses, switched-off protections. |
| `validate-hosted-beta-compose.sh` | Renders the Compose model of an env file without starting anything. |
| `smoke-hosted-beta.sh` | Gateway/auth/parking/notifications/gamification smoke (no fakes), signed in as the seeded account. Production has none: `PARKIO_DEPLOYMENT_PROFILE=azure-hosted-beta ./scripts/smoke-hosted-beta.sh --no-account`. |
| `registry-recovery-images.sh` | The images that production pins and that Parkio publishes: `list` them, `pull` and check them with a given login. |
| `install-cosign-pinned.sh` | Installs the version of cosign that the repository pins, after a check of its checksum. |
| `outbox-deadletter-recovery.sh` | Private operator tool to inspect, retry, bulk retry, or acknowledge outbox dead-letter rows with durable DB audit rows. |
| `kafka-dlt-redrive.sh` | Private operator wrapper for the Java Kafka DLT redrive tool. Dry-run by default; preserves Kafka headers and caps redrive batches. `--in-docker` runs the built tool in the stack's network, for the production host. |
| `parking-database-upgrade.sh` | Moves parking's database to the image that its pin names, and back ([runbook](../docs/operations/parking-database-upgrade-runbook.md)). |
| `notifications-switch-resync.sh` | Private operator tool to re-queue the current notifications switch, for all users or one user, through user-service's outbox, when notification-service's copy lags (#721). All users go in batches of 500 with a pause between them; `preview` rolls back; `queue` writes one audit row per event. See the disaster-recovery runbook. |
| `create-registration-invite.sh` | Creates one registration invite while registration is by invitation. |
| `bootstrap-super-admin.sh` | Makes an existing account the first SUPER_ADMIN ([ADMIN-PANEL.md](../docs/operations/ADMIN-PANEL.md)). |
| `nonroot-volume-migration.sh` | Moves the owner of the volumes to the users that the containers run as ([runbook](../docs/operations/nonroot-volume-migration.md)). |
| `install-civo-alert-slack-webhook.sh` | Puts the Slack address for alerts into the env file without showing it. |
| `alerting-live-backup-stale-acceptance.sh` | Sends one real `BackupStale` alert to Slack and checks it. Only with an approval of its own ([page](../docs/operations/alerting-live-backup-stale-acceptance.md)). |
| `probe-ispark-access-windows.sh` | Run on a candidate VPS: one GET of the İSPARK feed every 5 minutes through one evening and one night access window, with a summary per window (#523). See the municipal source runbook. |
| `probe-municipal-egress.sh` | Asks the open data addresses of the cities from the place where it runs. |

## Backup and restore

| Script | Purpose |
|---|---|
| `run-production-backup.sh` | What cron calls every night: the backup with the settings of the production env file. |
| `backup-hosted-beta.sh` | Orchestrate DB + MinIO backup, manifest, and Prometheus metrics. |
| `backup-databases.sh` | Dump every service DB (`pg_dump` via `docker exec`); optional AES-256 + offsite upload. |
| `backup-minio.sh` | Mirror the MinIO media bucket via `mc` (runs as the invoking user with umask 077: the plaintext mirror stays private until it is sealed). |
| `backup-offsite-pull.sh` | Downloads one backup from the offsite storage and checks its checksums. |
| `backup-dated-acceptance.sh` | Checks one backup in five steps, from the local files to a restore, and records the result ([page](../docs/operations/backup-dated-acceptance.md)). |
| `verify-backup.sh` | Prove a dump restores cleanly into a disposable temp DB (live data untouched). |
| `restore-hosted-beta.sh` | Restore from a backup manifest (databases and/or MinIO). Production apply is refused without verified coverage. Isolated apply requires the orchestrator ticket. |
| `restore-database.sh` | Restore ONE service DB from a dump (destructive; guarded by a confirmation prompt). |
| `restore-isolated-fixture.sh` | Disposable orchestrator that establishes restore targets and issues a destination-bound ticket. Restore entrypoints will not self-authorize. |
| `restore-drill-01.sh` | Restores the databases of one downloaded backup into a database of its own, on another machine ([page](../docs/operations/restore-drill-01-isolated-database.md)). |
| `restore-drill.sh` | Local or CI stack only (`PARKIO_DRILL_CONFIRM=local-or-ci`), never a production host: it writes test rows into the databases it runs on. Seed canary → backup → restore → assert data **and** parking's PostGIS objects survive. Runs in CI (`backup-restore-drill.yml`). |
| `restore-drill-minio.sh` | Local or CI stack only: backup and restore of made-up photos, with checksums. |
| `restore-drill-offsite.sh` | Local or CI stack only: an encrypted backup goes to an offsite storage and comes back. |
| `restore-drill-failure-modes.sh` | Local or CI stack only: a restore must fail for each kind of broken input. |
| `recovery-drill.sh` | Disposable machine only: loss of a host and the recovery of everything, measured. |
| `recovery-replay.sh` | Applies the recorded deletions of accounts to a restored copy; part of the recovery drill. |
| `fresh-host-nonroot-drill.sh` | Starts each service with a volume on an empty machine, as the user that production uses. Needs Docker. |
| `generate-durable-erasure-evidence-fixtures.py` | Writes the test data that the Java and Python readers of the deletion records share. |
| `lib/backup-common.sh` | Shared backup helpers (sourced, not run directly). |

## Local stack and CI

| Script | Purpose |
|---|---|
| `build-all.sh` | Build and test every service via the Gradle wrapper.|
| `run-service.sh` | Run a single service locally (`run-service.sh auth-service`). |
| `seed-real-e2e.sh` | Idempotently seed the real-stack E2E accounts (USER/MODERATOR/ADMIN, ACTIVE + email-verified, exact roles) via `docker exec psql`. BCrypt hashing happens in-DB (pgcrypto); passwords are never printed or passed on a command line. |
| `cleanup-real-e2e.sh` | Remove data generated by a real-stack E2E run (spots, media, reports, notifications), scoped strictly to the seeded accounts / test address marker; `--accounts` also drops the seed accounts. Supports `--dry-run`. |
| `smart-return-smoke.sh` | Real-stack Smart Return release-gate smoke. Uses normal gateway APIs, requires an existing real nearby spot, verifies exactly one notification row and no exact coordinate leak in logs. |
| `smoke-parking-session-hosted-beta.sh` | ParkingSession lifecycle API smoke (PS-HB-01..26); requires disposable-account safety env vars. |
| `chaos-compose-validation.sh` | Guarded local/CI Docker Compose chaos drill: stop/restart Kafka, Redis, representative Postgres, MinIO, gateway, notification-service, and analytics-service, then verify recovery to healthy. |
| `observability-validate.sh` | Checks the Prometheus and Alertmanager files and runs the rule tests. |
| `alerting-acceptance.sh` | Alert → Alertmanager → a receiver of its own, and the all-clear. Sends nothing outside. |
| `alerting-operator-acceptance.sh` | The same with the real Slack address: a message is sent. Only with an approval. |
| `assert-compose-hardening.sh` | Every container of every production model has its protections. |
| `guard-hosted-beta-web-bake.sh` | The settings of the web build and the pin of the web image fit together. |
| `web-candidate-evidence.sh` | Builds the web image as a release does and runs the browser scenarios against it. |
| `verify-security-boundaries.sh` | Gateway path-traversal probes + compose render (see `docs/operations/security-boundaries.md`). |
| `../benchmarks/scripts/collect-prometheus-baseline.sh` | Snapshot Prometheus HTTP, JVM, Hikari, Kafka and outbox metrics during a performance run. |

## Deploy scripts of the other profiles

Production does not use them ([why](../docs/beta/deploy-runbook.md)).

| Script | Purpose |
|---|---|
| `deploy-hosted-beta.sh` | Build SHA-tagged images from current commit, deploy, smoke, write manifest. The default hosted-beta profile renders `docker/compose.production.files` exactly: it builds only the services that list does not pin and pulls the digest pins (CL-F12). With `PARKIO_DEPLOYMENT_PROFILE=azure-hosted-beta`: deprecated as a production path (B7); it warns and runs. Production uses `parkio-prod-compose.sh`. |
| `rollback-hosted-beta.sh` | Restore a previous SHA-tagged image set from a deploy manifest. With the default hosted-beta profile it points the services `docker/compose.production.files` builds back at their recorded tags and keeps the digest pins (CL-F12). Same B7 deprecation for the Azure profile. |
| `preflight-invite-production.sh` | Checks the env file of the invite-only installation (Azure, August 2026, not in use). |
| `rollback-invite-production.sh` | Rollback of the invite-only installation (not in use). |
| `lib/deploy-common.sh` | Shared helpers for deploy/rollback (sourced, not run directly). |

## Notes

All scripts assume they are run from the repository root or use paths relative
to it.

The backup/restore/drill scripts require the `parkio-postgres-*` containers to be
running and load DB credentials from `PARKIO_ENV_FILE` (local: `docker/.env`, production:
`docker/.env.azure-hosted-beta`). See
[`backup-runbook.md`](../docs/operations/backup-runbook.md) and
[`restore-runbook.md`](../docs/operations/restore-runbook.md).

`seed-real-e2e.sh` / `cleanup-real-e2e.sh` also need the `parkio-postgres-*` containers
running, take the test-account credentials from `PARKIO_REAL_*` env vars, and refuse to
touch `--target production` unless `PARKIO_CONFIRM_PRODUCTION=I_UNDERSTAND`. See
[`frontend/README.md`](../frontend/README.md) §"Real-stack E2E" for the full runbook.

`smart-return-smoke.sh` needs the full app stack, Smart Return flags enabled, an ACTIVE
test user's bearer token/user id, and at least one real nearby parking spot. See
[`docker/BETA_RUNBOOK.md`](../docker/BETA_RUNBOOK.md) §"Smart Return controlled-beta gate".

DLQ/DLT recovery procedures are documented in
[`docs/operations/dlq-redrive-runbook.md`](../docs/operations/dlq-redrive-runbook.md).

Reliability and chaos procedures are documented in
[`docs/operations/reliability-guide.md`](../docs/operations/reliability-guide.md).

Performance and capacity procedures are documented in
[`docs/operations/performance-capacity.md`](../docs/operations/performance-capacity.md).
