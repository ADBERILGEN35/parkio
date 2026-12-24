#!/usr/bin/env bash
# Validate the waitlist ops-notification Compose integration against the
# production file set (docker/compose.production.files), with synthetic env
# only (no production secrets are read or printed).
#
#   scripts/slack_biz/deploy/civo/validate-compose-integration.sh [BASE_REF]
#
# BASE_REF (default origin/api) is rendered from `git archive` into a temp dir
# and compared service-by-service with this checkout:
#   1. disabled default: images/pins, mounts, group_add, volumes, networks
#      and non-allowlisted env must match BASE_REF. Allowlisted keys are the
#      documented production compose mappings (waitlist ops + auth
#      registration). A surprise pin, mount, or extra env key still fails.
#      Two authorized moves are accepted:
#        - U13 (app_pin_moves.py): a service of the six the deploy built on the
#          host goes from build-only to exactly its digest pin in
#          docker/docker-compose.app-release-pins.yml.
#        - N-17 (infra_pin_moves.py): an infra service goes from a mutable tag
#          to exactly its digest pin in docker/docker-compose.infra-release-pins.yml.
#      Also accepted once (N-17): adding pull_policy: never when the base had none.
#      Also accepted: an infra service goes from one digest pin to another as the infra pin file
#      records it in the service's "# previous:" line (infra_pin_moves.py, accepted_upgrades).
#      Also accepted once (#617, app_healthcheck_moves.py): one of the ten app
#      services goes from healthcheck start_period 1m0s to exactly 3m0s; only
#      that key is then left out of the comparison.
#      Also accepted once (media_storage_account_move.py): media-service goes from MinIO's root
#      account to the account minio-setup creates for it.
#      Also accepted once (edge_memory_move.py): the memory limit of caddy goes from 96 MiB to
#      exactly 256 MiB; only that key is then left out of the comparison.
#   2. activation overlay: gateway gains exactly group_add + one bind mount
#      (create_host_path=false) + EXPORT_DIR; nothing else changes;
#   3. overlay without PARKIO_WAITLIST_OPS_INBOX_GID fails to render.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../../../.." && pwd)"
BASE_REF="${1:-origin/api}"
cd "$ROOT"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

synth_env() { # src dst
  python3 - "$1" "$2" <<'PY'
import re, sys
text = open(sys.argv[1], encoding="utf-8").read()
text = re.sub(r"REPLACE_ME_[A-Za-z0-9_]+", "SYNTH_PLACEHOLDER_value_0123456789abcdef", text)
open(sys.argv[2], "w", encoding="utf-8").write(text)
PY
}
files_args() { # root
  local root="$1" line list="$1/docker/compose.production.files"
  [[ -f "$list" ]] || { echo "FAIL: missing compose file list $list" >&2; return 1; }
  while IFS= read -r line || [ -n "$line" ]; do
    line="${line%$'\r'}"
    [[ -z "$line" || "$line" =~ ^[[:space:]]*# ]] && continue
    printf -- '-f\n%s\n' "$root/$line"
  done < "$list"
}
render() { # root envfile out [extra -f args...]
  local root="$1" envf="$2" out="$3" files; shift 3
  # Captured first: a process substitution would lose a files_args failure, and Compose would then
  # render the extra -f files alone. Any failure here stops the check (U09).
  files="$(files_args "$root")" || { echo "FAIL: cannot list the production compose files of $root" >&2; exit 1; }
  [[ -n "$files" ]] || { echo "FAIL: $root lists no production compose files" >&2; exit 1; }
  mapfile -t FA <<<"$files"
  (cd "$root" && env -i PATH="$PATH" HOME="$HOME" DOCKER_HOST="${DOCKER_HOST:-}" \
      docker compose --env-file "$envf" "${FA[@]}" "$@" config --format json) > "$out"
}

mkdir -p "$TMP/base"
git archive "$BASE_REF" docker scripts/lib 2>/dev/null | tar -x -C "$TMP/base"
if [[ ! -f "$TMP/base/docker/compose.production.files" ]]; then
  echo "FAIL: ${BASE_REF} has no docker/compose.production.files." >&2
  echo "The production compose contract lives on origin/api; refusing a pre-contract comparison base." >&2
  exit 1
fi
synth_env "$TMP/base/docker/.env.azure-hosted-beta.example" "$TMP/base.env"
synth_env docker/.env.azure-hosted-beta.example "$TMP/head.env"
# Same synthetic env on both sides except keys this change adds.
render "$TMP/base" "$TMP/base.env" "$TMP/base.json"
# Base was rendered from a temp checkout: normalise its absolute root path.
python3 - "$TMP/base.json" "$TMP/base" "$ROOT" <<'PY'
import sys
p, old, new = sys.argv[1:4]
t = open(p, encoding="utf-8").read().replace(old, new)
open(p, "w", encoding="utf-8").write(t)
PY
render "$ROOT" "$TMP/head.env" "$TMP/head-disabled.json"
{ cat "$TMP/head.env"; echo "PARKIO_WAITLIST_OPS_NOTIFICATIONS_ENABLED=true"; echo "PARKIO_WAITLIST_OPS_INBOX_GID=10500"; } > "$TMP/head-active.env"
render "$ROOT" "$TMP/head-active.env" "$TMP/head-active.json" -f "$ROOT/docker/docker-compose.waitlist-ops-inbox.yml"
if render "$ROOT" "$TMP/head.env" "$TMP/should-fail.json" -f "$ROOT/docker/docker-compose.waitlist-ops-inbox.yml" 2>/dev/null; then
  missing_gid_fails=false
else
  missing_gid_fails=true
fi

# Sentinel CSP inputs: web's connect-src must follow them. With the example defaults, a source
# written out in the Compose file would match Caddy's too (#200 review N1).
{ cat "$TMP/head.env"
  echo "PARKIO_DOMAIN=api.csp-sentinel.invalid"
  echo "PARKIO_MEDIA_DOMAIN=media.csp-sentinel.invalid"
  echo 'PARKIO_MAP_CONNECT_SRC="https://tiles.csp-sentinel.invalid https://*.maps.csp-sentinel.invalid"'
} > "$TMP/head-csp.env"
render "$ROOT" "$TMP/head-csp.env" "$TMP/head-csp.json"
python3 - "$TMP" "$missing_gid_fails" "$BASE_REF" "$(git rev-parse --short HEAD)" "$ROOT" <<'PY'
import json, re, sys
tmp, missing_gid_fails, base_ref, head, root = sys.argv[1:6]
load = lambda n: json.load(open(f"{tmp}/{n}.json"))
base, dis, act = load("base"), load("head-disabled"), load("head-active")
overlay_source = open(f"{root}/docker/docker-compose.waitlist-ops-inbox.yml", encoding="utf-8").read()
source_disables_host_path_creation = bool(
    re.search(r"(?m)^\s+create_host_path:\s*false\s*$", overlay_source)
)
fails = []
def check(name, ok, detail=""):
    print(("PASS " if ok else "FAIL ") + name + (f" — {detail}" if detail else ""))
    if not ok:
        fails.append(name)

GATEWAY_ALLOWED = {
    # GW-03 (#904): the marketing origin moves from the credentialed list to the public one. The check
    # below pins both lists of the example and requires auth-service to read the same credentialed list.
    "PARKIO_CORS_PUBLIC_ORIGINS",
    "PARKIO_CORS_ALLOWED_ORIGINS",
    "PARKIO_WAITLIST_OPS_NOTIFICATIONS_ENABLED",
    "PARKIO_WAITLIST_OPS_NOTIFICATIONS_ENVIRONMENT",
    "PARKIO_WAITLIST_OPS_NOTIFICATIONS_CONTRACT_VERSION",
    "PARKIO_WAITLIST_FULL_NAME_REQUIRED",
    "PARKIO_WAITLIST_EXPORT_MAX_ROWS",
    # CL-F18: consent text version required (default true; false only for a marketing deploy window).
    "PARKIO_WAITLIST_CONSENT_REQUIRED",
    # Dual-accept previous HMAC secret during waitlist hash rotation (#346 / compose wire).
    "PARKIO_WAITLIST_HASH_SECRET_PREVIOUS",
}
# CL-F17 / PRIV-002: location-log retention (fail-closed default off; enabling is a release step).
PARKING_ALLOWED = {
    "PARKIO_LOCATION_LOG_RETENTION_ENABLED",
    "PARKIO_LOCATION_LOG_RETENTION_MAX_BATCHES",
    "PARKIO_LOCATION_LOG_RETENTION",
}
# #637: parking-service refuses connect + read timeout >= max-response-time for every municipal feed.
# The overlay maps the response bounds of İSPARK, ANPARK, Konya and Kayseri, and the Konya and Kayseri
# read timeout dropped from 30s to 20s to end inside them. These keys leave the comparison; the check
# below pins each one to exactly this default.
PARKING_FEED_DEFAULTS = {
    "PARKIO_MUNICIPAL_ISPARK_MAX_RESPONSE_SIZE": "16MB",
    "PARKIO_MUNICIPAL_ISPARK_MAX_RESPONSE_TIME": "30s",
    "PARKIO_MUNICIPAL_ANPARK_MAX_RESPONSE_SIZE": "16MB",
    "PARKIO_MUNICIPAL_ANPARK_MAX_RESPONSE_TIME": "30s",
    "PARKIO_MUNICIPAL_KONYA_READ_TIMEOUT": "20s",
    "PARKIO_MUNICIPAL_KONYA_MAX_RESPONSE_SIZE": "16MB",
    "PARKIO_MUNICIPAL_KONYA_MAX_RESPONSE_TIME": "30s",
    "PARKIO_MUNICIPAL_KAYSERI_READ_TIMEOUT": "20s",
    "PARKIO_MUNICIPAL_KAYSERI_MAX_RESPONSE_SIZE": "16MB",
    "PARKIO_MUNICIPAL_KAYSERI_MAX_RESPONSE_TIME": "30s",
}
PARKING_ALLOWED |= set(PARKING_FEED_DEFAULTS)
# #523: İZUM waits 45s for the first byte, because most requests ran into the former 27s in slow hours, with
# one retry instead of two. The check below pins the three keys to exactly these defaults.
PARKING_IZUM_TIMING_DEFAULTS = {
    "PARKIO_MUNICIPAL_IZUM_READ_TIMEOUT": "45s",
    "PARKIO_MUNICIPAL_IZUM_MAX_RETRIES": "1",
    "PARKIO_MUNICIPAL_IZUM_MAX_RESPONSE_TIME": "50s",
}
PARKING_ALLOWED |= set(PARKING_IZUM_TIMING_DEFAULTS)
# #523: the optional CONNECT proxy of the İSPARK source. The check below pins both keys to exactly these
# defaults; an empty host means a direct connection, so no deploy turns the proxy on by default.
PARKING_ISPARK_PROXY_DEFAULTS = {
    "PARKIO_MUNICIPAL_ISPARK_PROXY_HOST": "",
    "PARKIO_MUNICIPAL_ISPARK_PROXY_PORT": "3128",
}
PARKING_ALLOWED |= set(PARKING_ISPARK_PROXY_DEFAULTS)
# PKREC-02: the ranking's favourite factor stays off while user-service favourites are off (application.yml
# says true; with favourites off every lookup answers 404). The check below pins both off together.
PARKING_ALLOWED |= {"PARKIO_SPA_RANKING_FAVOURITES_ENABLED"}
# Ranking evaluations: the traffic class of this installation and the test accounts. The check below pins the
# defaults, so no deploy declares its traffic organic by default.
PARKING_EVALUATION_TRAFFIC_DEFAULTS = {
    "PARKIO_SPA_RANKING_EVALUATION_TRAFFIC_CLASS": "UNKNOWN",
    "PARKIO_SPA_RANKING_EVALUATION_CONTROLLED_QA_USER_IDS": "",
}
PARKING_ALLOWED |= set(PARKING_EVALUATION_TRAFFIC_DEFAULTS)
# Recommendations: how long one channel's queries and the whole favourites lookup may take. The check below
# pins both defaults.
PARKING_RECOMMENDATION_BUDGET_DEFAULTS = {
    "PARKIO_SPA_RECOMMENDATIONS_QUERY_TIMEOUT": "3s",
    "PARKIO_USER_CLIENT_LOOKUP_BUDGET": "300ms",
}
PARKING_ALLOWED |= set(PARKING_RECOMMENDATION_BUDGET_DEFAULTS)
# The clean-up of the municipal readings ends by its time limit (PARKIO_MUNICIPAL_OCCUPANCY_RETENTION_MAX_RUN
# below) instead of a number of batches. A base from before still passes that number at its old default; only
# that exact base value is compared away, and the check below requires the head not to pass it at all.
PARKING_REMOVED = {"PARKIO_MUNICIPAL_OCCUPANCY_RETENTION_MAX_BATCHES": "500"}
# #595: the bounds of one Expo push send (notification-service refuses an unbounded or inverted pair).
# #732: the Smart Return morning prompt's schedule and bounds (notification-service refuses out-of-bound values).
SMART_RETURN_PROMPT_KEYS = (
    "PARKIO_SMART_RETURN_SCHEDULER_BATCH_SIZE",
    "PARKIO_SMART_RETURN_MORNING_PROMPT_CRON",
    "PARKIO_SMART_RETURN_MORNING_PROMPT_MAX_BATCHES",
    "PARKIO_SMART_RETURN_MORNING_PROMPT_RUN_BUDGET",
)
NOTIFICATION_ALLOWED = {
    "PARKIO_EXPO_PUSH_CONNECT_TIMEOUT",
    "PARKIO_EXPO_PUSH_READ_TIMEOUT",
    *SMART_RETURN_PROMPT_KEYS,
}
# #807/#813: the Claude vision provider's key, model, effort and max tokens. Compose's own defaults would
# override application.yml; the check below pins each key to exactly this default (no API key).
AI_VALIDATION_DEFAULTS = {
    "PARKIO_AI_VISION_CLAUDE_API_KEY": "",
    "PARKIO_AI_VISION_CLAUDE_MODEL": "claude-haiku-5-5",
    "PARKIO_AI_VISION_CLAUDE_EFFORT": "low",
    "PARKIO_AI_VISION_CLAUDE_MAX_TOKENS": "2048",
}
AI_VALIDATION_ALLOWED = set(AI_VALIDATION_DEFAULTS)
# #815: the vision re-check sweep and its switch were removed. A base from before the removal still passes
# the switch at its old default; only that exact base value is compared away. The head may not pass the
# switch at all, with any value: the check below pins that.
AI_VALIDATION_REMOVED = {"PARKIO_AI_VISION_REVALIDATION_ENABLED": "false"}
# GAM-12: gamification-service has no Redis client. Its Redis settings and its wait for Redis are
# removed; only those are compared away from the base, and the check below requires all of them gone.
GAMIFICATION_REMOVED_ENV = ("SPRING_DATA_REDIS_HOST", "SPRING_DATA_REDIS_PORT", "SPRING_DATA_REDIS_PASSWORD")
# AIV-05: kafka-exporter keeps the services' real consumer groups (every listener sets parkio.<...>).
# Only this exact filter change is compared away; the check below pins the new filter.
KAFKA_EXPORTER_GROUP_FILTER = ("--group.filter=^.*-service", r"--group.filter=^parkio\..*")
# AUTHINF-03 (D-F5): redis-server gets a memory limit below the container's, with noeviction, in both
# branches of its start script. Only this exact addition after a base's `--appendonly yes` is compared
# away; the check below pins both branches to the default limit of the synthetic env.
REDIS_MEMORY_LIMIT = ("--appendonly yes", "--appendonly yes --maxmemory 256mb --maxmemory-policy noeviction")
# #808: before moderation-service records a review-queue decision, or a decision on a spot case that does
# not carry the owner's id, it asks parking-service whether the moderator submitted the spot (a moderator
# may not decide on their own spot), and it refuses the decision when parking-service cannot answer. Only
# moderation-service may gain the key; the check below pins it to exactly this default, the
# parking-service of the production Compose network.
# The appeal window and the reversal switch (owner decisions 2026-12-10): pinned to the defaults
# application.yml uses, 30 days and reversals on.
MODERATION_DEFAULTS = {
    "PARKIO_PARKING_SERVICE_URI": "http://parking-service:8083",
    "PARKIO_MODERATION_APPEAL_WINDOW": "P30D",
    "PARKIO_MODERATION_APPEAL_REVERSAL_ENABLED": "true",
}
MODERATION_ALLOWED = set(MODERATION_DEFAULTS)
# D-C4: before the ended-spot retention deletes any spot, parking-service asks moderation-service which ones a
# case or an appeal still needs, and deletes nothing without an answer. Only parking-service may gain the key;
# the check below pins it to exactly this default, the moderation-service of the production Compose network.
PARKING_MODERATION_DEFAULTS = {
    "PARKIO_MODERATION_SERVICE_URI": "http://moderation-service:8087",
}
PARKING_ALLOWED |= set(PARKING_MODERATION_DEFAULTS)
# D-E1/D-E2: media-service asks parking-service which photos a spot uses before the owner's delete and the
# unattached-photo clean-up delete anything. Only media-service may gain the key; the check below pins it
# to exactly this default, the parking-service of the production Compose network.
MEDIA_DEFAULTS = {
    "PARKIO_PARKING_SERVICE_URI": "http://parking-service:8083",
}
# Heap share of media-service: 50% instead of the 65% of the other services, so that two uploads fit beside
# the heap (docs/operations/runtime-sizing.md). Pinned below to the hosted-beta overlay's value, whose other
# flags are those of the apps overlay.
MEDIA_HEAP_DEFAULTS = {
    "JAVA_TOOL_OPTIONS": "-XX:MaxRAMPercentage=50.0 -XX:InitialRAMPercentage=40.0 -XX:MaxMetaspaceSize=192m "
                         "-XX:+UseG1GC -XX:+ExitOnOutOfMemoryError",
}
MEDIA_ALLOWED = set(MEDIA_DEFAULTS) | set(MEDIA_HEAP_DEFAULTS)
AUTH_ALLOWED = {
    "PARKIO_CORS_ALLOWED_ORIGINS",
    "PARKIO_REGISTRATION_MODE",
    "PARKIO_REGISTRATION_INVITE_CREATION_ENABLED",
    "PARKIO_REGISTRATION_INVITE_OPERATOR_TOKEN",
    "PARKIO_REGISTRATION_INVITE_TTL",
    # CL-F15 v3: login-throttle keyed-hashing secret (required, no default) and its rotation predecessor.
    "PARKIO_LOGIN_THROTTLE_HMAC_KEY",
    "PARKIO_LOGIN_THROTTLE_HMAC_KEY_PREVIOUS",
    # AUTHINF-06: production requires a live e-mail provider; pinned to "true" below.
    "PARKIO_EMAIL_REQUIRE_LIVE_PROVIDER",
}
# Settings a service reads from its application.yml that the production Compose set now passes. A
# Compose `${VAR:-default}` overrides the YAML default, so each key leaves the drift comparison and the
# check below requires its rendered value to equal the single default the service's application.yml
# gives it (a key the YAML does not hold, or holds with two defaults, fails).
YAML_PINNED = {
    # GW-07: the gateway's documented timeouts, rate limits and cache budgets.
    "gateway-service": (
        # Limits of the waitlist notice export (waitlist-slack-notifications.md).
        "PARKIO_WAITLIST_OPS_NOTIFICATIONS_POLL_INTERVAL",
        "PARKIO_WAITLIST_OPS_NOTIFICATIONS_BATCH_SIZE",
        "PARKIO_WAITLIST_OPS_NOTIFICATIONS_MAX_EXPORT_ATTEMPTS",
        "PARKIO_WAITLIST_OPS_NOTIFICATIONS_MAX_INBOX_BACKLOG",
        "PARKIO_WAITLIST_OPS_NOTIFICATIONS_MIN_FREE_BYTES",
        "PARKIO_JWT_ISSUER",
        "PARKIO_GATEWAY_DOWNSTREAM_CONNECT_TIMEOUT",
        "PARKIO_GATEWAY_DOWNSTREAM_RESPONSE_TIMEOUT",
        "PARKIO_RL_AUTH_REPLENISH", "PARKIO_RL_AUTH_BURST",
        "PARKIO_RL_ADMIN_REPLENISH", "PARKIO_RL_ADMIN_BURST",
        "PARKIO_RL_DEFAULT_REPLENISH",
        "PARKIO_RL_PARKING_REPLENISH", "PARKIO_RL_PARKING_BURST",
        "PARKIO_RL_GEOCODING_REPLENISH", "PARKIO_RL_GEOCODING_BURST",
        "PARKIO_RL_MEDIA_REPLENISH", "PARKIO_RL_MEDIA_BURST",
        "PARKIO_RL_PUBLIC_EXPLORE_REPLENISH", "PARKIO_RL_PUBLIC_EXPLORE_BURST",
        "PARKIO_RL_PUBLIC_GEOCODING_REPLENISH", "PARKIO_RL_PUBLIC_GEOCODING_BURST",
        "PARKIO_SESSION_EPOCH_CACHE_TTL", "PARKIO_SESSION_EPOCH_TIMEOUT",
        "PARKIO_USER_STATUS_CACHE_TTL", "PARKIO_USER_STATUS_TIMEOUT",
        "PARKIO_WAITLIST_IP_RATE_LIMIT_MAX", "PARKIO_WAITLIST_IP_RATE_LIMIT_WINDOW",
        "PARKIO_WAITLIST_EMAIL_RATE_LIMIT_MAX", "PARKIO_WAITLIST_EMAIL_RATE_LIMIT_WINDOW",
        "PARKIO_WAITLIST_TOKEN_RATE_LIMIT_MAX",
        "PARKIO_WAITLIST_MAIL_DAILY_LIMIT",
        # #904: body limits per kind of route and the media route's response timeout; the photo check's too.
        "PARKIO_GATEWAY_REQUEST_BODY_MAX_SIZE", "PARKIO_GATEWAY_UPLOAD_BODY_MAX_SIZE",
        "PARKIO_GATEWAY_MEDIA_RESPONSE_TIMEOUT", "PARKIO_GATEWAY_AI_VALIDATION_RESPONSE_TIMEOUT",
        # The appeal session's audience and the downstream pool's idle limit.
        "PARKIO_JWT_APPEAL_AUDIENCE", "PARKIO_GATEWAY_DOWNSTREAM_POOL_MAX_IDLE_TIME",
    ),
    # AUTHINF-08: auth-service's database wait, Redis timeout and Resend timeouts.
    "auth-service": (
        "SPRING_DATASOURCE_HIKARI_CONNECTION_TIMEOUT",
        "SPRING_DATA_REDIS_TIMEOUT",
        "PARKIO_RESEND_CONNECT_TIMEOUT",
        "PARKIO_RESEND_READ_TIMEOUT",
        # AUTHAPI-05/AUTHAPI-14: refresh-token reuse grace window and refresh-token retention cleanup.
        "PARKIO_JWT_REFRESH_REUSE_GRACE",
        "PARKIO_JWT_REFRESH_ABSOLUTE_TTL",
        "PARKIO_REFRESH_TOKEN_RETENTION_ENABLED",
        "PARKIO_REFRESH_TOKEN_RETENTION",
        # AUTHINF-08: the connection pool, at application.yml's 8.
        "SPRING_DATASOURCE_HIKARI_MAXIMUM_POOL_SIZE",
        # D-D1, D-D2: registration and throttle answers.
        "PARKIO_AUTH_LOGIN_THROTTLE_DISTINCT_RESPONSE",
        "PARKIO_AUTH_REGISTRATION_ENUMERATION_SAFE",
        "PARKIO_AUTH_REGISTRATION_NOTICE_COOLDOWN",
        # Registrations per client address, mails per address and over all addresses.
        "PARKIO_AUTH_REGISTRATION_CLIENT_HOURLY_LIMIT",
        "PARKIO_AUTH_MAIL_DAILY_LIMIT_PER_ADDRESS",
        "PARKIO_AUTH_MAIL_HOURLY_LIMIT",
        # C1: the appeal session's lifetime.
        "PARKIO_AUTH_APPEAL_SESSION_TTL",
        # D-P21 (AUTHAPI-14 / AUTHINF-05): reset-link and never-used invite clean-up, dry run by default.
        "PARKIO_AUTH_PASSWORD_RESET_TOKEN_RETENTION_ENABLED",
        "PARKIO_AUTH_PASSWORD_RESET_TOKEN_RETENTION_DRY_RUN",
        "PARKIO_AUTH_PASSWORD_RESET_TOKEN_RETENTION",
        "PARKIO_AUTH_PASSWORD_RESET_TOKEN_RETENTION_BATCH_SIZE",
        "PARKIO_AUTH_REGISTRATION_INVITE_RETENTION_ENABLED",
        "PARKIO_AUTH_REGISTRATION_INVITE_RETENTION_DRY_RUN",
        "PARKIO_AUTH_REGISTRATION_INVITE_RETENTION",
        "PARKIO_AUTH_REGISTRATION_INVITE_RETENTION_BATCH_SIZE",
        # PRIV-001: personal parts of audit rows about erased accounts, dry run by default.
        "PARKIO_AUTH_ERASED_ACCOUNT_AUDIT_RETENTION_ENABLED",
        "PARKIO_AUTH_ERASED_ACCOUNT_AUDIT_RETENTION_DRY_RUN",
        "PARKIO_AUTH_ERASED_ACCOUNT_AUDIT_RETENTION",
        "PARKIO_AUTH_ERASED_ACCOUNT_AUDIT_RETENTION_BATCH_SIZE",
        # D-P22: PASSWORD_UNCHANGED answers per reset link.
        "PARKIO_PASSWORD_RESET_MAX_UNCHANGED_ANSWERS",
    ),
    # media-service's image safety limits.
    "media-service": (
        "PARKIO_MEDIA_MAX_IMAGE_WIDTH",
        "PARKIO_IDEMPOTENCY_TTL",
        "PARKIO_MEDIA_MAX_IMAGE_HEIGHT",
        "PARKIO_MEDIA_MAX_IMAGE_PIXELS",
        # #914: upload slots, the wait for one, and per account the daily limit and the attempts an hour.
        "PARKIO_MEDIA_UPLOAD_MAX_CONCURRENT",
        "PARKIO_MEDIA_UPLOAD_MAX_WAIT",
        "PARKIO_MEDIA_UPLOAD_DAILY_LIMIT",
        "PARKIO_MEDIA_UPLOAD_HOURLY_ATTEMPTS",
        # D-H7: the minimum shorter side of a photo. D-E1: the unattached-photo clean-up (dry run by default).
        "PARKIO_MEDIA_MIN_IMAGE_SHORT_EDGE",
        "PARKIO_MEDIA_UNATTACHED_CLEANUP_ENABLED",
        "PARKIO_MEDIA_UNATTACHED_CLEANUP_DRY_RUN",
        "PARKIO_MEDIA_UNATTACHED_CLEANUP_RETENTION",
        "PARKIO_MEDIA_UNATTACHED_CLEANUP_REMOVAL_GRACE",
        "PARKIO_MEDIA_UNATTACHED_CLEANUP_BATCH_SIZE",
        "PARKIO_MEDIA_UNATTACHED_CLEANUP_FIXED_DELAY_MS",
    ),
    # NOTIF-07 / D-P1: notification and delivery-attempt retention (dry run by default); the appeal window is
    # moderation-service's variable, mapped into notification-service under a name of its own to keep a notice
    # naming a case while it may be appealed. NOTIF-05: the switch of the Expo receipt job, which can deactivate
    # device tokens. D-P23 (NOTIF-11): the Android channel of pushes that are not urgent. FL-7: how long after the
    # planned return the evening check still looks for spots. DB-11: how long one push tick goes on with a long queue.
    "notification-service": (
        "PARKIO_SMART_RETURN_SCHEDULER_ZONE",
        "PARKIO_SMART_RETURN_RETURN_CHECK_MAX_LATE",
        "PARKIO_PUSH_DELIVERY_MAX_RUN",
        "PARKIO_EXPO_PUSH_RECEIPTS_ENABLED",
        "PARKIO_EXPO_ANDROID_QUIET_CHANNEL_ID",
        "PARKIO_NOTIFICATION_RETENTION_ENABLED",
        "PARKIO_NOTIFICATION_RETENTION_DRY_RUN",
        "PARKIO_NOTIFICATION_RETENTION",
        "PARKIO_NOTIFICATION_RETENTION_BATCH_SIZE",
        "PARKIO_NOTIFICATION_DELIVERY_ATTEMPT_RETENTION_ENABLED",
        "PARKIO_NOTIFICATION_DELIVERY_ATTEMPT_RETENTION_DRY_RUN",
        "PARKIO_NOTIFICATION_DELIVERY_ATTEMPT_RETENTION",
        "PARKIO_NOTIFICATION_DELIVERY_ATTEMPT_RETENTION_BATCH_SIZE",
        "PARKIO_NOTIFICATION_APPEAL_WINDOW",
    ),
    # AIV-07 / D-P1: validation-result retention (dry run by default).
    "ai-validation-service": (
        "PARKIO_AI_VALIDATION_RESULT_RETENTION_ENABLED",
        "PARKIO_AI_VALIDATION_RESULT_RETENTION_DRY_RUN",
        "PARKIO_AI_VALIDATION_RESULT_RETENTION",
        "PARKIO_AI_VALIDATION_RESULT_RETENTION_BATCH_SIZE",
    ),
    # Owner decision D-P6: the report limit and how long an ended spot can still be reported.
    "moderation-service": (
        "PARKIO_MODERATION_REPORT_LIMIT_MAX_REPORTS",
        "PARKIO_MODERATION_REPORT_LIMIT_WINDOW",
        "PARKIO_MODERATION_ENDED_SPOT_REPORT_WINDOW",
        # D-P1: retention of the spot owner notes (recorded spot ends stay), in dry run by default.
        "PARKIO_MODERATION_SPOT_NOTES_RETENTION_ENABLED",
        "PARKIO_MODERATION_SPOT_NOTES_RETENTION_DRY_RUN",
        "PARKIO_MODERATION_SPOT_NOTES_RETENTION",
        "PARKIO_MODERATION_SPOT_NOTES_RETENTION_UNENDED_SPOT_MARGIN",
        "PARKIO_MODERATION_SPOT_NOTES_RETENTION_BATCH_SIZE",
        "PARKIO_MODERATION_SPOT_NOTES_RETENTION_MAX_BATCHES",
        # D-P7: the backfill of what erasures before it left stored, in dry run by default.
        "PARKIO_MODERATION_ERASURE_BACKFILL_ENABLED",
        "PARKIO_MODERATION_ERASURE_BACKFILL_DRY_RUN",
        "PARKIO_MODERATION_ERASURE_BACKFILL_BATCH_SIZE",
        "PARKIO_MODERATION_ERASURE_BACKFILL_MAX_BATCHES",
    ),
    # PKEXT-13: the unchanged-feed alert thresholds and the geocoding provider named in the runbooks.
    "parking-service": (
        "PARKIO_MUNICIPAL_IZUM_UNCHANGED_FEED_ALERT_AFTER",
        "PARKIO_MUNICIPAL_ISPARK_UNCHANGED_FEED_ALERT_AFTER",
        # The car parks known to be missing from the İZUM feed.
        "PARKIO_MUNICIPAL_IZUM_KNOWN_ABSENCES",
        "PARKIO_GEOCODING_BASE_URL",
        # The settings the municipal runbook names for tuning: operating modes, nearby duplicates, the
        # stable rejected-record set (decision D-P10), and the address search contact and limits.
        "PARKIO_MUNICIPAL_IZUM_OPERATING_MODE",
        "PARKIO_MUNICIPAL_ISPARK_OPERATING_MODE",
        "PARKIO_MUNICIPAL_ANPARK_OPERATING_MODE",
        "PARKIO_MUNICIPAL_KONYA_OPERATING_MODE",
        "PARKIO_MUNICIPAL_KAYSERI_OPERATING_MODE",
        "PARKIO_MUNICIPAL_OSM_OPERATING_MODE",
        "PARKIO_MUNICIPAL_DISCOVERY_DUPLICATE_RADIUS_METERS",
        "PARKIO_MUNICIPAL_DISCOVERY_OVERFETCH_FACTOR",
        "PARKIO_MUNICIPAL_DISCOVERY_OVERFETCH_ABSOLUTE_MAX",
        "PARKIO_MUNICIPAL_SYNC_STABLE_REJECTED_RUNS",
        "PARKIO_MUNICIPAL_SYNC_STABLE_REJECTED_MAX_SHARE",
        "PARKIO_GEOCODING_USER_AGENT",
        "PARKIO_GEOCODING_RL_LIMIT_FOR_PERIOD",
        "PARKIO_GEOCODING_RL_REFRESH_PERIOD",
        "PARKIO_GEOCODING_RL_TIMEOUT",
        "PARKIO_GEOCODING_ANONYMOUS_RL_REFRESH_PERIOD",
        "PARKIO_GEOCODING_CACHE_ANONYMOUS_TTL",
        "PARKIO_GEOCODING_BULKHEAD_MAX_CONCURRENT",
        # Recommendation inventory tasks in flight per channel (share of the pool of 8), default 2.
        "PARKIO_SPA_RECOMMENDATIONS_CHANNEL_MAX_IN_FLIGHT",
        # Community spot rules: one report hides a spot (off), claim undo window, claims per hour and
        # day, a suspension ends the owner's open spots, a rejection after the spot ended is confirmed.
        "PARKIO_PARKING_VERIFICATION_SINGLE_REPORT_HIDES",
        "PARKIO_PARKING_CLAIM_UNDO_WINDOW",
        "PARKIO_PARKING_CLAIM_MAX_PER_HOUR",
        "PARKIO_PARKING_CLAIM_MAX_PER_DAY",
        "PARKIO_PARKING_SUSPENSION_END_OPEN_SPOTS",
        "PARKIO_PARKING_MODERATION_CONFIRM_REJECTION_AFTER_END",
        # D-C2: trust shadow policy version, trust-policy-v1 unless the owner switches it.
        "PARKIO_TRUST_SHADOW_POLICY_VERSION",
        # Names of the runbooks that no file mapped before (scripts/ci/test_runbook_settings.py): the review
        # windows, the switches of the kill-switch catalogue, and single limits.
        "PARKIO_SPOT_ACTIVE_DURATION",
        "PARKIO_MODERATION_VALIDATION_TIMEOUT",
        "PARKIO_MODERATION_VALIDATION_RETRY_BACKOFF",
        "PARKIO_MODERATION_MAX_VALIDATION_ATTEMPTS",
        "PARKIO_MODERATION_REVIEW_TIMEOUT",
        "PARKIO_MODERATION_MAX_PUBLISHABLE_AGE",
        "PARKIO_MODERATION_TIMEOUT_ENABLED",
        "PARKIO_MODERATION_TIMEOUT_FIXED_DELAY_MS",
        "PARKIO_MODERATION_TIMEOUT_BATCH_SIZE",
        "PARKIO_PARKING_EXPIRY_ENABLED",
        "PARKIO_PARKING_EXPIRY_FIXED_DELAY_MS",
        "PARKIO_PARKING_EXPIRY_BATCH_SIZE",
        "PARKIO_PARKING_EXPIRY_MAX_RUN",
        "PARKIO_OUTCOME_VALIDATION_MAX_RUN",
        "PARKIO_MODERATION_CONSUMER_ENABLED",
        "PARKIO_AI_VALIDATION_CONSUMER_ENABLED",
        "PARKIO_OUTCOME_VALIDATION_ENABLED",
        "PARKIO_TRUST_SHADOW_ENABLED",
        "PARKIO_REWARD_SHADOW_ENABLED",
        "PARKIO_FRAUD_SHADOW_ENABLED",
        "PARKIO_CALIBRATION_ENABLED",
        "PARKIO_PARKING_DECISION_SHADOW_ENABLED",
        "PARKIO_PARKING_DECISION_AUTHORITY_ENABLED",
        "PARKIO_PARKING_DECISION_AUTHORITY_CANARY_PERCENTAGE",
        "PARKIO_PARKING_EXPOSURE_SHADOW_ENABLED",
        "PARKIO_PARKING_EXPOSURE_SHADOW_SAMPLE_PERCENT",
        "PARKIO_PARKING_EXPOSURE_SHADOW_TIME_BUDGET_MS",
        "PARKIO_IDEMPOTENCY_TTL",
        "PARKIO_GEOCODING_CACHE_POSITIVE_TTL",
        "PARKIO_MUNICIPAL_OPS_QUALITY_REPORT_RECENT_RUN_LIMIT_DEFAULT",
        "PARKIO_MUNICIPAL_OPS_QUALITY_REPORT_RECENT_RUN_LIMIT_MAX",
        # Forgotten parking sessions: the switches and periods of parking-session-stale-runbook.md.
        "PARKIO_PARKING_SESSION_STALE_ENABLED", "PARKIO_PARKING_SESSION_STALE_FIXED_DELAY_MS",
        "PARKIO_PARKING_SESSION_CONFIRM_AFTER", "PARKIO_PARKING_SESSION_REMINDER_2_AFTER",
        "PARKIO_PARKING_SESSION_AUTO_COMPLETE_AFTER", "PARKIO_PARKING_SESSION_SCHEDULER_RATE",
        "PARKIO_PARKING_SESSION_SCHEDULER_BATCH_SIZE", "PARKIO_PARKING_SESSION_REMINDERS_ENABLED",
        "PARKIO_PARKING_SESSION_AUTO_COMPLETE_ENABLED", "PARKIO_PARKING_SESSION_NOTIFICATION_ENABLED",
        "PARKIO_PARKING_SESSION_RETENTION_ENABLED", "PARKIO_PARKING_SESSION_RETENTION_AFTER",
        # Database session guards (0 switches one off) and the default scheduler's threads.
        "PARKIO_PARKING_DB_LOCK_TIMEOUT",
        "PARKIO_PARKING_DB_IDLE_IN_TRANSACTION_TIMEOUT",
        "PARKIO_PARKING_SCHEDULING_POOL_SIZE",
        # The time limit of one clean-up of the municipal readings.
        "PARKIO_MUNICIPAL_OCCUPANCY_RETENTION_MAX_RUN",
        # Outbox and inbox purge batches per run; record clean-ups, each in dry run until switched.
        "PARKIO_RETENTION_MAX_BATCHES",
        "PARKIO_OUTCOME_TRIGGER_RETENTION_ENABLED", "PARKIO_OUTCOME_TRIGGER_RETENTION_DRY_RUN",
        "PARKIO_OUTCOME_TRIGGER_RETENTION", "PARKIO_OUTCOME_TRIGGER_RETENTION_BATCH_SIZE",
        "PARKIO_MUNICIPAL_SYNC_RUN_RETENTION_ENABLED", "PARKIO_MUNICIPAL_SYNC_RUN_RETENTION_DRY_RUN",
        "PARKIO_MUNICIPAL_SYNC_RUN_RETENTION", "PARKIO_MUNICIPAL_SYNC_RUN_RETENTION_BATCH_SIZE",
        "PARKIO_OUTBOX_DEADLETTER_RETENTION_ENABLED", "PARKIO_OUTBOX_DEADLETTER_RETENTION_DRY_RUN",
        "PARKIO_OUTBOX_DEADLETTER_RETENTION", "PARKIO_OUTBOX_DEADLETTER_RETENTION_BATCH_SIZE",
        "PARKIO_DECISION_AUDIT_RETENTION_ENABLED", "PARKIO_DECISION_AUDIT_RETENTION_DRY_RUN",
        "PARKIO_DECISION_AUDIT_RETENTION", "PARKIO_DECISION_AUDIT_RETENTION_BATCH_SIZE",
        "PARKIO_OUTCOME_HISTORY_RETENTION_ENABLED", "PARKIO_OUTCOME_HISTORY_RETENTION_DRY_RUN",
        "PARKIO_OUTCOME_HISTORY_RETENTION", "PARKIO_OUTCOME_HISTORY_RETENTION_BATCH_SIZE",
        "PARKIO_CALIBRATION_RETENTION_ENABLED", "PARKIO_CALIBRATION_RETENTION_DRY_RUN",
        "PARKIO_CALIBRATION_RETENTION", "PARKIO_CALIBRATION_RETENTION_BATCH_SIZE",
        "PARKIO_PARKING_RETENTION_ENDED_SPOTS_ENABLED", "PARKIO_PARKING_RETENTION_ENDED_SPOTS_DRY_RUN",
        "PARKIO_PARKING_RETENTION_ENDED_SPOTS", "PARKIO_PARKING_RETENTION_ENDED_SPOTS_BATCH_SIZE",
    ),
    # USER-04: saved places, favourites and recents; off unless the env file turns them on.
    "user-service": (
        "PARKIO_SMART_RETURN_SCHEDULER_ZONE",
        "PARKIO_SPA_SAVED_PLACES_ENABLED",
        "PARKIO_SPA_SAVED_PLACES_MIGRATION_ENABLED",
        "PARKIO_SPA_FAVOURITES_ENABLED",
        "PARKIO_SPA_RECENTS_ENABLED",
        # D-P1: trust-score history retention, in dry run by default.
        "PARKIO_USER_TRUST_HISTORY_RETENTION_ENABLED",
        "PARKIO_USER_TRUST_HISTORY_RETENTION_DRY_RUN",
        "PARKIO_USER_TRUST_HISTORY_RETENTION",
        "PARKIO_USER_TRUST_HISTORY_RETENTION_BATCH_SIZE",
        "PARKIO_USER_TRUST_HISTORY_RETENTION_MAX_BATCHES",
    ),
    # ANA-05 / D-E3: raw analytics events retention, in dry run by default.
    "analytics-service": (
        "PARKIO_ANALYTICS_EVENTS_RETENTION_ENABLED",
        "PARKIO_ANALYTICS_EVENTS_RETENTION_DRY_RUN",
        "PARKIO_ANALYTICS_EVENTS_RETENTION",
        "PARKIO_ANALYTICS_EVENTS_RETENTION_BATCH_SIZE",
    ),
}


# The cleanup of outbox and inbox, one shared block in docker-compose.apps.yml for all nine services.
RETENTION_KEYS = (
    "PARKIO_OUTBOX_RETENTION_ENABLED",
    "PARKIO_INBOX_RETENTION_ENABLED",
    "PARKIO_OUTBOX_RETENTION",
    "PARKIO_INBOX_RETENTION",
    "PARKIO_RETENTION_FIXED_DELAY_MS",
    "PARKIO_RETENTION_BATCH_SIZE",
)
for svc_name in ("auth", "user", "parking", "media", "gamification", "notification", "moderation", "ai-validation", "analytics"):
    YAML_PINNED[f"{svc_name}-service"] = YAML_PINNED.get(f"{svc_name}-service", ()) + RETENTION_KEYS
for svc_name in ("auth-service", "user-service", "media-service", "gamification-service", "notification-service",
                 "moderation-service", "ai-validation-service", "analytics-service"):
    YAML_PINNED[svc_name] += ("PARKIO_RETENTION_MAX_RUN_PER_TABLE",)


def yaml_defaults(service, key):
    text = open(f"{root}/services/{service}/src/main/resources/application.yml", encoding="utf-8").read()
    return {m.group(1) for m in re.finditer(r"\$\{" + re.escape(key) + r":([^}]*)\}", text)}

# Root-filesystem hardening (B8) is checked by scripts/assert-compose-hardening.sh, which records
# every tmpfs entry and media-service's anonymous /tmp volume, so this drift check leaves them to it
# (docs/operations/container-hardening-inventory.md). Other volumes, binds and images stay strict.
HARDENING_KEYS = ("read_only", "tmpfs")
# Kafka GC logs capped to fit the /var/log/kafka tmpfs (B8), and each batch written to the disk before the
# broker answers. The checks below pin both values.
KAFKA_ALLOWED = {"KAFKA_GC_LOG_OPTS", "KAFKA_LOG_FLUSH_INTERVAL_MESSAGES"}
KAFKA_GC_LOG_OPTS = "-Xlog:gc*:file=/var/log/kafka/kafkaServer-gc.log:time,tags:filecount=2,filesize=8M"
# Kafka's health check: from the broker's own JVM settings every 15 s to a small JVM once a minute. Only this
# exact change is accepted, and one way as for Postgres below: the base's old check is read as the new one, so
# a head that goes back to the old check fails.
KAFKA_HEALTHCHECK = (
    {"test": ["CMD", "bash", "-c", "kafka-broker-api-versions --bootstrap-server localhost:9092"],
     "interval": "15s", "timeout": "10s", "retries": 10, "start_period": "20s"},
    {"test": ["CMD", "bash", "-c", "KAFKA_HEAP_OPTS=-Xmx64m KAFKA_GC_LOG_OPTS= "
                                   "kafka-broker-api-versions --bootstrap-server localhost:9092"],
     "interval": "1m0s", "timeout": "10s", "retries": 3, "start_period": "2m0s", "start_interval": "5s"},
)
HARDENING_SCRATCH_VOLUMES = {"media-service": "/tmp"}
# Web image CSP connect-src (CL-F39.4, B9), rendered in Compose from Caddy's inputs.
WEB_ALLOWED = {"PARKIO_WEB_CSP_CONNECT_SRC"}
# GW-12: Caddy's body cap for API paths other than the photo upload. Pinned below to the Caddyfile's
# own default, which an empty value would otherwise replace.
CADDY_DEFAULTS = {"PARKIO_MAX_JSON_BODY_SIZE": "1MB"}

# Authorized GHCR linux/amd64 MinIO pin retarget (see docs/operations/minio-ghcr-amd64.md).
MINIO_IMAGE_SERVICES = ("minio", "minio-setup")
# Postgres health over TCP (#243, #239 review N2): the image's socket-only init server must not
# count as healthy. Only this exact command on a postgres-* service is accepted as the base's socket
# check; any other healthcheck change still fails. The base's socket check is read as the TCP check,
# never the other way round, so a head that goes back to the socket check fails (#243 review N3).
POSTGRES_SOCKET_HEALTHCHECK = ["CMD-SHELL", "pg_isready -U $$POSTGRES_USER -d $$POSTGRES_DB"]
POSTGRES_TCP_HEALTHCHECK = ["CMD-SHELL", "pg_isready -h 127.0.0.1 -U $$POSTGRES_USER -d $$POSTGRES_DB"]



def strip_allowlisted_env(model, from_base=False):
    m = json.loads(json.dumps(model))
    genv = m["services"]["gateway-service"].setdefault("environment", {})
    aenv = m["services"]["auth-service"].setdefault("environment", {})
    for k in GATEWAY_ALLOWED:
        genv.pop(k, None)
    for k in AUTH_ALLOWED:
        aenv.pop(k, None)
    for svc_name, keys in YAML_PINNED.items():
        if svc_name in m["services"]:
            senv = m["services"][svc_name].setdefault("environment", {})
            for k in keys:
                senv.pop(k, None)
    if "parking-service" in m["services"]:
        penv = m["services"]["parking-service"].setdefault("environment", {})
        for k in PARKING_ALLOWED:
            penv.pop(k, None)
        if from_base:
            for k, removed_default in PARKING_REMOVED.items():
                if penv.get(k) == removed_default:
                    penv.pop(k)
    if "notification-service" in m["services"]:
        nenv = m["services"]["notification-service"].setdefault("environment", {})
        for k in NOTIFICATION_ALLOWED:
            nenv.pop(k, None)
    if "ai-validation-service" in m["services"]:
        venv = m["services"]["ai-validation-service"].setdefault("environment", {})
        for k in AI_VALIDATION_ALLOWED:
            venv.pop(k, None)
        if from_base:
            for k, removed_default in AI_VALIDATION_REMOVED.items():
                if venv.get(k) == removed_default:
                    venv.pop(k)
    if from_base and "kafka-exporter" in m["services"]:
        command = m["services"]["kafka-exporter"].get("command") or []
        m["services"]["kafka-exporter"]["command"] = [
            KAFKA_EXPORTER_GROUP_FILTER[1] if arg == KAFKA_EXPORTER_GROUP_FILTER[0] else arg for arg in command
        ]
    if from_base and "redis" in m["services"]:
        command = m["services"]["redis"].get("command") or []
        m["services"]["redis"]["command"] = [
            arg if "--maxmemory" in arg
            else re.sub(re.escape(REDIS_MEMORY_LIMIT[0]) + r"(?=\n|$)", REDIS_MEMORY_LIMIT[1], arg)
            for arg in command
        ]
    if from_base and "gamification-service" in m["services"]:
        gam = m["services"]["gamification-service"]
        for k in GAMIFICATION_REMOVED_ENV:
            gam.get("environment", {}).pop(k, None)
        gam.get("depends_on", {}).pop("redis", None)
    if "moderation-service" in m["services"]:
        menv = m["services"]["moderation-service"].setdefault("environment", {})
        for k in MODERATION_ALLOWED:
            menv.pop(k, None)
    if "media-service" in m["services"]:
        mdenv = m["services"]["media-service"].setdefault("environment", {})
        for k in MEDIA_ALLOWED:
            mdenv.pop(k, None)
    if "caddy" in m["services"]:
        cenv = m["services"]["caddy"].setdefault("environment", {})
        for k in CADDY_DEFAULTS:
            cenv.pop(k, None)
    if "web" in m["services"]:
        wenv = m["services"]["web"].setdefault("environment", {})
        for k in WEB_ALLOWED:
            wenv.pop(k, None)
        if not wenv:
            m["services"]["web"].pop("environment")
    for svc in MINIO_IMAGE_SERVICES:
        if svc in m.get("services", {}):
            m["services"][svc].pop("image", None)
    for svc in m.get("services", {}).values():
        for key in HARDENING_KEYS:
            svc.pop(key, None)
    for name, svc in m.get("services", {}).items():
        health = svc.get("healthcheck")
        if from_base and name.startswith("postgres-") and isinstance(health, dict) \
                and health.get("test") == POSTGRES_SOCKET_HEALTHCHECK:
            health["test"] = POSTGRES_TCP_HEALTHCHECK
    if "kafka" in m.get("services", {}):
        kenv = m["services"]["kafka"].get("environment", {})
        for k in KAFKA_ALLOWED:
            kenv.pop(k, None)
        if from_base and m["services"]["kafka"].get("healthcheck") == KAFKA_HEALTHCHECK[0]:
            m["services"]["kafka"]["healthcheck"] = KAFKA_HEALTHCHECK[1]
    for name, target in HARDENING_SCRATCH_VOLUMES.items():
        svc = m.get("services", {}).get(name)
        if not svc or "volumes" not in svc:
            continue
        svc["volumes"] = [
            v for v in svc["volumes"]
            if not (isinstance(v, dict) and v.get("type") == "volume" and not v.get("source")
                    and v.get("target") == target)
        ]
        if not svc["volumes"]:
            svc.pop("volumes")
    return m

# U13 (CL-F11): the authorized one-way move of the six host-built app services to the digest pins of
# docker/docker-compose.app-release-pins.yml (app_pin_moves.py). Only that exact move is compared without
# the image; any other image change, and any later change of these pins, still fails.
# N-17 (#378): the authorized one-way move of infra services from mutable tags to the digest pins of
# docker/docker-compose.infra-release-pins.yml (infra_pin_moves.py). Base and head images are both
# dropped for an accepted move (base still names a tag). A later digest change is accepted only from the
# digest the pin file records as previous to its pin; any other one still fails.
# N-17 also accepts adding pull_policy: never when the base had none (provenance lock).
sys.dont_write_bytecode = True
sys.path.insert(0, f"{root}/scripts/slack_biz/deploy/civo")
from app_pin_moves import APP_PIN_FILE, accepted_moves
from infra_pin_moves import INFRA_PIN_FILE, accepted_moves as accepted_infra_moves, accepted_upgrades
# #617: the app healthcheck start period widened from 1m0s to 3m0s (app_healthcheck_moves.py). Only
# that exact move, and only that key, is compared away; any other healthcheck change still fails.
from app_healthcheck_moves import accepted_moves as accepted_start_period_moves, without_start_period
import edge_memory_move
import media_storage_account_move
try:
    app_pin_text = open(f"{root}/{APP_PIN_FILE}", encoding="utf-8").read()
except OSError:
    app_pin_text = ""
try:
    infra_pin_text = open(f"{root}/{INFRA_PIN_FILE}", encoding="utf-8").read()
except OSError:
    infra_pin_text = ""
moves = accepted_moves(base["services"], dis["services"], app_pin_text)
for svc, pin in sorted(moves.items()):
    print(f"      accepted U13 move: {svc} build -> {pin}")
infra_moves = accepted_infra_moves(base["services"], dis["services"], infra_pin_text)
for svc, pin in sorted(infra_moves.items()):
    print(f"      accepted N-17 infra pin: {svc} -> {pin}")
infra_upgrades = accepted_upgrades(base["services"], dis["services"], infra_pin_text)
for svc, (old, new) in sorted(infra_upgrades.items()):
    print(f"      accepted infra pin change: {svc} {old} -> {new}")
start_period_moves = accepted_start_period_moves(base["services"], dis["services"])
for svc, (old, new) in sorted(start_period_moves.items()):
    print(f"      accepted #617 healthcheck start_period: {svc} {old} -> {new}")

media_account_move = media_storage_account_move.accepted(base["services"], dis["services"])
if media_account_move:
    print("      accepted media storage account: media-service root -> the account minio-setup creates")
edge_memory_moved = edge_memory_move.accepted(base["services"], dis["services"])
if edge_memory_moved:
    print("      accepted memory limit: caddy 96 MiB -> 256 MiB")

# 1. disabled default vs base
check("same service set", set(base["services"]) == set(dis["services"]),
      f"{len(dis['services'])} services")
base_cmp, dis_cmp = strip_allowlisted_env(base, from_base=True), strip_allowlisted_env(dis)
for svc in moves:
    dis_cmp["services"][svc].pop("image", None)
for svc in (*infra_moves, *infra_upgrades):
    base_cmp["services"][svc].pop("image", None)
    dis_cmp["services"][svc].pop("image", None)
base_cmp["services"] = without_start_period(base_cmp["services"], start_period_moves)
dis_cmp["services"] = without_start_period(dis_cmp["services"], start_period_moves)
if media_account_move:
    base_cmp["services"] = media_storage_account_move.without_move(base_cmp["services"])
    dis_cmp["services"] = media_storage_account_move.without_move(dis_cmp["services"])
if edge_memory_moved:
    base_cmp["services"] = edge_memory_move.without_limit(base_cmp["services"])
    dis_cmp["services"] = edge_memory_move.without_limit(dis_cmp["services"])
for svc in base["services"]:
    if (base["services"][svc].get("pull_policy") in (None, "")
            and dis["services"][svc].get("pull_policy") == "never"):
        base_cmp["services"][svc].pop("pull_policy", None)
        dis_cmp["services"][svc].pop("pull_policy", None)
        print(f"      accepted N-17 pull_policy lock: {svc}")
diff_services = [s for s in base["services"] if base_cmp["services"][s] != dis_cmp["services"][s]]
check("only allowlisted env keys differ from " + base_ref, diff_services == [], ",".join(diff_services) or "none")
for top in ("volumes", "networks", "secrets", "configs"):
    check(f"top-level {top} unchanged", base.get(top) == dis.get(top))
images = {s: dis["services"][s].get("image") for s in dis["services"] if s not in MINIO_IMAGE_SERVICES}
base_images = {s: base["services"][s].get("image") for s in base["services"] if s not in MINIO_IMAGE_SERVICES}
for svc in moves:
    images[svc] = base_images.get(svc)
for svc in (*infra_moves, *infra_upgrades):
    images[svc] = base_images.get(svc)
check("all images/pins identical to base", images == base_images)
for svc in ("gateway-service", "auth-service", "web"):
    if svc in images:
        print(f"      {svc}: {images[svc]}")
genv = dis["services"]["gateway-service"]["environment"]
aenv = dis["services"]["auth-service"]["environment"]
check("gateway ops disabled by default", genv.get("PARKIO_WAITLIST_OPS_NOTIFICATIONS_ENABLED") == "false")
check("gateway contract version mapped", genv.get("PARKIO_WAITLIST_OPS_NOTIFICATIONS_CONTRACT_VERSION") in {"1", "2"})
check("gateway full-name-required mapped", genv.get("PARKIO_WAITLIST_FULL_NAME_REQUIRED") in {"true", "false"})
check("gateway export row cap mapped", genv.get("PARKIO_WAITLIST_EXPORT_MAX_ROWS") == "50000")
check("gateway consent text version required by example/default", genv.get("PARKIO_WAITLIST_CONSENT_REQUIRED") == "true")
check("auth registration CLOSED by example/default", aenv.get("PARKIO_REGISTRATION_MODE") == "closed")
check("auth requires a live e-mail provider in production (AUTHINF-06)",
      aenv.get("PARKIO_EMAIL_REQUIRE_LIVE_PROVIDER") == "true")
for svc_name, keys in sorted(YAML_PINNED.items()):
    senv = dis["services"].get(svc_name, {}).get("environment", {})
    drift = []
    for k in keys:
        defaults = yaml_defaults(svc_name, k)
        if len(defaults) != 1 or senv.get(k) != next(iter(defaults)):
            drift.append(f"{k}: compose={senv.get(k)!r} yml={sorted(defaults)!r}")
    check(f"{svc_name} mapped settings equal application.yml defaults by example/default",
          not drift, "; ".join(drift) or f"{len(keys)} keys")
check("marketing origin only in the gateway's public CORS list; auth-service reads the same credentialed list",
      genv.get("PARKIO_CORS_ALLOWED_ORIGINS") == "https://app.parkio.dev"
      and aenv.get("PARKIO_CORS_ALLOWED_ORIGINS") == genv.get("PARKIO_CORS_ALLOWED_ORIGINS")
      and genv.get("PARKIO_CORS_PUBLIC_ORIGINS") == "https://parkio.dev",
      f"allowed={genv.get('PARKIO_CORS_ALLOWED_ORIGINS')} public={genv.get('PARKIO_CORS_PUBLIC_ORIGINS')}")
check("gateway and auth-service resolve the same JWT issuer and audience",
      genv.get("PARKIO_JWT_ISSUER") == aenv.get("PARKIO_JWT_ISSUER")
      and genv.get("PARKIO_JWT_AUDIENCE") == aenv.get("PARKIO_JWT_AUDIENCE"),
      f"issuer {genv.get('PARKIO_JWT_ISSUER')}/{aenv.get('PARKIO_JWT_ISSUER')}")
penv = dis["services"].get("parking-service", {}).get("environment", {})
parking_removed_left = sorted(k for k in PARKING_REMOVED if k in penv)
check("parking no longer passes the batch limit of the readings' clean-up",
      not parking_removed_left, ", ".join(parking_removed_left) or "none")
check("parking location-log retention OFF by example/default",
      penv.get("PARKIO_LOCATION_LOG_RETENTION_ENABLED") == "false" and penv.get("PARKIO_LOCATION_LOG_RETENTION") == "P30D")
feed_drift = {k: penv.get(k) for k, v in PARKING_FEED_DEFAULTS.items() if penv.get(k) != v}
check("parking municipal feed bounds 16MB/30s and Konya/Kayseri read timeout 20s by example/default",
      not feed_drift,
      ", ".join(f"{k}={v}" for k, v in sorted(feed_drift.items())) or f"{len(PARKING_FEED_DEFAULTS)} keys")
izum_drift = {k: penv.get(k) for k, v in PARKING_IZUM_TIMING_DEFAULTS.items() if penv.get(k) != v}
check("parking İZUM read timeout 45s, one retry, whole response 50s by example/default",
      not izum_drift,
      ", ".join(f"{k}={v}" for k, v in sorted(izum_drift.items())) or f"{len(PARKING_IZUM_TIMING_DEFAULTS)} keys")
proxy_drift = sorted(k for k, v in PARKING_ISPARK_PROXY_DEFAULTS.items() if penv.get(k) != v)
uenv = dis["services"].get("user-service", {}).get("environment", {})
check("ranking favourite factor off with user-service favourites off by example/default",
      penv.get("PARKIO_SPA_RANKING_FAVOURITES_ENABLED") == "false"
      and uenv.get("PARKIO_SPA_FAVOURITES_ENABLED") == "false",
      f"ranking={penv.get('PARKIO_SPA_RANKING_FAVOURITES_ENABLED')} favourites={uenv.get('PARKIO_SPA_FAVOURITES_ENABLED')}")
traffic_drift = sorted(k for k, v in PARKING_EVALUATION_TRAFFIC_DEFAULTS.items() if penv.get(k) != v)
check("parking ranking evaluations unclassified, no test accounts by example/default",
      not traffic_drift, ", ".join(traffic_drift) or f"{len(PARKING_EVALUATION_TRAFFIC_DEFAULTS)} keys")
budget_drift = sorted(k for k, v in PARKING_RECOMMENDATION_BUDGET_DEFAULTS.items() if penv.get(k) != v)
check("parking recommendation budgets: channel queries 3s, favourites lookup 300ms by example/default",
      not budget_drift, ", ".join(budget_drift) or f"{len(PARKING_RECOMMENDATION_BUDGET_DEFAULTS)} keys")
check("parking İSPARK proxy off (no host, port 3128) by example/default",
      not proxy_drift, ", ".join(proxy_drift) or f"{len(PARKING_ISPARK_PROXY_DEFAULTS)} keys")
nenv = dis["services"].get("notification-service", {}).get("environment", {})
check("notification Expo push bounds 2s/5s by example/default",
      nenv.get("PARKIO_EXPO_PUSH_CONNECT_TIMEOUT") == "2s" and nenv.get("PARKIO_EXPO_PUSH_READ_TIMEOUT") == "5s",
      f"{nenv.get('PARKIO_EXPO_PUSH_CONNECT_TIMEOUT')}/{nenv.get('PARKIO_EXPO_PUSH_READ_TIMEOUT')}")
# #732: Compose's own defaults would override application.yml, so they must stay the same values.
notification_yml = open(f"{root}/services/notification-service/src/main/resources/application.yml",
                        encoding="utf-8").read()
yml_defaults = {
    k: (m.group(1) if (m := re.search(r"\$\{" + k + r":([^}]*)\}", notification_yml)) else None)
    for k in SMART_RETURN_PROMPT_KEYS
}
prompt_drift = {k: (nenv.get(k), yml_defaults[k]) for k in SMART_RETURN_PROMPT_KEYS
                if yml_defaults[k] is None or nenv.get(k) != yml_defaults[k]}
check("notification Smart Return morning prompt defaults match application.yml by example/default",
      not prompt_drift,
      ", ".join(f"{k}: compose={c!r} yml={y!r}" for k, (c, y) in sorted(prompt_drift.items()))
      or f"{len(SMART_RETURN_PROMPT_KEYS)} keys")
# Only the names of drifted keys are printed, never the API key's value.
venv = dis["services"].get("ai-validation-service", {}).get("environment", {})
ai_drift = sorted(k for k, v in AI_VALIDATION_DEFAULTS.items() if venv.get(k) != v)
check("ai-validation Claude defaults (no key, claude-haiku-5-5, low, 2048) by example/default",
      not ai_drift, ", ".join(ai_drift) or f"{len(AI_VALIDATION_DEFAULTS)} keys")
ai_removed_left = sorted(k for k in AI_VALIDATION_REMOVED if k in venv)
check("ai-validation no longer passes the removed re-check switch (#815)",
      not ai_removed_left, ", ".join(ai_removed_left) or "none")
menv = dis["services"].get("moderation-service", {}).get("environment", {})
moderation_drift = {k: menv.get(k) for k, v in MODERATION_DEFAULTS.items() if menv.get(k) != v}
check("moderation-service reaches parking-service at http://parking-service:8083, appeal window P30D and "
      "reversals on by example/default",
      not moderation_drift,
      ", ".join(f"{k}={v}" for k, v in sorted(moderation_drift.items())) or f"{len(MODERATION_DEFAULTS)} keys")
spot_holds_drift = {k: penv.get(k) for k, v in PARKING_MODERATION_DEFAULTS.items() if penv.get(k) != v}
check("parking-service reaches moderation-service at http://moderation-service:8087 by example/default",
      not spot_holds_drift,
      ", ".join(f"{k}={v}" for k, v in sorted(spot_holds_drift.items())) or f"{len(PARKING_MODERATION_DEFAULTS)} keys")
mdenv = dis["services"].get("media-service", {}).get("environment", {})
media_drift = {k: mdenv.get(k) for k, v in MEDIA_DEFAULTS.items() if mdenv.get(k) != v}
check("media-service reaches parking-service at http://parking-service:8083 by example/default",
      not media_drift,
      ", ".join(f"{k}={v}" for k, v in sorted(media_drift.items())) or f"{len(MEDIA_DEFAULTS)} keys")
heap_drift = {k: mdenv.get(k) for k, v in MEDIA_HEAP_DEFAULTS.items() if mdenv.get(k) != v}
check("media-service gets 50% of its memory as heap by default",
      not heap_drift,
      ", ".join(f"{k}={v}" for k, v in sorted(heap_drift.items())) or f"{len(MEDIA_HEAP_DEFAULTS)} keys")
caddy_env = dis["services"].get("caddy", {}).get("environment", {})
caddyfile = open(f"{root}/docker/caddy/Caddyfile", encoding="utf-8").read()
caddy_drift = sorted(k for k, v in CADDY_DEFAULTS.items()
                     if caddy_env.get(k) != v or "{$" + k + ":" + v + "}" not in caddyfile)
check("caddy API body cap 1MB in Compose and Caddyfile by example/default",
      not caddy_drift, ", ".join(caddy_drift) or f"{len(CADDY_DEFAULTS)} keys")
gam_svc = dis["services"].get("gamification-service", {})
gam_left = sorted(k for k in GAMIFICATION_REMOVED_ENV if k in gam_svc.get("environment", {}))
if "redis" in gam_svc.get("depends_on", {}):
    gam_left.append("depends_on redis")
check("kafka-exporter keeps the parkio.* consumer groups",
      KAFKA_EXPORTER_GROUP_FILTER[1] in (dis["services"].get("kafka-exporter", {}).get("command") or []))
redis_script = "\n".join(str(a) for a in (dis["services"].get("redis", {}).get("command") or []))
check("redis keeps keys under a 256mb limit (noeviction) in both start branches",
      redis_script.count(REDIS_MEMORY_LIMIT[1]) == 2 and redis_script.count("--maxmemory ") == 2 and redis_script.count("--maxmemory-policy ") == 2,
      str(redis_script.count(REDIS_MEMORY_LIMIT[1])))
check("gamification-service neither gets Redis settings nor waits for Redis",
      not gam_left, ", ".join(gam_left) or "none")
check("kafka GC logs capped for the tmpfs",
      dis["services"].get("kafka", {}).get("environment", {}).get("KAFKA_GC_LOG_OPTS") == KAFKA_GC_LOG_OPTS)
check("kafka writes each batch to the disk before it answers",
      dis["services"].get("kafka", {}).get("environment", {}).get("KAFKA_LOG_FLUSH_INTERVAL_MESSAGES") == "1")
if "web" in dis["services"]:
    def expected_web_csp(model):
        # The same source list as the Caddyfile SPA policy, including its map default.
        cenv = model["services"]["caddy"].get("environment", {})
        return " ".join([
            "'self'",
            f"https://{cenv.get('PARKIO_DOMAIN')}",
            f"https://{cenv.get('PARKIO_MEDIA_DOMAIN')}",
            cenv.get("PARKIO_MAP_CONNECT_SRC") or "https://api.maptiler.com",
        ])
    sentinel = load("head-csp")
    scenv = sentinel["services"]["caddy"].get("environment", {})
    check("sentinel CSP inputs reach caddy",
          scenv.get("PARKIO_DOMAIN") == "api.csp-sentinel.invalid"
          and scenv.get("PARKIO_MEDIA_DOMAIN") == "media.csp-sentinel.invalid"
          and scenv.get("PARKIO_MAP_CONNECT_SRC") == "https://tiles.csp-sentinel.invalid https://*.maps.csp-sentinel.invalid")
    for label, model in (("example inputs", dis), ("sentinel inputs", sentinel)):
        value = model["services"]["web"].get("environment", {}).get("PARKIO_WEB_CSP_CONNECT_SRC")
        check(f"web CSP connect-src rendered from Caddy's inputs ({label})",
              value == expected_web_csp(model), value or "unset")
check("auth invite creation false by example/default", aenv.get("PARKIO_REGISTRATION_INVITE_CREATION_ENABLED") == "false")
check("auth invite ttl mapped", aenv.get("PARKIO_REGISTRATION_INVITE_TTL") == "P7D")
check(
    "auth invite token is interpolated synthetic value",
    aenv.get("PARKIO_REGISTRATION_INVITE_OPERATOR_TOKEN") == "SYNTH_PLACEHOLDER_value_0123456789abcdef",
)
prod_files = [
    ln.strip()
    for ln in open(f"{root}/docker/compose.production.files", encoding="utf-8")
    if ln.strip() and not ln.strip().startswith("#")
]
check(
    "auth overlay is in the production file set before the auth pin",
    "docker/docker-compose.auth-registration-env.yml" in prod_files
    and prod_files.index("docker/docker-compose.auth-registration-env.yml")
    < prod_files.index("docker/docker-compose.auth-release-pin.yml"),
)
check(
    "waitlist inbox stays activation-only (not in production file set)",
    "docker/docker-compose.waitlist-ops-inbox.yml" not in prod_files,
)
auth_overlay = open(f"{root}/docker/docker-compose.auth-registration-env.yml", encoding="utf-8").read()
check("auth overlay declares no image or volumes", "image:" not in auth_overlay and "volumes:" not in auth_overlay)
check("no export dir by default", not genv.get("PARKIO_WAITLIST_OPS_NOTIFICATIONS_EXPORT_DIR"))
check("no group_add / inbox mount by default",
      not dis["services"]["gateway-service"].get("group_add")
      and not any("waitlist-ops-inbox" in json.dumps(v) for v in dis["services"]["gateway-service"].get("volumes", [])))
check("no webhook-like key reaches gateway", not any("WEBHOOK" in k or "SLACK" in k for k in genv))
check("no service beyond gateway mentions slack_biz/inbox",
      not any("waitlist-ops-inbox" in json.dumps(v) for s, v in dis["services"].items()))

# 2. activation overlay
changed = [s for s in dis["services"] if s != "gateway-service" and dis["services"][s] != act["services"][s]]
check("overlay changes only gateway-service", changed == [], ",".join(changed) or "none")
g = act["services"]["gateway-service"]
check("overlay group_add = inbox gid", [str(x) for x in g.get("group_add", [])] == ["10500"], str(g.get("group_add")))
mounts = [v for v in g.get("volumes", []) if v.get("target") == "/var/lib/parkio/waitlist-ops-inbox"]
bind_options = mounts[0].get("bind", {}) if len(mounts) == 1 else {}
# Compose v2 releases differ here: newer versions retain an explicit false in
# JSON, while older versions validate the field but omit its false value. A
# rendered true always fails; an omission is accepted only with the exact
# source declaration present.
create_host_path_safe = (
    bind_options.get("create_host_path") is False
    or ("create_host_path" not in bind_options and source_disables_host_path_creation)
)
check("overlay bind mount (create_host_path=false, rw)",
      len(mounts) == 1 and mounts[0].get("type") == "bind"
      and mounts[0].get("source") == "/var/lib/parkio/waitlist-ops-inbox"
      and create_host_path_safe
      and not mounts[0].get("read_only"), json.dumps(mounts))
check("overlay sets EXPORT_DIR", g["environment"].get("PARKIO_WAITLIST_OPS_NOTIFICATIONS_EXPORT_DIR") == "/var/lib/parkio/waitlist-ops-inbox")
g2 = json.loads(json.dumps(g)); d2 = json.loads(json.dumps(dis["services"]["gateway-service"]))
for k in ("group_add",):
    g2.pop(k, None)
g2["volumes"] = [v for v in g2.get("volumes", []) if v.get("target") != "/var/lib/parkio/waitlist-ops-inbox"] or None
if g2["volumes"] is None: g2.pop("volumes")
g2["environment"].pop("PARKIO_WAITLIST_OPS_NOTIFICATIONS_EXPORT_DIR", None)
g2["environment"]["PARKIO_WAITLIST_OPS_NOTIFICATIONS_ENABLED"] = "false"
check("overlay adds nothing else to gateway", g2 == d2)
check("overlay fails without PARKIO_WAITLIST_OPS_INBOX_GID", missing_gid_fails)

print(f"SUMMARY base={base_ref} head={head} FAIL={len(fails)}")
sys.exit(1 if fails else 0)
PY
