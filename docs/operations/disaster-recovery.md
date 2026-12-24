# Disaster Recovery Plan

Complements [disaster-recovery-runbook.md](disaster-recovery-runbook.md). DR readiness
is **UNVERIFIED** for production until restore drills complete on representative data.

**Production data restore is BLOCKED on the current code:** the restore entrypoints refuse to
apply a backup into production without verified erasure coverage (`verifiedCoverage=false`).
Rows below that restore data are marked BLOCKED; until the U02 erasure-safe recovery path
exists, follow the incident response in the runbook (contain, preserve evidence, escalate, keep
any isolated copy unexposed).

## Scenarios

| Scenario | Backup source | Restore order | Authority/scheduler |
|----------|---------------|---------------|---------------------|
| Total parking DB loss | Latest parking pg_dump | **BLOCKED** (`restore-database.sh` / `restore-hosted-beta.sh` exit 3) | Disable authority; disable shadow jobs |
| Auth DB loss | auth dump | **BLOCKED** (as above) | All auth down; no supported restore |
| MinIO loss | `backup-minio.sh` mirror | **BLOCKED** (`--only minio` and full restore exit 3) | Uploads fail; no supported restore |
| Kafka cluster loss | N/A | Kafka → restart relays (they send only the outbox rows that are not published yet) | Consumer lag expected |
| Complete environment loss | Offsite backups if configured | Infra may be rebuilt; data restore **BLOCKED** | All kill switches off; keep apps unexposed |
| Corrupted migration | Forward fix (restoring a dump is **BLOCKED**) | Stop service → forward fix | See flyway runbook |
| Compromised secrets | [secret-expiration.md](runbooks/secret-expiration.md), a row for each secret | Recreate the services it names; a restart keeps the old value | Session epoch invalidate |
| Ransomware / security | Isolate host; preserve backups and evidence (restore **BLOCKED**) | Escalate; no supported restore | SEV-0 |

## Startup Order (compose)

Reference `docker/docker-compose.yml` + `docker-compose.apps.yml`:

1. PostgreSQL, Redis, Kafka, MinIO
2. Observability (optional for core journeys)
3. auth-service, user-service
4. parking-service, media-service
5. Remaining services, gateway last

## Integrity Checks

- Flyway `success` on each service
- `/actuator/health/readiness` green
- Smoke: `PARKIO_DEPLOYMENT_PROFILE=azure-hosted-beta ./scripts/smoke-hosted-beta.sh --no-account`, then sign in once in the app
- Outbox age < threshold
- Compare row counts / checksum samples (manual)

## Expected Gaps

- Kafka messages within retention are lost with the broker's volume — reconcile via outbox/inbox: published outbox rows stay for 7 days, but no script sends them again. A hard stop of the host alone loses none, because the broker writes each batch to the disk before it answers (`KAFKA_LOG_FLUSH_INTERVAL_MESSAGES`)
- Redis cache empty after rebuild — cold start acceptable
- RPO/RTO: measured in the U02 drill only, under its conditions ([disaster-recovery-runbook.md](disaster-recovery-runbook.md)), and **not offered** for production while a restore there is BLOCKED. Proposed targets in `backup-restore-readiness.md` §9 are not APPROVED

## Communications

PRODUCT/INFRA INPUT REQUIRED for customer-facing templates.
