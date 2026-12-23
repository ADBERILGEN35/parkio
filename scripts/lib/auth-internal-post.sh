#!/usr/bin/env bash
# parkio_auth_post PATH JSON_BODY "Header: value"...
# POST to an internal endpoint of auth-service, the answer on stdout. Without AUTH_SERVICE_URL the request is
# made inside the auth-service container (PARKIO_AUTH_CONTAINER), because production publishes no service port.
# The headers and the body go to curl by standard input: arguments are visible in the process list.

_parkio_curl_quote() {
  local value="${1//\\/\\\\}"
  printf '"%s"' "${value//\"/\\\"}"
}

parkio_auth_post() {
  local path="$1" body="$2" header config
  shift 2
  config="request = \"POST\"
url = $(_parkio_curl_quote "${AUTH_SERVICE_URL:-http://localhost:8081}${path}")
header = \"Content-Type: application/json\"
data = $(_parkio_curl_quote "$body")"
  for header in "$@"; do
    config+=$'\n'"header = $(_parkio_curl_quote "$header")"
  done
  if [ -n "${AUTH_SERVICE_URL:-}" ]; then
    printf '%s\n' "$config" | curl --fail --silent --show-error --config -
  else
    printf '%s\n' "$config" | docker exec -i "${PARKIO_AUTH_CONTAINER:-parkio-auth-service-1}" \
      curl --fail --silent --show-error --config -
  fi
}
