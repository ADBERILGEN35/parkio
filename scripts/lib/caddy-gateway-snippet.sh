# shellcheck shell=bash
# The edge serves the gateway on the API host and on the web host's /api/ route with one snippet,
# parkio_gateway_api, so the body caps, the response headers, the actuator block and the forwarded-header
# rules cannot differ between the two (owner decision D-F4, docs/operations/web-same-origin-api.md).
# Used by scripts/validate-hosted-beta-compose.sh; tested by scripts/test-caddy-gateway-snippet.sh.
#
#   caddy_gateway_snippet_check CADDYFILE
# Prints one ERROR line per drift to stderr; returns 0 when there is none, 1 otherwise.

# caddy_block FILE START: the lines of the top-level block that starts with the line START.
caddy_block() {
  tr -d '\r' < "$1" | awk -v start="$2" '$0 == start { inside = 1 } inside { print } inside && /^}$/ { exit }'
}

caddy_gateway_snippet_check() {
  local file="$1" errors=0 snippet required outside web_lines
  snippet="$(caddy_block "$file" '(parkio_gateway_api) {')"
  for required in 'max_size {$PARKIO_MAX_UPLOAD_SIZE:25MB}' 'max_size {$PARKIO_MAX_JSON_BODY_SIZE:1MB}' \
    '@blocked_actuator path /actuator/info' 'reverse_proxy gateway-service:8080 {' 'header_up X-Parkio-Edge-Relay 1' \
    'header_up -Forwarded' 'header_up -X-Forwarded-Prefix' 'header_up -X-Forwarded-Port' 'header_up -X-Forwarded-Ssl' \
    'Strict-Transport-Security' 'encode zstd gzip'; do
    if ! grep -qF -- "$required" <<<"$snippet"; then
      echo "ERROR: $file: the parkio_gateway_api snippet lacks '$required'" >&2
      errors=$((errors + 1))
    fi
  done
  # The API host is exactly the import, so nothing host-specific can be added to one of the two routes.
  if [ "$(caddy_block "$file" '{$PARKIO_DOMAIN} {')" != $'{$PARKIO_DOMAIN} {\n\timport parkio_gateway_api\n}' ]; then
    echo "ERROR: $file: the API host must be exactly 'import parkio_gateway_api'" >&2
    errors=$((errors + 1))
  fi
  # The web host has exactly two routes at its top level: /api/* with only the import, and the SPA.
  # Handle blocks are mutually exclusive, so nothing inside the SPA handle can reach an /api/ request,
  # and no directive, matcher or handle beside the two can apply to one.
  web_lines="$(caddy_block "$file" '{$PARKIO_WEB_DOMAIN} {' | grep -vE '^[[:space:]]*(#|$)')"
  if [[ "$web_lines" != *$'\n\thandle /api/* {\n\t\timport parkio_gateway_api\n\t}\n'* ]]; then
    echo "ERROR: $file: the web host's /api/* route must be exactly 'import parkio_gateway_api'" >&2
    errors=$((errors + 1))
  fi
  if [ "$(grep -E $'^\t[^\t]' <<<"$web_lines")" != $'\thandle /api/* {\n\t}\n\thandle {\n\t}' ]; then
    echo "ERROR: $file: the web host must hold only 'handle /api/* { import parkio_gateway_api }' and the SPA 'handle { }'" >&2
    errors=$((errors + 1))
  fi
  if [ "$(grep -ciE '(^|[[:space:]])/api' <<<"$web_lines")" != 1 ]; then
    echo "ERROR: $file: the web host names /api outside its 'handle /api/* {' line" >&2
    errors=$((errors + 1))
  fi
  # Forwarded-header and edge-marker rules, and the proxy to the gateway, live in the snippet only.
  outside="$(tr -d '\r' < "$file" | awk '/^\(parkio_gateway_api\) \{$/ { skip = 1 } !skip { print } skip && /^}$/ { skip = 0 }')"
  if grep -vE '^[[:space:]]*#' <<<"$outside" | grep -qE 'header_up|gateway-service'; then
    echo "ERROR: $file: header_up or gateway-service outside the parkio_gateway_api snippet" >&2
    errors=$((errors + 1))
  fi
  [ "$errors" -eq 0 ]
}
