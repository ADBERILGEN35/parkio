# Legacy parking policy reset (operator runbook)

> Kept as history: **do not execute any more (2026-12-12).** New spots are accepted under
> `2026-12-photo-policy-v4-parking-accept`. The default target is still v3, and every open spot
> with another version is rejected, so an execute run would reject the live spots.

## Purpose

Quietly move pre-`2026-07-photo-policy-v3-recall` parking inventory to `REJECTED` with
machine-readable reason `LEGACY_POLICY_RESET` after the recall-oriented AI gate is live.

This is **not** an AI content judgment. It does **not** emit `ParkingSpotRejectedByModerator`
(no owner penalty / notification storm).

In admin UI, migrated spots keep domain status `REJECTED` but display as
**“Reddedildi — Sistem politika geçişi”** / **“Rejected — System policy migration”**
with section title **“Sistem politika geçişi”**. See
[parking-spot-rejection-reasons.md](../architecture/parking-spot-rejection-reasons.md).

## Eligibility

| Status | Action |
|---|---|
| `PENDING_VALIDATION`, `PENDING_REVIEW`, `ACTIVE`, `VERIFIED`, `SUSPICIOUS` with `last_ai_policy_version` ≠ target (or null) | → `REJECTED` + `LEGACY_POLICY_RESET` |
| Already `REJECTED` | unchanged |
| `FILLED` / `EXPIRED` / `REVIEW_FAILED` | unchanged |
| Spots already evaluated under `2026-07-photo-policy-v3-recall` | unchanged |

Idempotency: rows with `rejection_reason_code = LEGACY_POLICY_RESET` are skipped on re-run.

## Prerequisites

1. Deploy schema `V27__parking_spot_rejection_metadata.sql` and application code that writes
   `last_ai_policy_version` / rejection metadata.
2. Confirm new submissions use policy `2026-07-photo-policy-v3-recall`.
   Not the case since 2026-12-12 (see the top).
3. Do **not** run against hosted-beta until unit/integration tests pass and an operator
   explicitly chooses to execute.

## Dry-run

Not mapped in Compose, on purpose, so an exported value or the env file starts nothing on a deployed host:
`PARKIO_PARKING_LEGACY_POLICY_RESET_ENABLED`, `PARKIO_PARKING_LEGACY_POLICY_RESET_DRY_RUN`,
`PARKIO_PARKING_LEGACY_POLICY_RESET_TARGET`, `PARKIO_PARKING_LEGACY_POLICY_RESET_BATCH_SIZE`.

```bash
export PARKIO_PARKING_LEGACY_POLICY_RESET_ENABLED=true
export PARKIO_PARKING_LEGACY_POLICY_RESET_DRY_RUN=true
export PARKIO_PARKING_LEGACY_POLICY_RESET_TARGET=2026-07-photo-policy-v3-recall
./scripts/parking/legacy-policy-reset.sh
```

Boot parking-service with those env vars. In a container pass each with `-e NAME=value`: an exported value does not
reach it, and a run without them starts an ordinary parking-service.
Look for log line `Legacy policy reset DRY_RUN` with:

- eligible count
- status breakdown
- policy-version breakdown
- skipped rejected / terminal / new-policy counts

Dry-run performs **zero** writes.

## Execute

History only: do not run this any more (see the top).

```bash
export PARKIO_PARKING_LEGACY_POLICY_RESET_ENABLED=true
export PARKIO_PARKING_LEGACY_POLICY_RESET_DRY_RUN=false
export PARKIO_PARKING_LEGACY_POLICY_RESET_BATCH_SIZE=500
./scripts/parking/legacy-policy-reset.sh
```

Re-run safely: second execution should report `updated=0` for already-migrated rows.

## Rollback

There is **no** automatic un-reject. Prefer forward-fix (new submissions under v3-recall).
Status restore requires a separately approved targeted reverse; a backup restore is BLOCKED in
production (see [disaster-recovery-runbook.md](disaster-recovery-runbook.md)). Do not script bulk
un-reject without product approval.
