#!/usr/bin/env bash
#
# Parkio — automated backup RESTORE DRILL.
#
# Proves end-to-end that a dump produced by scripts/backup-databases.sh is actually
# RESTORABLE into a fresh database — the drill the production-readiness plan flagged as
# "pending". It exercises the REAL backup -> REAL restore path against the REAL
# postgres / postgis images and asserts that data survives the round-trip:
#
#   1. seeds a uniquely-tagged canary row into every target service DB;
#   2. (parking only) ensures the REAL PostGIS schema exists — if the app/Flyway has not
#      already created it, the drill applies the actual V*.sql migrations — so the dump
#      contains the production objects (postgis extension, GiST index, location trigger);
#   3. runs scripts/backup-databases.sh (the real nightly backup path);
#   4. runs scripts/verify-backup.sh (generic "restores cleanly into a disposable DB");
#   5. restores the dump into its own temp DB and ASSERTS the canary survived, and for
#      parking ASSERTS the PostGIS extension, GiST index, sync trigger and a live spatial
#      query all work in the restored database;
#   6. drops every temp DB, takes its own rows and tables out of the service DBs again, then
#      prints a PASS/FAIL summary.
#
# It writes into the databases it runs on: the canary table in each, and one spot, one account,
# one waiting-list entry and one erasure record, which running services take for real ones. So it
# is for a local or CI stack only: it needs PARKIO_DRILL_CONFIRM=local-or-ci from whoever starts
# it, and it refuses the databases of production. A real copy is proven by
# docs/operations/restore-drill-01-isolated-database.md. All restores target disposable
# *_drill_* / *_verify_* databases.
#
# Prerequisites: the Parkio database containers are running and reachable by their
# compose container names (docker compose -f docker/docker-compose.yml up -d the
# postgres-* services). Wired into CI by .github/workflows/backup-restore-drill.yml.
#
# Usage:
#   export PARKIO_DRILL_CONFIRM=local-or-ci
#   PARKIO_ENV_FILE=docker/.env scripts/restore-drill.sh                 # all ten services
#   PARKIO_ENV_FILE=docker/.env scripts/restore-drill.sh --service parking
#   scripts/restore-drill.sh --env-file docker/.env --keep-backups
#   scripts/restore-drill.sh --from-dir /tmp/pulled-stamp   # only a stamp made with --keep-canaries
#
# Exit code 0 = every targeted service backed up AND restored with its canary intact
# (and parking's PostGIS objects intact); non-zero = at least one drill step failed.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
# shellcheck source=lib/backup-common.sh
source "${SCRIPT_DIR}/lib/backup-common.sh"
# shellcheck source=lib/erasure-tombstones.sh
source "${SCRIPT_DIR}/lib/erasure-tombstones.sh"

ALL_SERVICES=(auth gateway user parking media gamification notification moderation analytics ai-validation)

TARGET_SERVICE=""
ENV_FILE="${PARKIO_ENV_FILE:-}"
KEEP_BACKUPS="no"
FROM_DIR=""
KEEP_CANARIES="no"

while [ "$#" -gt 0 ]; do
  case "$1" in
    --service) TARGET_SERVICE="${2:-}"; shift 2 ;;
    --env-file) ENV_FILE="${2:-}"; shift 2 ;;
    --keep-backups) KEEP_BACKUPS="yes"; shift ;;
    --from-dir) FROM_DIR="${2:-}"; shift 2 ;;
    --keep-canaries) KEEP_CANARIES="yes"; shift ;;
    -h|--help) sed -n '2,46p' "$0"; exit 0 ;;
    -*) echo "ERROR: unknown flag '$1'" >&2; exit 2 ;;
    *) echo "ERROR: unexpected argument '$1'" >&2; exit 2 ;;
  esac
done
# The env file is sourced below as shell code. What this drill fixed before loading it is
# read-only, so a line there that assigns one (TARGET_SERVICE=, FROM_DIR=, ROOT_DIR=, ...) stops
# the drill at that line (exit 1) before it seeds or backs up anything.
readonly SCRIPT_DIR ROOT_DIR ALL_SERVICES TARGET_SERVICE ENV_FILE KEEP_BACKUPS FROM_DIR KEEP_CANARIES

# Asked before the env file is loaded: a file that lies on a host cannot answer for the person.
if [ "${PARKIO_DRILL_CONFIRM:-}" != "local-or-ci" ]; then
  echo "ERROR: refusing the restore drill without PARKIO_DRILL_CONFIRM=local-or-ci." >&2
  echo "       It writes test rows into the databases it runs on: a local or CI stack only." >&2
  echo "       To prove a real copy: docs/operations/restore-drill-01-isolated-database.md." >&2
  exit 2
fi

parkio_backup_load_env "${ENV_FILE}"

# service -> container:user:db  (mirrors docker/docker-compose.yml + scripts/backup-databases.sh)
resolve() {
  case "$1" in
    auth)          echo "parkio-postgres-auth:${POSTGRES_AUTH_USER:-parkio_auth}:${POSTGRES_AUTH_DB:-parkio_auth}" ;;
    gateway)       echo "parkio-postgres-gateway:${POSTGRES_GATEWAY_USER:-parkio_gateway}:${POSTGRES_GATEWAY_DB:-parkio_gateway}" ;;
    user)          echo "parkio-postgres-user:${POSTGRES_USER_USER:-parkio_user}:${POSTGRES_USER_DB:-parkio_user}" ;;
    parking)       echo "parkio-postgres-parking:${POSTGRES_PARKING_USER:-parkio_parking}:${POSTGRES_PARKING_DB:-parkio_parking}" ;;
    media)         echo "parkio-postgres-media:${POSTGRES_MEDIA_USER:-parkio_media}:${POSTGRES_MEDIA_DB:-parkio_media}" ;;
    gamification)  echo "parkio-postgres-gamification:${POSTGRES_GAMIFICATION_USER:-parkio_gamification}:${POSTGRES_GAMIFICATION_DB:-parkio_gamification}" ;;
    notification)  echo "parkio-postgres-notification:${POSTGRES_NOTIFICATION_USER:-parkio_notification}:${POSTGRES_NOTIFICATION_DB:-parkio_notification}" ;;
    moderation)    echo "parkio-postgres-moderation:${POSTGRES_MODERATION_USER:-parkio_moderation}:${POSTGRES_MODERATION_DB:-parkio_moderation}" ;;
    analytics)     echo "parkio-postgres-analytics:${POSTGRES_ANALYTICS_USER:-parkio_analytics}:${POSTGRES_ANALYTICS_DB:-parkio_analytics}" ;;
    ai-validation) echo "parkio-postgres-ai-validation:${POSTGRES_AIVALIDATION_USER:-parkio_aivalidation}:${POSTGRES_AIVALIDATION_DB:-parkio_aivalidation}" ;;
    *) return 1 ;;
  esac
}

# Determine the set of services to drill.
SERVICES=()
if [ -n "${TARGET_SERVICE}" ]; then
  if ! resolve "${TARGET_SERVICE}" >/dev/null; then
    echo "ERROR: unknown service '${TARGET_SERVICE}'." >&2
    echo "       Valid: ${ALL_SERVICES[*]}" >&2
    exit 2
  fi
  SERVICES=("${TARGET_SERVICE}")
else
  SERVICES=("${ALL_SERVICES[@]}")
fi

CANARY_TABLE="parkio_restore_drill"
RUN_ID="$(date -u +%Y%m%d%H%M%S)"
DRILL_STARTED_EPOCH="$(date -u +%s)"

# Deterministic non-PII fixtures (not real users).
DRILL_SPOT_ID="00000000-0000-4000-a000-000000000001"
DRILL_OWNER_ID="00000000-0000-4000-a000-000000000002"
DRILL_MEDIA_ID="00000000-0000-4000-a000-000000000003"
DRILL_WAITLIST_ID="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
DRILL_WAITLIST_EMAIL="restore-drill@parkio.test"
DRILL_ERASURE_USER_ID="00000000-0000-4000-a000-0000000000e1"
DRILL_ERASURE_EMAIL="priv001r-restore@parkio.test"
KAYSERI_SOURCE_ID="a1111111-1111-4111-8111-111111111107"

# Per-service expected canary marker.
declare -A EXPECTED_MARKER
declare -A RESULT

# ---- psql helpers (run inside the service's postgres container) ----
psql_db()    { docker exec -i "$1" psql -v ON_ERROR_STOP=1 -U "$2" -d "$3" "${@:4}"; }
psql_admin() { docker exec -i "$1" psql -v ON_ERROR_STOP=1 -U "$2" -d postgres "${@:3}"; }
scalar()     { docker exec -i "$1" psql -tA -U "$2" -d "$3" -c "$4" | tr -d '[:space:]'; }

require_container() {
  if ! docker inspect "$1" >/dev/null 2>&1; then
    echo "ERROR: container '$1' not found / not running. Start the DB stack first:" >&2
    echo "       docker compose -f docker/docker-compose.yml up -d" >&2
    exit 1
  fi
}

# parking only: make sure the real PostGIS schema exists (apply the actual migrations if
# the app/Flyway hasn't already), so the dump contains the production objects.
ensure_parking_schema() {
  local container="$1" user="$2" db="$3"
  local exists
  exists="$(scalar "$container" "$user" "$db" "SELECT to_regclass('public.parking_spots') IS NOT NULL;")"
  if [ "${exists}" = "t" ]; then
    echo "    parking schema already present — using it as-is."
    return 0
  fi
  echo "    parking schema absent — applying real V*.sql migrations for the drill."
  local dir="${ROOT_DIR}/services/parking-service/src/main/resources/db/migration"
  local f
  for f in $(ls "${dir}"/V*.sql | sort -V); do
    psql_db "$container" "$user" "$db" < "${f}" >/dev/null
  done
}

ensure_auth_schema() {
  local container="$1" user="$2" db="$3"
  local exists tombstones
  exists="$(scalar "$container" "$user" "$db" "SELECT to_regclass('public.auth_users') IS NOT NULL;")"
  local dir="${ROOT_DIR}/services/auth-service/src/main/resources/db/migration"
  local f
  if [ "${exists}" != "t" ]; then
    echo "    auth schema absent — applying real V*.sql migrations for the drill."
    for f in $(ls "${dir}"/V*.sql | sort -V); do
      psql_db "$container" "$user" "$db" < "${f}" >/dev/null
    done
    return 0
  fi
  tombstones="$(scalar "$container" "$user" "$db" "SELECT to_regclass('public.erased_user_tombstones') IS NOT NULL;")"
  if [ "${tombstones}" != "t" ]; then
    echo "    auth tombstone tables absent — applying V21 account erasure migration."
    psql_db "$container" "$user" "$db" < "${dir}/V21__account_erasure.sql" >/dev/null
  else
    echo "    auth schema already present — using it as-is."
  fi
}

ensure_gateway_schema() {
  local container="$1" user="$2" db="$3"
  local exists
  exists="$(scalar "$container" "$user" "$db" "SELECT to_regclass('public.waitlist_interest') IS NOT NULL;")"
  if [ "${exists}" = "t" ]; then
    echo "    gateway schema already present — using it as-is."
    return 0
  fi
  echo "    gateway schema absent — applying V1 waitlist migration."
  psql_db "$container" "$user" "$db" \
    < "${ROOT_DIR}/services/gateway-service/src/main/resources/db/migration/V1__create_waitlist_interest.sql" >/dev/null
}

# Compose writes the files it was started with on every container; only production has this one.
refuse_production() {
  local files
  files="$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project.config_files"}}' "$1")"
  case "${files}" in
    *docker-compose.azure-hosted-beta.yml*)
      echo "ERROR: container $1 belongs to production; the restore drill never runs there." >&2
      exit 2 ;;
  esac
}

seed_service_fixtures() {
  local svc="$1" container="$2" user="$3" db="$4"
  case "${svc}" in
    parking)
      psql_db "${container}" "${user}" "${db}" -c "
        INSERT INTO parking_spots (
          id, owner_user_id, media_id, latitude, longitude, address_text, description,
          suitable_vehicle_types, parking_context, legal_status, status, expires_at,
          moderation_deadline_at
        ) VALUES (
          '${DRILL_SPOT_ID}', '${DRILL_OWNER_ID}', '${DRILL_MEDIA_ID}',
          38.4192, 27.1287,
          'Restore drill synthetic spot',
          'PROD-RESTORE-DRILL-01 non-PII fixture',
          'SEDAN', 'STREET_PARKING', 'LEGAL', 'PENDING_VALIDATION', NULL,
          TIMESTAMPTZ '2026-08-13T00:15:00Z'
        ) ON CONFLICT (id) DO UPDATE SET description = EXCLUDED.description;
      " >/dev/null
      echo "    seeded parking_spots ${DRILL_SPOT_ID}"
      ;;
    auth)
      psql_db "${container}" "${user}" "${db}" -c "
        INSERT INTO auth_users (
          id, email, password_hash, status, version, created_at, updated_at,
          email_verified, session_epoch
        ) VALUES (
          '${DRILL_ERASURE_USER_ID}',
          '${DRILL_ERASURE_EMAIL}',
          '\$2a\$10\$restore.drill.synthetic.hash.not.a.real.passwordxx',
          'ACTIVE',
          0,
          now(),
          now(),
          TRUE,
          0
        ) ON CONFLICT (id) DO UPDATE SET
          status = 'ACTIVE',
          email = EXCLUDED.email;
      " >/dev/null
      echo "    seeded auth_users ${DRILL_ERASURE_USER_ID} (pre-erasure ACTIVE)"
      ;;
    gateway)
      local email_hash ip_hash
      email_hash="$(printf '%s' "${DRILL_WAITLIST_EMAIL}" | sha256sum | awk '{print $1}')"
      ip_hash="$(printf '%s' 'restore-drill' | sha256sum | awk '{print $1}')"
      psql_db "${container}" "${user}" "${db}" -c "
        INSERT INTO waitlist_interest (
          id, email, email_hash, consent_timestamp, city, role, source, ip_hash, created_at
        ) VALUES (
          '${DRILL_WAITLIST_ID}',
          '${DRILL_WAITLIST_EMAIL}',
          '${email_hash}',
          TIMESTAMPTZ '2026-08-13T00:00:00Z',
          'Izmir',
          'tester',
          'parkio.dev-landing',
          '${ip_hash}',
          TIMESTAMPTZ '2026-08-13T00:00:00Z'
        ) ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email;
      " >/dev/null
      echo "    seeded waitlist_interest ${DRILL_WAITLIST_EMAIL}"
      ;;
  esac
}

assert_service_fixtures() {
  local svc="$1" container="$2" user="$3" tmp_db="$4"
  case "${svc}" in
    auth)
      local status email
      status="$(scalar "${container}" "${user}" "${tmp_db}" "SELECT status FROM auth_users WHERE id = '${DRILL_ERASURE_USER_ID}';")"
      email="$(scalar "${container}" "${user}" "${tmp_db}" "SELECT email FROM auth_users WHERE id = '${DRILL_ERASURE_USER_ID}';")"
      echo "    fixture auth_users.status=${status} email=${email}"
      if [ "${status}" = "ACTIVE" ]; then
        echo "    FAIL: restored pre-erasure user remained ACTIVE after ledger replay." >&2
        return 1
      fi
      if [ "${status}" != "ERASURE_IN_PROGRESS" ] && [ "${status}" != "ERASED" ]; then
        echo "    FAIL: restored erasure user has unexpected status '${status}'." >&2
        return 1
      fi
      if [ "${email}" != "${DRILL_ERASURE_EMAIL}" ] && [[ "${email}" != erased-*@invalid.localhost ]]; then
        echo "    FAIL: restored auth email unexpected." >&2
        return 1
      fi
      ;;
    parking)
      local lat src
      lat="$(scalar "${container}" "${user}" "${tmp_db}" "SELECT latitude::text FROM parking_spots WHERE id = '${DRILL_SPOT_ID}';")"
      src="$(scalar "${container}" "${user}" "${tmp_db}" "SELECT source_key FROM municipal_data_sources WHERE id = '${KAYSERI_SOURCE_ID}';")"
      echo "    fixture parking_spots.lat=${lat} municipal.source_key=${src}"
      if [ "${lat}" != "38.4192" ] || [ "${src}" != "kayseri-bb-otoparklar" ]; then
        echo "    FAIL: parking representative rows did not restore." >&2
        return 1
      fi
      ;;
    gateway)
      local email
      email="$(scalar "${container}" "${user}" "${tmp_db}" "SELECT email FROM waitlist_interest WHERE id = '${DRILL_WAITLIST_ID}';")"
      echo "    fixture waitlist.email=${email}"
      if [ "${email}" != "${DRILL_WAITLIST_EMAIL}" ]; then
        echo "    FAIL: gateway waitlist fixture did not restore." >&2
        return 1
      fi
      ;;
  esac
  return 0
}

verify_dump_checksum() {
  local dump="$1"
  local sumfile="${dump}.sha256"
  if [ ! -f "${sumfile}" ]; then
    echo "    WARN: no checksum sidecar for $(basename "${dump}")"
    return 0
  fi
  local expected actual
  expected="$(awk '{print $1}' "${sumfile}")"
  if command -v sha256sum >/dev/null 2>&1; then
    actual="$(sha256sum "${dump}" | awk '{print $1}')"
  else
    actual="$(shasum -a 256 "${dump}" | awk '{print $1}')"
  fi
  if [ "${expected}" != "${actual}" ]; then
    echo "    FAIL: checksum mismatch for $(basename "${dump}")" >&2
    return 1
  fi
  echo "    OK: sha256 ${actual:0:12}…"
  return 0
}

decode_dump() {
  case "$1" in
    *.enc) openssl enc -d -aes-256-cbc -pbkdf2 -pass env:BACKUP_ENCRYPT_PASSPHRASE -in "$1" ;;
    *) cat "$1" ;;
  esac
}
maybe_gunzip() {
  case "$1" in
    *.gz|*.gz.enc) gunzip -c ;;
    *) cat ;;
  esac
}

find_dump() {
  local dir="$1" service="$2"
  local candidate
  for candidate in "${dir}/${service}.sql.gz.enc" "${dir}/${service}.sql.gz" "${dir}/${service}.sql"; do
    if [ -f "${candidate}" ]; then echo "${candidate}"; return 0; fi
  done
  return 1
}

echo "==> Parkio restore drill ${RUN_ID} — services: ${SERVICES[*]}"

# Every database, before the first of them is written to.
for svc in "${SERVICES[@]}"; do
  IFS=":" read -r container user db <<< "$(resolve "${svc}")"
  require_container "${container}"
  refuse_production "${container}"
done

# Takes the drill's table and rows out of the service databases again, also when the drill breaks off.
SEEDED=()
remove_seeded_rows() {
  local svc container user db rows
  for svc in "${SEEDED[@]}"; do
    IFS=":" read -r container user db <<< "$(resolve "${svc}")"
    case "${svc}" in
      parking) rows="DELETE FROM parking_spots WHERE id = '${DRILL_SPOT_ID}';" ;;
      gateway) rows="DELETE FROM waitlist_interest WHERE id = '${DRILL_WAITLIST_ID}';" ;;
      auth) rows="DELETE FROM erased_user_tombstones WHERE auth_user_id = '${DRILL_ERASURE_USER_ID}';
                  DELETE FROM auth_users WHERE id = '${DRILL_ERASURE_USER_ID}';" ;;
      *) rows="" ;;
    esac
    psql_db "${container}" "${user}" "${db}" -c "DROP TABLE IF EXISTS ${CANARY_TABLE};" -c "${rows}" >/dev/null \
      || echo "WARN: the drill's test rows are still in ${db}." >&2
  done
}
trap remove_seeded_rows EXIT

BACKUP_DIR=""
if [ -n "${FROM_DIR}" ]; then
  if [ ! -d "${FROM_DIR}" ]; then
    echo "ERROR: --from-dir is not a directory: ${FROM_DIR}" >&2
    exit 2
  fi
  BACKUP_DIR="${FROM_DIR%/}"
  echo "==> Using retrieved backup set ${BACKUP_DIR} (no seed/backup)"
  if [ -f "${BACKUP_DIR}/SHA256SUMS" ]; then
    parkio_backup_verify_stamp "${BACKUP_DIR}" || exit 1
  fi
  for svc in "${SERVICES[@]}"; do
    EXPECTED_MARKER["${svc}"]=""
  done
else
  # 1) Seed canaries, ensure parking schema.
  for svc in "${SERVICES[@]}"; do
    IFS=":" read -r container user db <<< "$(resolve "${svc}")"
    echo "--> [${svc}] seeding canary into ${db}"
    if [ "${svc}" = "parking" ]; then
      ensure_parking_schema "${container}" "${user}" "${db}"
    fi
    if [ "${svc}" = "gateway" ]; then
      ensure_gateway_schema "${container}" "${user}" "${db}"
    fi
    if [ "${svc}" = "auth" ]; then
      ensure_auth_schema "${container}" "${user}" "${db}"
    fi
    [ "${KEEP_CANARIES}" = "yes" ] || SEEDED+=("${svc}")
    seed_service_fixtures "${svc}" "${container}" "${user}" "${db}"
    marker="drill-${RUN_ID}-${svc}"
    EXPECTED_MARKER["${svc}"]="${marker}"
    psql_db "${container}" "${user}" "${db}" -c \
      "CREATE TABLE IF NOT EXISTS ${CANARY_TABLE} (id int PRIMARY KEY, marker text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());" >/dev/null
    psql_db "${container}" "${user}" "${db}" -c \
      "INSERT INTO ${CANARY_TABLE} (id, marker) VALUES (1, '${marker}') ON CONFLICT (id) DO UPDATE SET marker = EXCLUDED.marker, created_at = now();" >/dev/null
  done

  # 2) Run the real backup (backs up every running service DB). Pin BACKUP_DIR to the repo
  # root so the drill finds the dumps regardless of the caller's working directory.
  echo "==> Running scripts/backup-databases.sh"
  BACKUP_ROOT="${ROOT_DIR}/backups"
  PARKIO_ENV_FILE="${ENV_FILE}" BACKUP_DIR="${BACKUP_ROOT}" "${ROOT_DIR}/scripts/backup-databases.sh"
  BACKUP_DIR="$(ls -dt "${BACKUP_ROOT}"/*/ 2>/dev/null | head -1)"
  if [ -z "${BACKUP_DIR}" ] || [ ! -d "${BACKUP_DIR}" ]; then
    echo "ERROR: no backup directory produced under ${BACKUP_ROOT}/." >&2
    exit 1
  fi
  BACKUP_DIR="${BACKUP_DIR%/}"
  echo "    backup set: ${BACKUP_DIR}"

  # PRIV-001R: after the PRE-erasure dump, insert a tombstone on LIVE and export a
  # newer ledger. Restore must replay this post-erasure ledger so the restored
  # ACTIVE user cannot authenticate (resurrection blocking).
  for svc in "${SERVICES[@]}"; do
    if [ "${svc}" != "auth" ]; then
      continue
    fi
    IFS=":" read -r container user db <<< "$(resolve "${svc}")"
    echo "==> [auth] simulating post-backup erasure ledger (live tombstone, dump unchanged)"
    psql_db "${container}" "${user}" "${db}" -c "
      INSERT INTO erased_user_tombstones (auth_user_id, erased_at)
      VALUES ('${DRILL_ERASURE_USER_ID}', now())
      ON CONFLICT (auth_user_id) DO UPDATE SET erased_at = EXCLUDED.erased_at;
      UPDATE auth_users SET status = 'ERASURE_IN_PROGRESS', status_changed_at = now(),
             session_epoch = COALESCE(session_epoch, 0) + 1
       WHERE id = '${DRILL_ERASURE_USER_ID}';
    " >/dev/null
    parkio_export_erasure_tombstones "${BACKUP_DIR}" "${container}" "${user}" "${db}"
    cp "${BACKUP_DIR}/erasure-tombstones.json" "${BACKUP_DIR}/erasure-tombstones.post-erasure.json"
    echo "    post-erasure ledger: ${BACKUP_DIR}/erasure-tombstones.post-erasure.json"
  done
fi

# 3) For each service: generic verify + canary/PostGIS restore assertions.
OVERALL=0
for svc in "${SERVICES[@]}"; do
  IFS=":" read -r container user db <<< "$(resolve "${svc}")"
  echo "==> [${svc}] verifying + restore-asserting"

  if ! dump="$(find_dump "${BACKUP_DIR}" "${svc}")"; then
    echo "    FAIL: no dump for '${svc}' in ${BACKUP_DIR}" >&2
    RESULT["${svc}"]="FAIL (no dump)"; OVERALL=1; continue
  fi
  if ! verify_dump_checksum "${dump}"; then
    RESULT["${svc}"]="FAIL (checksum)"; OVERALL=1; continue
  fi

  # 3a) generic restorability (exercises scripts/verify-backup.sh).
  if ! PARKIO_ENV_FILE="${ENV_FILE}" "${ROOT_DIR}/scripts/verify-backup.sh" "${svc}" "${dump}" >/dev/null; then
    echo "    FAIL: verify-backup.sh could not restore '${svc}'." >&2
    RESULT["${svc}"]="FAIL (verify-backup)"; OVERALL=1; continue
  fi

  # 3b) restore into our own temp DB and assert the canary + PostGIS objects.
  tmp_db="${db}_drill_${RUN_ID}"
  svc_failed="no"
  psql_admin "${container}" "${user}" -c "DROP DATABASE IF EXISTS \"${tmp_db}\";" >/dev/null
  psql_admin "${container}" "${user}" -c "CREATE DATABASE \"${tmp_db}\";" >/dev/null

  if ! decode_dump "${dump}" | maybe_gunzip "${dump}" \
      | docker exec -i "${container}" psql -v ON_ERROR_STOP=1 -U "${user}" -d "${tmp_db}" >/dev/null; then
    echo "    FAIL: dump did not restore into ${tmp_db}." >&2
    svc_failed="yes"
  fi

  if [ "${svc_failed}" = "no" ]; then
    got="$(scalar "${container}" "${user}" "${tmp_db}" "SELECT marker FROM ${CANARY_TABLE} WHERE id = 1;")"
    expected="${EXPECTED_MARKER[${svc}]:-}"
    if [ -n "${expected}" ] && [ "${got}" != "${expected}" ]; then
      echo "    FAIL: canary mismatch (expected='${expected}' got='${got}')." >&2
      svc_failed="yes"
    elif [ -z "${got}" ]; then
      echo "    FAIL: canary row missing after restore." >&2
      svc_failed="yes"
    else
      echo "    OK: canary row survived the round-trip."
    fi
  fi

  if [ "${svc_failed}" = "no" ] && [ "${svc}" = "auth" ]; then
    restored_status="$(scalar "${container}" "${user}" "${tmp_db}" "SELECT status FROM auth_users WHERE id = '${DRILL_ERASURE_USER_ID}';" || true)"
    echo "    restored auth status before replay=${restored_status:-missing}"
    if [ -n "${FROM_DIR}" ]; then
      ledger="${BACKUP_DIR}/erasure-tombstones.json"
    else
      ledger="${BACKUP_DIR}/erasure-tombstones.post-erasure.json"
      if [ ! -f "${ledger}" ]; then
        ledger="${BACKUP_DIR}/erasure-tombstones.json"
      fi
    fi
    if [ -z "${FROM_DIR}" ] && [ "${restored_status}" != "ACTIVE" ] && [ -n "${restored_status}" ]; then
      echo "    FAIL: pre-erasure dump restored user as ${restored_status}, expected ACTIVE." >&2
      svc_failed="yes"
    fi
    if [ "${svc_failed}" = "no" ]; then
      if parkio_replay_erasure_tombstones "${ledger}" "${container}" "${user}" "${tmp_db}"; then
        echo "    OK: erasure tombstone ledger replayed into isolated restore (${ledger})."
      else
        echo "    FAIL: erasure tombstone replay failed." >&2
        svc_failed="yes"
      fi
    fi
  fi

  if [ "${svc_failed}" = "no" ]; then
    if ! assert_service_fixtures "${svc}" "${container}" "${user}" "${tmp_db}"; then
      svc_failed="yes"
    fi
  fi

  if [ "${svc_failed}" = "no" ] && [ "${svc}" = "parking" ]; then
    ext="$(scalar "${container}" "${user}" "${tmp_db}" "SELECT count(*) FROM pg_extension WHERE extname = 'postgis';")"
    gist="$(scalar "${container}" "${user}" "${tmp_db}" "SELECT count(*) FROM pg_indexes WHERE indexname = 'idx_parking_spots_location_live';")"
    trig="$(scalar "${container}" "${user}" "${tmp_db}" "SELECT count(*) FROM pg_trigger WHERE tgname = 'trg_parking_spots_sync_location';")"
    spatial="$(scalar "${container}" "${user}" "${tmp_db}" "SELECT ST_DWithin(ST_SetSRID(ST_MakePoint(0,0),4326)::geography, ST_SetSRID(ST_MakePoint(0,0.001),4326)::geography, 1000);")"
    echo "    PostGIS: extension=${ext} gist_index=${gist} sync_trigger=${trig} spatial_query=${spatial}"
    if [ "${ext}" != "1" ] || [ "${gist}" != "1" ] || [ "${trig}" != "1" ] || [ "${spatial}" != "t" ]; then
      echo "    FAIL: parking PostGIS objects did not restore intact." >&2
      svc_failed="yes"
    else
      echo "    OK: PostGIS extension, GiST index, sync trigger and spatial query all intact."
    fi
  fi

  psql_admin "${container}" "${user}" -c "DROP DATABASE IF EXISTS \"${tmp_db}\";" >/dev/null

  if [ "${svc_failed}" = "yes" ]; then
    RESULT["${svc}"]="FAIL"; OVERALL=1
  else
    RESULT["${svc}"]="PASS"
  fi
done

# 4) Optionally discard the drill's backup artifacts (never a --from-dir pull).
if [ "${KEEP_BACKUPS}" = "no" ] && [ -z "${FROM_DIR}" ]; then
  rm -rf "${BACKUP_DIR}" 2>/dev/null || true
  echo "==> Removed drill backup set ${BACKUP_DIR} (pass --keep-backups to retain)."
fi

# 5) Summary.
echo ""
echo "==================== RESTORE DRILL SUMMARY (${RUN_ID}) ===================="
for svc in "${SERVICES[@]}"; do
  printf '  %-16s %s\n' "${svc}" "${RESULT[${svc}]:-FAIL (not run)}"
done
echo "=========================================================================="
DRILL_ELAPSED="$(( $(date -u +%s) - DRILL_STARTED_EPOCH ))"
echo "elapsed_seconds=${DRILL_ELAPSED}"
if [ "${OVERALL}" -eq 0 ]; then
  echo "RESULT: PASS — every targeted dump restored with its canary (and parking PostGIS / auth erasure replay) intact."
else
  echo "RESULT: FAIL — at least one service failed the restore drill." >&2
fi
exit "${OVERALL}"
