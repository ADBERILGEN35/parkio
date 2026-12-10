#!/usr/bin/env bash
# Static validation: render the full hosted-beta compose stack without starting containers.
#
# Usage (from repo root):
#   ./scripts/validate-hosted-beta-compose.sh
#   PARKIO_ENV_FILE=docker/.env ./scripts/validate-hosted-beta-compose.sh
#   PARKIO_DEPLOYMENT_PROFILE=azure-hosted-beta \
#     PARKIO_ENV_FILE=docker/.env.azure-hosted-beta.example \
#     ./scripts/validate-hosted-beta-compose.sh
#
# Azure profile merges five files via scripts/lib/deploy-common.sh:
#   docker-compose.yml + apps + images + hosted-beta + azure-hosted-beta
# Do not validate azure-hosted-beta.yml alone (or with only the base file):
# that overlay has no image/build and will fail with "neither an image nor a
# build context". Registry flags live on parking-service.environment in the
# azure overlay and must render as false by default.
#
# Exits non-zero if compose interpolation or merge fails.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ENV_FILE="${PARKIO_ENV_FILE:-docker/.env.hosted-beta.example}"
# shellcheck source=lib/deploy-common.sh
source "$ROOT/scripts/lib/deploy-common.sh"

cd "$ROOT"

if [ ! -f "$ENV_FILE" ]; then
  echo "ERROR: env file not found: $ENV_FILE" >&2
  exit 2
fi

export PARKIO_IMAGE_TAG="${PARKIO_IMAGE_TAG:-sha-validate}"
export PARKIO_GIT_SHA="${PARKIO_GIT_SHA:-validate}"
export PARKIO_IMAGE_CREATED="${PARKIO_IMAGE_CREATED:-1970-01-01T00:00:00Z}"

# hosted-beta.example may leave VITE_API_BASE_URL as a template; derive from PARKIO_DOMAIN when unset.
if [ -z "${VITE_API_BASE_URL:-}" ]; then
  domain="$(grep -E '^PARKIO_DOMAIN=' "$ENV_FILE" | head -1 | cut -d= -f2- || true)"
  if [ -n "$domain" ] && [[ "$domain" != *example.com* ]]; then
    export VITE_API_BASE_URL="https://${domain}/api/v1"
  else
    export VITE_API_BASE_URL="${VITE_API_BASE_URL:-https://api.beta.example.com/api/v1}"
  fi
fi

parkio_configure_deployment_profile "$ENV_FILE"

# Files consumed by Docker/nginx/Grafana/blackbox/bash must be UTF-8 (no UTF-16):
# a UTF-16 Dockerfile, nginx.conf, dashboard JSON or shell script fails at runtime
# with parse errors even though compose interpolation succeeds.
ENCODING_CHECK_FILES=(
  frontend/apps/web/Dockerfile
  frontend/apps/web/nginx.conf
  docker/blackbox/blackbox.yml
  docker/grafana/provisioning/dashboards/*.json
  scripts/*.sh
  .github/workflows/*.yml
)
encoding_errors=0
for pattern in "${ENCODING_CHECK_FILES[@]}"; do
  for f in $pattern; do
    [ -f "$f" ] || continue
    # UTF-16 (with or without BOM) shows up as NUL bytes in the first 200 bytes.
    if [ "$(head -c 200 "$f" | tr -cd '\0' | wc -c)" -gt 0 ]; then
      echo "ERROR: $f is not UTF-8 (contains NUL bytes — UTF-16?); Docker/nginx/bash cannot parse it" >&2
      encoding_errors=$((encoding_errors + 1))
    fi
  done
done
if [ "$encoding_errors" -gt 0 ]; then
  echo "ERROR: $encoding_errors file(s) with broken encoding" >&2
  exit 3
fi
echo "OK: config/script file encodings are UTF-8"

# The edge serves the gateway on the API host and on the web host's /api/ route with one snippet, so
# the body caps, the actuator block and the forwarded-header rules cannot differ between the two.
# caddy_block START prints the lines of the top-level block that starts with the line START.
caddy_block() {
  tr -d '\r' < docker/caddy/Caddyfile | awk -v start="$1" '$0 == start { inside = 1 } inside { print } inside && /^}$/ { exit }'
}
caddy_errors=0
snippet="$(caddy_block '(parkio_gateway_api) {')"
for required in 'max_size {$PARKIO_MAX_UPLOAD_SIZE:25MB}' 'max_size {$PARKIO_MAX_JSON_BODY_SIZE:1MB}' \
  '@blocked_actuator path /actuator/info' 'reverse_proxy gateway-service:8080 {' 'header_up X-Parkio-Edge-Relay 1' \
  'header_up -Forwarded' 'header_up -X-Forwarded-Prefix' 'header_up -X-Forwarded-Port' 'header_up -X-Forwarded-Ssl' \
  'encode zstd gzip'; do
  if ! grep -qF -- "$required" <<<"$snippet"; then
    echo "ERROR: docker/caddy/Caddyfile: the parkio_gateway_api snippet lacks '$required'" >&2
    caddy_errors=$((caddy_errors + 1))
  fi
done
# The API host is exactly the import, so nothing host-specific can be added to one of the two routes.
if [ "$(caddy_block '{$PARKIO_DOMAIN} {')" != $'{$PARKIO_DOMAIN} {\n\timport parkio_gateway_api\n}' ]; then
  echo "ERROR: docker/caddy/Caddyfile: the API host must be exactly 'import parkio_gateway_api'" >&2
  caddy_errors=$((caddy_errors + 1))
fi
# Forwarded-header and edge-marker rules, and the proxy to the gateway, live in the snippet only.
outside="$(tr -d '\r' < docker/caddy/Caddyfile | awk '/^\(parkio_gateway_api\) \{$/ { skip = 1 } !skip { print } skip && /^}$/ { skip = 0 }')"
if grep -vE '^[[:space:]]*#' <<<"$outside" | grep -qE 'header_up|gateway-service'; then
  echo "ERROR: docker/caddy/Caddyfile: header_up or gateway-service outside the parkio_gateway_api snippet" >&2
  caddy_errors=$((caddy_errors + 1))
fi
if ! caddy_block '{$PARKIO_WEB_DOMAIN} {' | grep -A1 -xF $'\thandle /api/* {' | grep -qxF $'\t\timport parkio_gateway_api'; then
  echo "ERROR: docker/caddy/Caddyfile: the web host's /api/* route does not import parkio_gateway_api" >&2
  caddy_errors=$((caddy_errors + 1))
fi
if caddy_block '{$PARKIO_WEB_DOMAIN} {' | grep -q 'gateway-service'; then
  echo "ERROR: docker/caddy/Caddyfile: the web host proxies to the gateway outside the shared snippet" >&2
  caddy_errors=$((caddy_errors + 1))
fi
[ "$caddy_errors" -eq 0 ] || exit 3
echo "OK: the API host and the web host's /api/ route share the gateway rules"

echo "=== validate-hosted-beta-compose ==="
echo "envFile=$ENV_FILE"
echo "deploymentProfile=$PARKIO_DEPLOYMENT_PROFILE"
echo "imageTag=$PARKIO_IMAGE_TAG"
echo "viteApi=$VITE_API_BASE_URL"
echo "composeFiles=$PARKIO_COMPOSE_FILES"
echo "runtimeServices=${PARKIO_RUNTIME_SERVICES[*]:-all}"
echo "disabledServices=${PARKIO_DISABLED_SERVICES[*]:-none}"

parkio_compose "$ENV_FILE" config --quiet
echo "OK: compose config rendered"

# Redis memory limit: every redis-server line of the rendered command carries --maxmemory below the
# container's mem_limit and --maxmemory-policy noeviction. 0 (no limit) is accepted with a warning.
# shellcheck source=lib/redis-memory.sh
. "$ROOT/scripts/lib/redis-memory.sh"
redis_model="$(parkio_compose "$ENV_FILE" config --format json redis)"
if redis_rendered_command_verdict "$redis_model"; then
  echo "OK: redis memory limit $RM_MESSAGE"
else
  redis_rc=$?
  if [ "$redis_rc" -eq 2 ]; then
    echo "WARN: redis memory limit: $RM_MESSAGE" >&2
  else
    echo "ERROR: redis memory limit: $RM_MESSAGE" >&2
    exit 5
  fi
fi

if [ "$PARKIO_DEPLOYMENT_PROFILE" = "azure-hosted-beta" ]; then
  rendered="$(mktemp)"
  runtime_list="$(mktemp)"
  trap 'rm -f "$rendered" "$runtime_list"' EXIT
  parkio_compose "$ENV_FILE" config --format json > "$rendered"

  # Compose v2.24+ omits inactive-profile services from the rendered model,
  # so their exclusion is asserted from the declared profile list and the
  # default active service set rather than from `.services[<svc>].profiles`.
  compose_profiles="$(parkio_compose "$ENV_FILE" config --profiles)"
  active_services="$(parkio_compose "$ENV_FILE" config --services)"
  parkio_validate_azure_disabled_services "$compose_profiles" "$active_services" || exit 4

  # Prefer system jq when present; otherwise use the Node guardrail so clean
  # Windows checkouts (Git Bash without jq) still validate the full Azure chain.
  printf '%s\n' "${PARKIO_RUNTIME_SERVICES[@]}" > "$runtime_list"
  node scripts/lib/assert-compose-resource-budget.mjs \
    --profile azure-hosted-beta \
    --runtime-services-file "$runtime_list" \
    < "$rendered"
  if command -v jq >/dev/null 2>&1; then
    [ "${#PARKIO_RUNTIME_SERVICES[@]}" -eq 32 ] || {
      echo "ERROR: Azure runtime service count must be 32, got ${#PARKIO_RUNTIME_SERVICES[@]}" >&2
      exit 4
    }
    for svc in "${PARKIO_RUNTIME_SERVICES[@]}"; do
      jq -e --arg svc "$svc" '.services[$svc] != null' "$rendered" >/dev/null || {
        echo "ERROR: Azure runtime service '$svc' missing from rendered config" >&2
        exit 4
      }
      jq -e --arg svc "$svc" '.services[$svc].platform == "linux/amd64"' "$rendered" >/dev/null || {
        echo "ERROR: Azure runtime service '$svc' does not enforce linux/amd64" >&2
        exit 4
      }
    done

    for svc in gateway-service auth-service user-service parking-service media-service \
      gamification-service notification-service moderation-service ai-validation-service analytics-service; do
      jq -e --arg svc "$svc" '.services[$svc].environment.PARKIO_TRACING_ENABLED == "false"' "$rendered" >/dev/null || {
        echo "ERROR: tracing is not disabled for '$svc'" >&2
        exit 4
      }
    done

    for flag in \
      PARKIO_MUNICIPAL_REGISTRY_CANDIDATE_GENERATION_ENABLED \
      PARKIO_MUNICIPAL_REGISTRY_REVIEW_API_ENABLED \
      PARKIO_MUNICIPAL_REGISTRY_REVIEWED_LINKING_ENABLED \
      PARKIO_MUNICIPAL_REGISTRY_AUTOMATIC_LINKING_ENABLED
    do
      jq -e --arg flag "$flag" \
        '.services["parking-service"].environment[$flag] == "false"' "$rendered" >/dev/null || {
        echo "ERROR: parking-service.$flag must default to false in rendered Azure compose" >&2
        exit 4
      }
    done

    # DATA-WP-11: public provenance publication is default-on for hosted-beta leave-on prep.
    jq -e \
      '.services["parking-service"].environment.PARKIO_MUNICIPAL_REGISTRY_PROVENANCE_PUBLICATION_ENABLED == "true"' \
      "$rendered" >/dev/null || {
      echo "ERROR: parking-service.PARKIO_MUNICIPAL_REGISTRY_PROVENANCE_PUBLICATION_ENABLED must default to true in rendered Azure compose (DATA-WP-11)" >&2
      exit 4
    }

    # DATA-WP-12: nearby duplicate-presentation is default-on for hosted-beta leave-on prep.
    jq -e \
      '.services["parking-service"].environment.PARKIO_MUNICIPAL_DISCOVERY_DUPLICATE_PRESENTATION_ENABLED == "true"' \
      "$rendered" >/dev/null || {
      echo "ERROR: parking-service.PARKIO_MUNICIPAL_DISCOVERY_DUPLICATE_PRESENTATION_ENABLED must default to true in rendered Azure compose (DATA-WP-12)" >&2
      exit 4
    }

    # PROVIDER-ISTANBUL-01C / WP-SPA-14 / WP-SPA-14B / WP-SPA-14D: Smart Parking rollout booleans default false.
    for spa_flag in PARKIO_SPA_RECOMMENDATIONS_ENABLED PARKIO_SPA_RANKING_ENABLED PARKIO_SPA_RANKING_SHADOW_ENABLED PARKIO_SPA_RANKING_EVALUATION_ENABLED PARKIO_SPA_RANKING_EVALUATION_ROLLUP_ENABLED; do
      jq -e --arg flag "$spa_flag" \
        '.services["parking-service"].environment[$flag] == "false"' "$rendered" >/dev/null || {
        echo "ERROR: parking-service.$spa_flag must default to false in rendered Azure compose" >&2
        exit 4
      }
    done
    jq -e '
      .services["parking-service"].environment.PARKIO_SPA_RANKING_SHADOW_SAMPLE_RATE == "0.0"
      or .services["parking-service"].environment.PARKIO_SPA_RANKING_SHADOW_SAMPLE_RATE == "0"
    ' "$rendered" >/dev/null || {
      echo "ERROR: parking-service.PARKIO_SPA_RANKING_SHADOW_SAMPLE_RATE must default to 0.0 in rendered Azure compose" >&2
      exit 4
    }
    jq -e \
      '.services.web.build.args.VITE_SMART_PARKING_ASSISTANT_ENABLED == "false"' \
      "$rendered" >/dev/null || {
      echo "ERROR: web.build.args.VITE_SMART_PARKING_ASSISTANT_ENABLED must default to false in rendered Azure compose" >&2
      exit 4
    }

    jq -e '
      [.services["parking-service"].volumes[]? | select(.type == "bind") | .source]
      | index("/opt/parkio/ops/data-wp-02b") != null
    ' "$rendered" >/dev/null || {
      echo "ERROR: parking-service is missing the DATA-WP-02B read-only operator mount in rendered Azure compose" >&2
      exit 4
    }

    jq -e '
      [.services["parking-service"].volumes[]? | select(.type == "bind") | .source]
      | index("/opt/parkio/ops/data-wp-08/boundary") != null
    ' "$rendered" >/dev/null || {
      echo "ERROR: parking-service is missing the DATA-WP-08 boundary read-only operator mount in rendered Azure compose" >&2
      exit 4
    }

    jq -e '
      [.services["parking-service"].volumes[]? | select(.type == "bind") | .source]
      | index("/opt/parkio/ops/data-wp-19/district-topology") != null
    ' "$rendered" >/dev/null || {
      echo "ERROR: parking-service is missing the DATA-WP-19 topology read-only operator mount in rendered Azure compose" >&2
      exit 4
    }

    jq -e '
      [.services["parking-service"].volumes[]? | select(.type == "bind") |
        select(
          .source == "/opt/parkio/ops/data-wp-02b" or
          .source == "/opt/parkio/ops/data-wp-08/boundary" or
          .source == "/opt/parkio/ops/data-wp-19/district-topology"
        ) | .read_only == true]
      | all
    ' "$rendered" >/dev/null || {
      echo "ERROR: parking-service operator asset mounts must remain read-only in rendered Azure compose" >&2
      exit 4
    }

    jq -e '
      [.services["parking-service"].volumes[]? | select(.type == "bind") | .source]
      | index("/opt/parkio/ops") == null
    ' "$rendered" >/dev/null || {
      echo "ERROR: parking-service must not broad-mount /opt/parkio/ops in rendered Azure compose" >&2
      exit 4
    }

    jq -e '
      [.services | to_entries[] as $service | $service.value.ports[]? |
        select((.host_ip // "") != "127.0.0.1") |
        select(
          $service.key != "caddy" or
          (((.published | tostring) == "80" or (.published | tostring) == "443") | not)
        )
      ] | length == 0
    ' "$rendered" >/dev/null || {
      echo "ERROR: rendered Azure profile exposes a non-Caddy port beyond loopback" >&2
      exit 4
    }

    jq -e '
      [.services.caddy.ports[] | select((.host_ip // "") != "127.0.0.1") | .published | tostring]
      | unique | sort == ["443", "80"]
    ' "$rendered" >/dev/null || {
      echo "ERROR: Caddy must be the only public service and publish exactly 80 and 443" >&2
      exit 4
    }

    jq -e '.services.prometheus.command | index("--storage.tsdb.retention.time=7d") != null' "$rendered" >/dev/null
    jq -e '.services.grafana.depends_on | keys == ["prometheus"]' "$rendered" >/dev/null
    echo "OK: Azure runtime services=32 disabled=4 publicPorts=80,443 tracing=false registryFlags=false operatorMounts=wp02b,wp08,wp19"
  else
    if ! command -v node >/dev/null 2>&1; then
      echo "ERROR: jq or node is required for Azure compose post-checks" >&2
      exit 4
    fi
    node "$ROOT/scripts/lib/assert-azure-compose-config.js" "$rendered" "$runtime_list"
  fi
fi
