#!/usr/bin/env bash
# Fail-closed parity check: compose/env/script MinIO defaults must match the
# GHCR linux/amd64 digest pins used by stack-backed CI (backup/runtime/performance/chaos).
# Hub short tags previously broke image pull and caused PA-11 false skips.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# Two pairs are allowed, and every file below has to use the same one: the September 2024 images, and the pair
# that minio-upgrade-drill.yml published (docs/operations/minio-upgrade-runbook.md, section 2 fills in its digests).
EXPECTED_SERVER='ghcr.io/adberilgen35/parkio/minio@sha256:efba309ba4dc89e48f37304db52a0b854c0e701ba944ca02205c4e292c1a756c'
EXPECTED_MC='ghcr.io/adberilgen35/parkio/mc@sha256:456b1e641897329fc9491f9bc8b31df351d728af9a328bf5653707af62d0d6bf'
NEW_SERVER_DIGEST='6d6262049c4d86f097e9c24275a0b6bff6e41198ba9902c7856a5fbb32de751b'
NEW_MC_DIGEST='3c638964a6d6bfb9dec29f5cd4ba7361bdf97025e40d14b292499eabb4678c51'
OTHER_SERVER="ghcr.io/adberilgen35/parkio/minio-server@sha256:$NEW_SERVER_DIGEST"
OTHER_MC="ghcr.io/adberilgen35/parkio/minio-client@sha256:$NEW_MC_DIGEST"
if [[ "$NEW_SERVER_DIGEST" =~ ^[0-9a-f]{64}$ && "$NEW_MC_DIGEST" =~ ^[0-9a-f]{64}$ ]] &&
  grep -F -q "$OTHER_SERVER" "$ROOT/docker/docker-compose.yml"; then
  new_server="$OTHER_SERVER" new_mc="$OTHER_MC"
  OTHER_SERVER="$EXPECTED_SERVER" OTHER_MC="$EXPECTED_MC"
  EXPECTED_SERVER="$new_server" EXPECTED_MC="$new_mc"
fi
FAIL=0

require_contains() {
  local file="$1" needle="$2" label="$3"
  if [[ ! -f "$file" ]]; then
    echo "FAIL: missing file $file ($label)" >&2
    FAIL=1
    return
  fi
  if ! grep -F -q "$needle" "$file"; then
    echo "FAIL: $label — expected digest pin missing in $file" >&2
    echo "      expected: $needle" >&2
    FAIL=1
  elif grep -F -q -e "$OTHER_SERVER" -e "$OTHER_MC" "$file"; then
    echo "FAIL: $label — $file also names an image of the other pair" >&2
    FAIL=1
  else
    echo "OK: $label ($file)"
  fi
}

forbid_hub_short_tag() {
  local file="$1" label="$2"
  if [[ ! -f "$file" ]]; then
    return
  fi
  if grep -E -q 'minio/(minio|mc):RELEASE\.' "$file"; then
    echo "FAIL: $label still references Docker Hub RELEASE short tag in $file" >&2
    grep -n -E 'minio/(minio|mc):RELEASE\.' "$file" >&2 || true
    FAIL=1
  fi
}

echo "Asserting MinIO image pin parity against CI digests…"
require_contains "$ROOT/docker/docker-compose.yml" "$EXPECTED_SERVER" "compose minio default"
require_contains "$ROOT/docker/docker-compose.yml" "$EXPECTED_MC" "compose mc default"
require_contains "$ROOT/docker/.env.example" "$EXPECTED_SERVER" ".env.example MINIO_IMAGE"
require_contains "$ROOT/docker/.env.example" "$EXPECTED_MC" ".env.example MINIO_MC_IMAGE"
# Without these lines a rollback starts the server of the older release on an upgraded volume.
require_contains "$ROOT/docker/.env.invite-production.example" "$EXPECTED_SERVER" ".env.invite-production.example MINIO_IMAGE"
require_contains "$ROOT/docker/.env.invite-production.example" "$EXPECTED_MC" ".env.invite-production.example MINIO_MC_IMAGE"

for wf in backup-restore-drill.yml runtime-validation.yml performance-smoke.yml chaos-validation.yml restore-drill-01-procedure.yml; do
  require_contains "$ROOT/.github/workflows/$wf" "$EXPECTED_SERVER" "workflow $wf MINIO_IMAGE"
  require_contains "$ROOT/.github/workflows/$wf" "$EXPECTED_MC" "workflow $wf MINIO_MC_IMAGE"
done

require_contains \
  "$ROOT/services/media-service/src/test/java/com/parkio/media/infrastructure/storage/MediaInfrastructureIntegrationTest.java" \
  "$EXPECTED_SERVER" \
  "Testcontainers MinIO"
require_contains \
  "$ROOT/services/media-service/src/test/java/com/parkio/media/infrastructure/storage/MediaStorageAccount.java" \
  "$EXPECTED_MC" \
  "Testcontainers mc"

for f in \
  scripts/backup-minio.sh \
  scripts/restore-drill-minio.sh \
  scripts/test-backup-minio-mirror-permissions.sh \
  scripts/restore-drill-offsite.sh \
  scripts/restore-hosted-beta.sh \
  scripts/lib/backup-common.sh \
  scripts/staging/verify-minio-roundtrip.sh \
  scripts/staging/run-wp062b-restored-stack-verification.sh
do
  require_contains "$ROOT/$f" "$EXPECTED_MC" "script mc default $f"
  forbid_hub_short_tag "$ROOT/$f" "script $f"
done

require_contains "$ROOT/scripts/restore-drill-offsite.sh" "$EXPECTED_SERVER" "script offsite minio default"
if grep -F -q '7d80fd232a2f7108aa6f133fcfe5fade3f1626d92d31ae1318076e7aa61928a2' \
  "$ROOT/scripts/restore-drill-offsite.sh"; then
  echo "FAIL: restore-drill-offsite.sh still pins the unauthorized Quay fixture digest" >&2
  FAIL=1
fi

forbid_hub_short_tag "$ROOT/docker/docker-compose.yml" "compose"
forbid_hub_short_tag "$ROOT/docker/.env.example" ".env.example"

if [[ "$FAIL" -ne 0 ]]; then
  echo "MinIO image pin parity check FAILED." >&2
  exit 1
fi
echo "MinIO image pin parity check PASSED."
