#!/usr/bin/env bash
#
# Parkio — re-queue the notifications switch for notification-service (#721).
#
# notification-service gates every push on its own copy of each user's notifications switch, which it
# learns from the NotificationsSwitchChanged events user-service queues in its outbox (#666). That copy
# can lag the switch: after a database restore, after an event left in the dead-letter topic, after a
# rollback of user-service alone, or when more than 7 days pass between the two deploys. This command
# queues one NotificationsSwitchChanged event with the current switch, for every user or for one user,
# in user-service's own outbox. The relay publishes them like any other event, and notification-service
# applies each one as the latest change. Erased users are left out.
#
# Private operator tool: run from a shell with access to user-service's PostgreSQL container. It writes
# only user-service's database (the outbox rows, and one outbox_recovery_audit row each) and reads no
# other service's. See "Notifications switch" in docs/operations/disaster-recovery-runbook.md.
#
# Examples:
#   PARKIO_ENV_FILE=docker/.env scripts/notifications-switch-resync.sh preview --all-users
#
#   PARKIO_OPERATOR=oncall scripts/notifications-switch-resync.sh queue \
#     --auth-user-id 00000000-0000-0000-0000-000000000000 --reason "switch copy lagged" --yes
#
#   PARKIO_OPERATOR=oncall scripts/notifications-switch-resync.sh queue --all-users \
#     --reason "notification-service database restored" --yes

set -euo pipefail

ACTION="${1:-}"
[ -n "${ACTION}" ] && shift || true

ALL_USERS="0"
AUTH_USER_ID=""
REASON=""
ASSUME_YES="0"
TARGET="${PARKIO_TARGET:-local}"
ENV_FILE="${PARKIO_ENV_FILE:-}"
SETTLE_SECONDS="${PARKIO_SWITCH_RESYNC_SETTLE_SECONDS:-5}"

usage() {
  sed -n '2,24p' "$0"
  cat <<'EOF'

Actions:
  preview   Run the statement and roll it back: how many events it would queue (read-only)
  queue     Queue the events

Options:
  --all-users                every user who is not erased
  --auth-user-id <uuid>      one user (no event if the user is erased or unknown)
  --reason <text>            required for queue; kept in the audit row
  --yes                      required for queue
  --target <name>            local|hosted-beta|production (default PARKIO_TARGET, else local)
  --env-file <file>          compose env file (default PARKIO_ENV_FILE)

Environment:
  PARKIO_OPERATOR                       required for queue; kept in the audit row
  PARKIO_USER_PG_CONTAINER              default parkio-postgres-user
  PARKIO_SWITCH_RESYNC_SETTLE_SECONDS   wait between the event time and the read (default 5, 0 to 60)
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --all-users) ALL_USERS="1"; shift ;;
    --auth-user-id) AUTH_USER_ID="${2:-}"; shift 2 ;;
    --auth-user-id=*) AUTH_USER_ID="${1#*=}"; shift ;;
    --reason) REASON="${2:-}"; shift 2 ;;
    --reason=*) REASON="${1#*=}"; shift ;;
    --yes) ASSUME_YES="1"; shift ;;
    --target) TARGET="${2:-}"; shift 2 ;;
    --target=*) TARGET="${1#*=}"; shift ;;
    --env-file) ENV_FILE="${2:-}"; shift 2 ;;
    --env-file=*) ENV_FILE="${1#*=}"; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "ERROR: unknown argument '$1'" >&2; usage >&2; exit 2 ;;
  esac
done

case "${ACTION}" in
  preview|queue) ;;
  -h|--help) usage; exit 0 ;;
  *) echo "ERROR: action required: preview|queue" >&2; usage >&2; exit 2 ;;
esac

case "${TARGET}" in
  local|hosted-beta) ;;
  production)
    if [ "${PARKIO_CONFIRM_PRODUCTION:-}" != "I_UNDERSTAND" ]; then
      echo "REFUSING production without PARKIO_CONFIRM_PRODUCTION=I_UNDERSTAND." >&2
      exit 3
    fi ;;
  *) echo "ERROR: invalid --target '${TARGET}'." >&2; exit 2 ;;
esac

if [ "${ALL_USERS}" = "1" ] && [ -n "${AUTH_USER_ID}" ]; then
  echo "ERROR: give --all-users or --auth-user-id, not both." >&2
  exit 2
fi
if [ "${ALL_USERS}" != "1" ] && [ -z "${AUTH_USER_ID}" ]; then
  echo "ERROR: give the scope: --all-users or --auth-user-id <uuid>." >&2
  exit 2
fi
if [ -n "${AUTH_USER_ID}" ] \
    && ! [[ "${AUTH_USER_ID}" =~ ^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$ ]]; then
  echo "ERROR: --auth-user-id must be a UUID." >&2
  exit 2
fi
if ! [[ "${SETTLE_SECONDS}" =~ ^[0-9]+$ ]] || [ "${SETTLE_SECONDS}" -gt 60 ]; then
  echo "ERROR: PARKIO_SWITCH_RESYNC_SETTLE_SECONDS must be an integer from 0 to 60." >&2
  exit 2
fi
if [ "${ACTION}" = "queue" ]; then
  if [ -z "${PARKIO_OPERATOR:-}" ]; then
    echo "ERROR: set PARKIO_OPERATOR for the audit row." >&2
    exit 2
  fi
  if [ -z "${REASON}" ]; then
    echo "ERROR: queue requires --reason." >&2
    exit 2
  fi
  if [ "${ASSUME_YES}" != "1" ]; then
    echo "ERROR: queue refused without --yes." >&2
    exit 2
  fi
fi

if [ -n "${ENV_FILE}" ]; then
  if [ -f "${ENV_FILE}" ]; then
    set -a
    # shellcheck disable=SC1090
    . "${ENV_FILE}"
    set +a
  else
    echo "WARN: env file '${ENV_FILE}' not found; relying on current environment." >&2
  fi
fi

CONTAINER="${PARKIO_USER_PG_CONTAINER:-parkio-postgres-user}"
DB_USER="${POSTGRES_USER_USER:-parkio_user}"
DB_NAME="${POSTGRES_USER_DB:-parkio_user}"

if ! docker inspect "${CONTAINER}" >/dev/null 2>&1; then
  echo "ERROR: container '${CONTAINER}' not found / not running." >&2
  exit 1
fi

DRY_RUN="false"
if [ "${ACTION}" = "preview" ]; then
  DRY_RUN="true"
  SETTLE_SECONDS="0"
fi

# The event time is taken first, and the switch is read only after switch changes already in flight
# have had time to commit. A change user-service timestamps before the event time is then part of the
# value queued here; a later one has its own, newer event, which wins in notification-service. The
# payload is the event's JSON contract (docs/architecture/event-contracts.md), built as V22 builds it.
docker exec -i "${CONTAINER}" psql -v ON_ERROR_STOP=1 -X -U "${DB_USER}" -d "${DB_NAME}" \
  -v auth_user_id="${AUTH_USER_ID}" \
  -v operator="${PARKIO_OPERATOR:-preview}" \
  -v reason="${REASON:-preview}" \
  -v settle_seconds="${SETTLE_SECONDS}" \
  -v dry_run="${DRY_RUN}" <<'SQL'
SELECT clock_timestamp() AS resync_at \gset
SELECT pg_sleep(:'settle_seconds') \gset settle_
BEGIN;
WITH current_switch AS (
    SELECT gen_random_uuid() AS event_id,
           profile.auth_user_id,
           preference.notifications_enabled
    FROM user_preferences preference
             JOIN user_profiles profile ON profile.id = preference.user_profile_id
    WHERE (NULLIF(:'auth_user_id', '') IS NULL OR profile.auth_user_id = NULLIF(:'auth_user_id', '')::uuid)
      AND NOT EXISTS (SELECT 1
                      FROM erased_user_tombstones tombstone
                      WHERE tombstone.auth_user_id = profile.auth_user_id)
), queued AS (
    INSERT INTO outbox_events (id, event_id, aggregate_type, aggregate_id, event_type, payload, occurred_at)
    SELECT gen_random_uuid(),
           current_switch.event_id,
           'UserPreference',
           current_switch.auth_user_id,
           'NotificationsSwitchChanged',
           json_build_object(
                   'eventId', current_switch.event_id,
                   'authUserId', current_switch.auth_user_id,
                   'notificationsEnabled', current_switch.notifications_enabled,
                   'occurredAt', to_char(:'resync_at'::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
           )::text,
           :'resync_at'::timestamptz
    FROM current_switch
    RETURNING id, event_id
), audit AS (
    INSERT INTO outbox_recovery_audit (id, outbox_event_id, event_id, action, operator_id, reason)
    SELECT gen_random_uuid(), queued.id, queued.event_id, 'SWITCH_RESYNC', :'operator', :'reason'
    FROM queued
    RETURNING id
)
SELECT (SELECT count(*) FROM queued) AS queued,
       (SELECT count(*) FROM current_switch WHERE NOT current_switch.notifications_enabled) AS switched_off,
       NOT EXISTS (SELECT 1 FROM queued) AS none_queued \gset
\if :dry_run
ROLLBACK;
\echo 'preview:' :queued 'event(s) would be queued,' :switched_off 'with the switch off. Nothing was queued.'
\else
COMMIT;
\echo 'queued' :queued 'event(s),' :switched_off 'with the switch off, at' :resync_at
\endif
\if :none_queued
\echo 'note: no event: no such user, the user is erased, or there are no users.'
\endif
SQL
