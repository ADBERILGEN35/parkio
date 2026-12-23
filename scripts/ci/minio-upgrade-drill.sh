#!/usr/bin/env bash
# MinIO upgrade and rollback drill on synthetic data (docs/operations/minio-upgrade-runbook.md).
#
# Usage:
#   MINIO_NEW_IMAGE=parkio-minio:candidate MINIO_NEW_MC_IMAGE=parkio-mc:candidate \
#     scripts/ci/minio-upgrade-drill.sh
#
# MINIO_OLD_IMAGE and MINIO_OLD_MC_IMAGE default to the September 2024 images. Those digests stay here
# after the release moves the pins: every later build must still read that data.
# Every container, volume and network it creates carries a random name and is removed at the end.
#
#   1  the old server takes a media bucket, a versioned bucket, an object-lock bucket and a limited
#      user; the old mc mirrors the media bucket, as the backup does; compose's own minio-setup
#      creates media-service's account
#   2  the stopped volume is copied, and the new server starts on it: everything must read back
#      unchanged, and minio-setup must succeed with the new mc
#   3  return A, before media-service runs again: the copy goes back into the volume. The old server
#      must return the state of step 1 and take a write. Then the upgrade is done once more
#   4  the mirror restores into the new server, and the new mc mirrors like the backup does; the new
#      server takes writes and a delete
#   5  the old server on the upgraded volume must fail to read what the new one wrote. If that ever
#      changes, this drill fails so that the runbook gets corrected
#   6  the new server on that volume again: everything is readable, so step 5 did no damage
#   7  return B, after media-service ran: copy the media bucket over S3 to the old server on an empty
#      volume, then put that into the volume. Objects and their metadata arrive, the deleted object
#      stays deleted, and minio-setup gives media-service its account back
set -euo pipefail
export MSYS_NO_PATHCONV=1

OLD_IMAGE="${MINIO_OLD_IMAGE:-ghcr.io/adberilgen35/parkio/minio@sha256:efba309ba4dc89e48f37304db52a0b854c0e701ba944ca02205c4e292c1a756c}"
OLD_MC_IMAGE="${MINIO_OLD_MC_IMAGE:-ghcr.io/adberilgen35/parkio/mc@sha256:456b1e641897329fc9491f9bc8b31df351d728af9a328bf5653707af62d0d6bf}"
NEW_IMAGE="${MINIO_NEW_IMAGE:?set MINIO_NEW_IMAGE}"
NEW_MC_IMAGE="${MINIO_NEW_MC_IMAGE:?set MINIO_NEW_MC_IMAGE}"

ID="minio-upgrade-drill-$$-${RANDOM}"
OUT="$(mktemp -d)"
ROOT_USER=drillroot
ROOT_PASSWORD="drill-${RANDOM}${RANDOM}${RANDOM}"
MEDIA_USER=drill-media
MEDIA_PASSWORD="drill-media-${RANDOM}${RANDOM}${RANDOM}"
# The script production runs, not a copy of it.
SETUP_SCRIPT="$(docker compose -f "$(dirname "$0")/../../docker/docker-compose.yml" config --no-interpolate --format json |
  python3 -c 'import json, sys; print(json.load(sys.stdin)["services"]["minio-setup"]["entrypoint"][2].replace("$$", "$"))' | tr -d '\r')"

cleanup() {
  docker rm -f "${ID}-main" "${ID}-fresh" >/dev/null 2>&1 || true
  docker volume rm "${ID}-data" "${ID}-copy" "${ID}-fresh" "${ID}-work" >/dev/null 2>&1 || true
  docker network rm "${ID}" >/dev/null 2>&1 || true
  rm -rf "${OUT}"
}
trap cleanup EXIT
fail() { echo "FAIL: $*" >&2; exit 1; }

# mc_run IMAGE SCRIPT: SCRIPT runs in IMAGE with the aliases `main` and `fresh`, and /work.
mc_run() {
  docker run --rm --network "${ID}" -v "${ID}-work:/work" -e MC_CONFIG_DIR=/tmp/.mc \
    -e MC_HOST_main="http://${ROOT_USER}:${ROOT_PASSWORD}@main:9000" \
    -e MC_HOST_fresh="http://${ROOT_USER}:${ROOT_PASSWORD}@fresh:9000" \
    --entrypoint /bin/sh "$1" -c "set -eu
$2"
}

# start NAME IMAGE VOLUME [DOCKER OPTIONS]: the server as production runs it (compose hardening, uid 10001, 512 MB).
start() {
  docker rm -f "${ID}-$1" >/dev/null 2>&1 || true
  docker run -d --name "${ID}-$1" --network "${ID}" --network-alias "$1" "${@:4}" --user 10001:10001 \
    --read-only --tmpfs /tmp:size=16m --cap-drop ALL --security-opt no-new-privileges --memory 512m \
    -e MINIO_ROOT_USER="${ROOT_USER}" -e MINIO_ROOT_PASSWORD="${ROOT_PASSWORD}" \
    -v "$3:/data:nocopy" "$2" server /data --console-address :9001 >/dev/null
  for _ in $(seq 1 60); do
    if docker exec "${ID}-$1" curl -fs http://localhost:9000/minio/health/live >/dev/null 2>&1; then return 0; fi
    sleep 1
  done
  docker logs --tail 30 "${ID}-$1" >&2
  fail "$2 did not become healthy"
}

# Production stops the server before its volume is copied or replaced.
stop() { docker stop "${ID}-$1" >/dev/null; }

# replace FROM TO: the content of volume TO becomes that of volume FROM, owners included.
replace() {
  docker run --rm --network none -v "$1:/from:ro" -v "$2:/to" --entrypoint /bin/sh "${NEW_IMAGE}" -c \
    'find /to -mindepth 1 -delete && cp -a /from/. /to/'
}

# minio_setup MC_IMAGE: compose's minio-setup against `main`. Then media-service's account must read and write.
minio_setup() {
  docker run --rm --network "${ID}" --user 10001:10001 --read-only --tmpfs /tmp:size=8m --cap-drop ALL \
    --security-opt no-new-privileges --memory 128m -e MC_CONFIG_DIR=/tmp/.mc -e MINIO_BUCKET=media \
    -e MINIO_ROOT_USER="${ROOT_USER}" -e MINIO_ROOT_PASSWORD="${ROOT_PASSWORD}" \
    -e MINIO_MEDIA_USER="${MEDIA_USER}" -e MINIO_MEDIA_PASSWORD="${MEDIA_PASSWORD}" \
    --entrypoint /bin/sh "$1" -c "${SETUP_SCRIPT}" > "${OUT}/setup" 2>&1 || { cat "${OUT}/setup" >&2; fail "minio-setup failed"; }
  tail -n 1 "${OUT}/setup" | grep -q 'ready\.$' || { cat "${OUT}/setup" >&2; fail "minio-setup did not finish"; }
  mc_run "${NEW_MC_IMAGE}" "
    mc alias set service http://main:9000 '${MEDIA_USER}' '${MEDIA_PASSWORD}' >/dev/null
    mc cat service/media/a.jpg | cmp - /work/in/a.jpg
    mc pipe service/media/probe < /work/in/small.txt >/dev/null
    mc cat service/media/probe | cmp - /work/in/small.txt
    mc rm main/media/probe >/dev/null" || fail "media-service's account does not work"
}

# The state written in step 1, as text that can be compared.
snapshot() {
  mc_run "${NEW_MC_IMAGE}" '
    for b in media versioned locked; do mc ls -r --versions --json main/$b | sort; done
    for k in media/a.jpg media/b.jpg media/big.bin media/small.txt versioned/doc locked/evidence; do
      echo "$k $(mc cat main/$k | sha256sum)"
    done
    mc stat --json main/media/a.jpg | grep -o "\"metadata\":{[^}]*}"
    mc version info main/versioned
    mc retention info --json main/locked/evidence | grep -o "\"mode\":\"[^\"]*\"\|\"until\":\"[^\"]*\""
    mc anonymous get main/media
    mc admin policy info main media-read | tr -d " \n"; echo
    mc alias set reader http://main:9000 reader reader-password-1 >/dev/null
    echo "reader reads $(mc cat reader/media/a.jpg | sha256sum)"
    if echo x | mc pipe reader/media/denied >/dev/null 2>&1; then echo "reader writes"; else echo "reader cannot write"; fi
    echo "earlier presigned URL: $(curl -s -o /dev/null -w "%{http_code}" "$(cat /work/presigned)")"
    echo "unsigned read: $(curl -s -o /dev/null -w "%{http_code}" http://main:9000/media/a.jpg)"'
}

echo "old: ${OLD_IMAGE}"; echo "     ${OLD_MC_IMAGE}"
echo "new: ${NEW_IMAGE}"; echo "     ${NEW_MC_IMAGE}"
docker network create "${ID}" >/dev/null
for v in data copy fresh work; do docker volume create "${ID}-${v}" >/dev/null; done
mc_run "${NEW_MC_IMAGE}" 'mkdir -p /work/in /work/mirror; cd /work/in
  head -c 400000 /dev/urandom > a.jpg; head -c 900000 /dev/urandom > b.jpg; head -c 9000000 /dev/urandom > big.bin
  echo small > small.txt; head -c 700000 /dev/urandom > after.jpg
  printf "%s" "{\"Version\":\"2012-10-17\",\"Statement\":[{\"Effect\":\"Allow\",\"Action\":[\"s3:GetObject\"],\"Resource\":[\"arn:aws:s3:::media/*\"]}]}" > policy.json'
docker run --rm -v "${ID}-data:/a" -v "${ID}-fresh:/b" --entrypoint /bin/sh "${NEW_MC_IMAGE}" -c 'chown 10001:10001 /a /b'

echo "1. old server: write and mirror"
start main "${OLD_IMAGE}" "${ID}-data" --network-alias minio
mc_run "${OLD_MC_IMAGE}" '
  mc mb main/media; mc anonymous set none main/media
  mc cp --attr "Content-Type=image/jpeg;Owner=u1" /work/in/a.jpg main/media/a.jpg
  mc cp --attr "Content-Type=image/jpeg" /work/in/b.jpg main/media/b.jpg
  mc cp /work/in/big.bin /work/in/small.txt main/media/
  mc mb main/versioned; mc version enable main/versioned
  echo one | mc pipe main/versioned/doc; echo two | mc pipe main/versioned/doc
  echo gone | mc pipe main/versioned/gone; mc rm main/versioned/gone
  mc mb --with-lock main/locked; echo evidence | mc pipe main/locked/evidence
  mc retention set governance 30d main/locked/evidence
  mc admin policy create main media-read /work/in/policy.json
  mc admin user add main reader reader-password-1; mc admin policy attach main media-read --user reader
  mc mirror --overwrite main/media /work/mirror' >/dev/null
mc_run "${NEW_MC_IMAGE}" 'mc share download --json --expire 6h main/media/a.jpg |
  sed -E "s/.*\"share\":\"([^\"]+)\".*/\1/; s/\\\\u0026/\&/g" > /work/presigned'
minio_setup "${OLD_MC_IMAGE}"
snapshot > "${OUT}/before"
grep -qx 'earlier presigned URL: 200' "${OUT}/before" || fail "the presigned URL does not work on the old server"
grep -qx 'unsigned read: 403' "${OUT}/before" || fail "the media bucket is not private on the old server"

echo "2. copy the stopped volume, then the new server on it"
stop main
replace "${ID}-data" "${ID}-copy"
start main "${NEW_IMAGE}" "${ID}-data" --network-alias minio
snapshot > "${OUT}/after"
diff "${OUT}/before" "${OUT}/after" || fail "the upgraded server does not return the same state"
minio_setup "${NEW_MC_IMAGE}"

echo "3. return A: put the copy back, the old server on it, then upgrade again"
stop main
replace "${ID}-copy" "${ID}-data"
start main "${OLD_IMAGE}" "${ID}-data" --network-alias minio
snapshot > "${OUT}/returned"
diff "${OUT}/before" "${OUT}/returned" || fail "the old server does not return the state of before the upgrade"
minio_setup "${OLD_MC_IMAGE}"
start main "${NEW_IMAGE}" "${ID}-data" --network-alias minio
snapshot > "${OUT}/again"
diff "${OUT}/before" "${OUT}/again" || fail "the second upgrade does not return the same state"

echo "4. new server: restore the mirror, write, delete"
mc_run "${NEW_MC_IMAGE}" '
  mc mb main/restored >/dev/null; mc mirror --overwrite /work/mirror main/restored >/dev/null
  for k in a.jpg b.jpg big.bin small.txt; do mc cat main/restored/$k | cmp - /work/in/$k; done
  mc mirror --overwrite main/media /work/mirror-new >/dev/null
  for k in a.jpg b.jpg big.bin small.txt; do cmp /work/mirror-new/$k /work/in/$k; done
  mc cp --attr "Content-Type=image/jpeg;Owner=u2" /work/in/after.jpg main/media/after.jpg >/dev/null
  mc rm main/media/b.jpg >/dev/null'

echo "5. old server on the upgraded volume (unsupported)"
start main "${OLD_IMAGE}" "${ID}-data" --network-alias minio
if mc_run "${NEW_MC_IMAGE}" 'mc cat main/media/after.jpg | cmp - /work/in/after.jpg' >/dev/null 2>&1; then
  fail "the old server now reads data written by the new one: correct the runbook and this step"
fi
echo "   as expected, it cannot read what the new server wrote"

echo "6. new server again"
start main "${NEW_IMAGE}" "${ID}-data" --network-alias minio
mc_run "${NEW_MC_IMAGE}" '
  for k in a.jpg big.bin small.txt after.jpg; do mc cat main/media/$k | cmp - /work/in/$k; done
  mc alias set reader http://main:9000 reader reader-password-1 >/dev/null
  mc cat reader/media/a.jpg | cmp - /work/in/a.jpg'

echo "7. return B: copy over S3 to the old server on an empty volume, then replace the volume"
start fresh "${OLD_IMAGE}" "${ID}-fresh"
mc_run "${NEW_MC_IMAGE}" '
  mc mb fresh/media >/dev/null; mc anonymous set none fresh/media >/dev/null
  mc mirror --overwrite main/media fresh/media >/dev/null
  for k in a.jpg big.bin small.txt after.jpg; do mc cat fresh/media/$k | cmp - /work/in/$k; done
  for k in a.jpg after.jpg; do
    [ "$(mc stat --json main/media/$k | grep -o "\"metadata\":{[^}]*}")" = "$(mc stat --json fresh/media/$k | grep -o "\"metadata\":{[^}]*}")" ] ||
      { echo "metadata of $k differs" >&2; exit 1; }
  done
  [ "$(mc ls -r fresh/media | wc -l)" -eq 4 ] || { echo "the deleted object came back" >&2; exit 1; }'
stop main
stop fresh
replace "${ID}-fresh" "${ID}-data"
start main "${OLD_IMAGE}" "${ID}-data" --network-alias minio
minio_setup "${OLD_MC_IMAGE}"
mc_run "${NEW_MC_IMAGE}" '
  for k in a.jpg big.bin small.txt after.jpg; do mc cat main/media/$k | cmp - /work/in/$k; done
  [ "$(mc ls -r main/media | wc -l)" -eq 4 ] || { echo "the replaced volume does not hold the four objects" >&2; exit 1; }'

echo "PASS: upgrade in place, backup restore, return with the copy, and return by S3 copy."
