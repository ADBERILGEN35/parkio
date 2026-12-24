# Restore runbook (R5.2)

**Destructive.** Restoring overwrites live databases and MinIO objects. Take a fresh backup first.

**Production restore is BLOCKED on the current code** (no verified erasure coverage,
`verifiedCoverage=false`). Every command below that would apply data to production exits 3
before decrypt or apply; each is marked **BLOCKED** with the refusing guard from
`scripts/lib/restore-safe-preflight.sh`. What to do instead during an incident is in
[disaster-recovery-runbook.md](disaster-recovery-runbook.md#incident-response-while-data-recovery-is-blocked).

## Single database

The dump must sit inside a COMPLETE stamp. Production restore is BLOCKED
before decrypt or apply: a manifest timestamp is not verified coverage.
Standalone `restore-database.sh` does not replay erasures and is refused.
`--isolated-fixture` is synthetic only.

```bash
# BLOCKED on production: exits 3 (parkio_restore_refuse_standalone_database,
# parkio_restore_refuse_unverified_production). Shown for the argument shape only.
PARKIO_ENV_FILE=docker/.env.azure-hosted-beta ./scripts/restore-database.sh auth \
  /var/backups/parkio/<stamp>/auth.sql.gz.enc \
  --recovery-cutoff 2026-09-24T12:00:00Z
```

Supports `.sql`, `.sql.gz`, `.sql.gz.enc` (needs `BACKUP_ENCRYPT_PASSPHRASE`). Missing/wrong key fails closed.
A dump outside a COMPLETE stamp, a DB-only stamp used as a full-system backup,
or a checksum/path-traversal failure is rejected with zero destructive commands.
A dump of parking's database restores only on the image it was taken from: see
[Afterwards](parking-database-upgrade-runbook.md#afterwards) in its upgrade runbook.

## Recover from offsite (VM lost)

```bash
# 1. Pull into a NEW directory (not the old local path). It checks COMPLETE and every checksum.
PARKIO_ENV_FILE=docker/.env.azure-hosted-beta \
  ./scripts/backup-offsite-pull.sh --stamp <stamp> --dest /tmp/parkio-restore-<stamp>

# 2. The same checksums again, at any later time. The file holds relative names: run it inside the folder.
(cd /tmp/parkio-restore-<stamp> && sha256sum -c SHA256SUMS --strict)
```

3. **Proof that the databases can be restored:** [restore-drill-01-isolated-database.md](restore-drill-01-isolated-database.md),
   on a machine of its own. It handles real personal data, so it needs the owner's written word first. Do not use
   `restore-drill.sh` for it: that is the CI drill, it writes test rows, and it fails on every copy it did not make itself.
4. **Proof for the photos:** BLOCKED outside CI. `restore-hosted-beta.sh --only minio` exits 3
   (`parkio_restore_refuse_unsupported_production_scope`); the isolated proof runs in CI (`restore-drill-minio.sh`).

`backup-offsite-pull.sh` loads the env file after it has fixed its arguments and its own checkout, which are
read-only from then on. A line in the env file that assigns one (`STAMP=`, `DEST=`, `ROOT=`, ...) stops it at
that line with exit 1, before it pulls anything.

## Full hosted-beta restore (EMERGENCY) — BLOCKED

A non-dry-run production restore exits 3 (`parkio_restore_refuse_unverified_production`),
even when the recovery cutoff equals the stamp clock. No environment flag bypasses it
(`PARKIO_ALLOW_LIVE_MINIO_RESTORE`, which earlier versions of this runbook cited, is not read
by any script). Shown for the argument shape only:

```bash
PARKIO_ENV_FILE=docker/.env.azure-hosted-beta \
  ./scripts/restore-hosted-beta.sh \
  --manifest /var/backups/parkio/<stamp>/backup-manifest.json \
  --recovery-cutoff <ISO-8601-UTC>
```

`--manifest` must be the copy you reviewed (usually `backup-manifest.json` inside
the stamp). The script refuses a stale `.destination` that points at a different
directory. A sealed stamp keeps its seal-time `offsite.uploaded=false`; it is not
local integrity proof and not independent remote presence. Do not rewrite stamps.
Newer stamps record the upload in `<stamp>.offsite-receipt.json` beside the stamp
directory. That records the upload commands' success, not remote presence.

Dry-run (supported: stamp preflight only, nothing is decrypted or applied):

```bash
./scripts/restore-hosted-beta.sh --manifest backup-artifacts/backup-current.json --dry-run
```

Nothing is decrypted, the MinIO archive included, so a dry run neither needs nor checks
`BACKUP_ENCRYPT_PASSPHRASE`. A wrong or missing key shows only on a restore that decrypts, such
as the isolated database proof above.

The stamp preflight runs only on a `COMPLETE` stamp. When the destination is missing or has no
`COMPLETE`, the dry run prints a `WARN` and continues without checking anything; it still decrypts
and applies nothing. Check `COMPLETE` and `SHA256SUMS` first, as in the stop points below.

The command line decides the run, for `restore-hosted-beta.sh` and `restore-database.sh` alike:

- `--dry-run` and `--yes` count only on the command line (`restore-database.sh` has only
  `--yes`). A `DRY_RUN` or `ASSUME_YES` line in the env file (or the environment) is ignored with
  a `WARN`: it cannot cancel a dry run, answer a confirmation, or make a run with `--yes` ask one.
- The env file is shell code, so what the scripts fix before loading it is read-only: the
  manifest, `--only`, the env file and the other options of `restore-hosted-beta.sh`, the service
  and dump of `restore-database.sh`, each script's `ROOT`, and the private `arg_*` switches. A
  line that assigns one (`MANIFEST=`, `ONLY=`, `ENV_FILE=`, ...) stops the run at that line with
  exit 1.
- The restore controls (`PARKIO_RESTORE_*`, which carry `--recovery-cutoff`, `--isolated-ticket`
  and the other restore options) come from the command line or the caller's environment only. An
  env file that sets, changes or clears one stops the run with exit 2 and names it.
- An option that needs a value exits 2 when the value is missing or starts with `-`
  (`--env-file --dry-run`).

These exits happen before the stamp preflight; nothing is decrypted or restored.

Partial (BLOCKED: `--only databases` exits 3 like the full restore; `--only minio` exits 3
via `parkio_restore_refuse_unsupported_production_scope`):

```bash
./scripts/restore-hosted-beta.sh --manifest ... --yes --only databases
./scripts/restore-hosted-beta.sh --manifest ... --yes --only minio
```

Operator stop points:

1. Verify `COMPLETE` + `SHA256SUMS` on the **offsite** copy.
2. Dry-run the manifest.
3. Restore the databases on an isolated machine first, with the separately authorized
   [restore-drill-01-isolated-database.md](restore-drill-01-isolated-database.md).
4. Live Postgres restore: BLOCKED on the current code. Stop here and escalate.
5. Live MinIO restore: BLOCKED on the current code.

## After restore

A successful data restore is **not** authorization to expose applications.
`restore-hosted-beta.sh` and `restore-database.sh` do not start applications,
publishers, schedulers, Slack, or Fluent Bit. A copy whose erasure tail after the backup is
unknown must stay unexposed; applying erasures after users are back on it is not accepted.

1. Start stopped services through the deployment profile's scripts, never with a hand-written `docker compose -f` list. This is an operator decision, not part of the restore. With the default hosted-beta profile, `deploy-hosted-beta.sh` and `rollback-hosted-beta.sh` render `docker/compose.production.files` (CL-F12). Since U13 that list pins every app service, so `rollback-hosted-beta.sh` refuses (exit 3: nothing to re-point) and cannot start services; use `deploy-hosted-beta.sh`, or on parkio-civo-prod the canonical wrapper `scripts/parkio-prod-compose.sh` with named services.
2. Wait for the health checks (`docker ps -a --filter name=parkio`).
3. `PARKIO_DEPLOYMENT_PROFILE=azure-hosted-beta ./scripts/smoke-hosted-beta.sh --no-account`, then sign in once in the app.
4. Look at the outbox and dead-letter alerts in Prometheus (Grafana is off in production).

## Isolated CI drill

`.github/workflows/backup-restore-drill.yml`:

1. `restore-drill.sh --keep-backups`
2. `restore-drill-minio.sh`
3. `restore-drill-failure-modes.sh`
4. `restore-drill-offsite.sh` — encrypt, offsite, delete local, pull, restore 10 DBs + MinIO

Optional `workflow_dispatch` input `azure_offsite` runs the same protocol against Azure Blob (secrets, not PR env).

Never point these scripts at hosted-beta or production.

## Checksums

```bash
(cd /var/backups/parkio/<stamp> && sha256sum -c SHA256SUMS --strict && test -f COMPLETE && echo complete)
```
