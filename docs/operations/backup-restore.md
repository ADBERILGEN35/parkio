# Backup and Restore Status

**Docker volumes are not backups.** This document records durability posture per
datastore. Detailed procedures: [backup-runbook.md](backup-runbook.md),
[restore-runbook.md](restore-runbook.md).
Current evidence, gaps and the first real-stamp drill:
[backup-restore-readiness.md](backup-restore-readiness.md).
RPO and RTO are measured in the drills, see [disaster-recovery-runbook.md](disaster-recovery-runbook.md). They are no
promise while a restore is refused in production.

**Hosted-beta:** logical `pg_dump` for **10** service databases (see matrix below).
Logical `pg_dump` is **not** managed provider PITR. Topology is decided in
[ADR-PP-01A](../architecture/adr/ADR-PP-01A-managed-postgresql.md). Implementation
and PITR proof: [pp-01-managed-postgresql-pitr-ha.md](../architecture/pp-01-managed-postgresql-pitr-ha.md).
Public production remains **NO-GO** until remaining readiness blockers close.

## Authoritative Datastores


| Store | Database / bucket | Backup method | Schedule | RPO status | RTO status | Restore verified |
|-------|-------------------|---------------|----------|------------|------------|------------------|
| auth | `parkio_auth` | `scripts/backup-databases.sh` pg_dump | Cron 03:30 VPS (`backup-hosted-beta.sh`) | PROPOSED | UNVERIFIED | CI drill (PROD-RESTORE-DRILL-01) |
| gateway | `parkio_gateway` | same | same | PROPOSED | UNVERIFIED | CI drill (must start `postgres-gateway`) |
| user | `parkio_user` | same | same | PROPOSED | UNVERIFIED | CI drill |
| parking | `parkio_parking` (PostGIS) | same | same | PROPOSED | UNVERIFIED | CI drill |
| media metadata | `parkio_media` | same | same | PROPOSED | UNVERIFIED | CI drill |
| gamification | `parkio_gamification` | same | same | PROPOSED | UNVERIFIED | CI drill |
| notification | `parkio_notification` | same | same | PROPOSED | UNVERIFIED | CI drill |
| moderation | `parkio_moderation` | same | same | PROPOSED | UNVERIFIED | CI drill |
| analytics | `parkio_analytics` | same | same | PROPOSED | UNVERIFIED | CI drill |
| ai-validation | `parkio_aivalidation` | same | same | PROPOSED | UNVERIFIED | CI drill |
| MinIO objects | `MINIO_BUCKET` | `scripts/backup-minio.sh` | same | PROPOSED | UNVERIFIED | isolated CI (`restore-drill-minio.sh`); live restore unproven |
| WP-05 ledgers | parking DB tables V20–V26 | included in parking dump | same | PROPOSED | UNVERIFIED | IT only |

## Derived / Rebuildable

| Store | Authority | Rebuild |
|-------|-----------|---------|
| Redis | Cache, rate limits, idempotency keys, login throttle (incl. known-client markers, CL-F15 v2) | Cold miss; not authoritative. Losing it also empties every account's known-client allowlist: each owner's client counts as unknown until it writes its 14-day marker again (`KNOWN_CLIENT_TTL`, restarted on each write) with a successful login, a change-password with the right current password, a completed reset (for the resetting client) or a refresh-token rotation; see [login-throttling.md](../architecture/login-throttling.md) |
| Kafka | Event transport | Retention-bound. The relays send only the outbox rows that are not published yet; published rows stay for 7 days, but nothing sends them again by itself |
| Prometheus TSDB | Metrics | Re-scrape; recording rules as code |
| Grafana dashboards | Git JSON | Re-provision from `docker/grafana/` |

## Encryption

Dev/CI: optional `BACKUP_ENCRYPT_PASSPHRASE` for DB dumps.

`BACKUP_PRODUCTION_MODE=1`: encryption **required** (fail-closed). DB dumps and the MinIO archive are client-side sealed. A full production stamp is not `COMPLETE` unless every expected DB, a valid erasure ledger, MinIO capture/seal, and integrity succeed. See backup-runbook.

## Production restore safety (F-03)

Documented production entrypoints are `restore-hosted-beta.sh` and
`restore-database.sh`. They now refuse incomplete, failed, malformed or
out-of-scope stamps **before** decrypt or destructive apply.

Acceptance layers stay separate:

1. Local stamp integrity: `COMPLETE` binds `SHA256SUMS`; checksums and path
   containment pass.
2. Scope: a DB-only COMPLETE stamp is not a full-system backup.
3. Erasure fields stay separate: merged identifiers, declared snapshot time,
   verified coverage. Verified coverage does not exist. Production entrypoints
   return BLOCKED before decrypt/apply even when the cutoff equals the stamp
   clock. Standalone `restore-database.sh` and `--only minio` are refused.
   Env flags alone do not bypass. Never lower the cutoff.
4. `offsite.uploaded` on a sealed stamp is not local integrity and not
   independent remote presence. Do not rewrite stamps to flip it. Newer stamps
   have `<stamp>.offsite-receipt.json` beside them, written after a successful
   upload. It is not remote proof either
   ([backup-offsite-uploaded-receipt-follow-up.md](backup-offsite-uploaded-receipt-follow-up.md)).
5. Dump-client, restore-client, target-server and PostGIS are checked
   separately. CI `psql 16.10` is not assumed sufficient for a 16.15 dump.
6. Source/CI acceptance is not a real restore.

## Restore Order

This order applies to isolated drills today. A production restore is BLOCKED before decrypt or
apply (see "Production restore safety" above and
[disaster-recovery-runbook.md](disaster-recovery-runbook.md)).

1. PostgreSQL instances (auth → user → parking → … per service dependency)
2. Run Flyway on each service startup
3. Replay `erasure-tombstones.json` from the stamp into auth (`scripts/lib/erasure-tombstones.sh`) **before** returning the environment to service. This applies after **logical restore and after managed PITR restore** (PITR to a pre-erasure timestamp can resurrect ACTIVE users). Production-intended restore (`restore-hosted-beta.sh`, `BACKUP_PRODUCTION_MODE=1`, or `PARKIO_RESTORE_REQUIRE_ERASURE_LEDGER=1`) **fail-closes** if the ledger file is missing. This only locks the accounts that were `ACTIVE` in the backup; step 6 locks the others (`PENDING_VERIFICATION`, `SUSPENDED`, `BANNED`) and erases the data of all of them in the other services.
4. MinIO restore before media-dependent flows. `restore-hosted-beta.sh` without `--only` leaves out the objects that the restored media database does not name ([restore-safe-preflight.md](restore-safe-preflight.md)).
5. Kafka topics auto-provision (`KafkaTopicsConfig`)
6. Call auth `POST /internal/erasure/replay`, with every participant and the event relays running (the relays also publish every other event that was waiting in the backup), and wait until each erasure request it created is `COMPLETE`.
   - It creates one erasure request and event for each account in the replayed list that has no request in the restored database, whatever its status was in the backup. Calling it again adds none.
   - Do not call it before step 4: media-service would count the files as gone, and the MinIO restore would bring them back.
   - Do not wait for Kafka instead: nothing else sends these events.
   - **It does not reach every account.** An erasure that was already running in the backup keeps its request; if its event had already left auth, it is not sent again. Until that is handled, this order does not prove that every erased account is erased again.
7. Verify readiness endpoints — only then serve traffic

## Verification

- `scripts/verify-backup.sh` — single DB dump test
- `.github/workflows/backup-restore-drill.yml` — automated drill
- `.github/workflows/staging-verification.yml` — WP-06.2 evidence pipeline (WP-06.2)
- `scripts/staging/run-verification-pipeline.sh` — local/scheduled evidence orchestration
- Metric: `parkio_backup_last_success` — alerts **BackupFailed** / **BackupStale** (see `docs/operations/alerting.md`)

## Ownership

| Item | Status |
|------|--------|
| Backup schedule on VPS | OPERATOR |
| Offsite | Google Cloud Storage in europe-west1 ([backup-runbook.md](backup-runbook.md#google-cloud-storage-offsite-gcs)); CI uses ephemeral MinIO |
| Production RPO/RTO approval | NOT APPROVED |
