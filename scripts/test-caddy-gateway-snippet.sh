#!/usr/bin/env bash
# Tests for scripts/lib/caddy-gateway-snippet.sh: the committed Caddyfile passes, and each drift between
# the API host and the web host's /api/ route fails. No Caddy, no container.
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=lib/caddy-gateway-snippet.sh
. "$ROOT/scripts/lib/caddy-gateway-snippet.sh"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
tr -d '\r' < "$ROOT/docker/caddy/Caddyfile" > "$TMP/good"
TESTS=0
FAILED=0

# drift NAME AWK_PROGRAM: the committed file run through AWK_PROGRAM must be refused.
drift() {
  TESTS=$((TESTS + 1))
  awk "$2" "$TMP/good" > "$TMP/drift"
  if cmp -s "$TMP/good" "$TMP/drift"; then
    echo "FAIL $1: the mutation changed nothing (the test no longer matches the Caddyfile)"
    FAILED=$((FAILED + 1))
  elif caddy_gateway_snippet_check "$TMP/drift" 2> "$TMP/err"; then
    echo "FAIL $1: accepted"
    FAILED=$((FAILED + 1))
  else
    echo "PASS $1: refused ($(head -1 "$TMP/err" | sed 's/^ERROR: [^:]*: //'))"
  fi
}

TESTS=$((TESTS + 1))
if caddy_gateway_snippet_check "$TMP/good" 2> "$TMP/err"; then
  echo "PASS the committed Caddyfile is accepted"
else
  echo "FAIL the committed Caddyfile is refused:"; sed 's/^/     | /' "$TMP/err"
  FAILED=$((FAILED + 1))
fi

drift "a forwarded-header line dropped from the snippet" '$0 != "\t\t\theader_up -X-Forwarded-Port"'
drift "an extra header_up on the API host" \
  '{ print } $0 == "{$PARKIO_DOMAIN} {" { print "\theader_up X-Extra 1" }'
drift "the web /api route proxies to the gateway directly" \
  '$0 == "\t\timport parkio_gateway_api" && api { print "\t\treverse_proxy gateway-service:8080"; next } { print } $0 == "\thandle /api/* {" { api = 1 } $0 == "\t}" { api = 0 }'
drift "a header removed after the import on the web /api route" \
  '{ print } $0 == "\t\timport parkio_gateway_api" { print "\t\theader -Strict-Transport-Security" }'
drift "a more specific web handle that skips the snippet" \
  '$0 == "\thandle /api/* {" { print "\thandle /api/v1/auth/* {"; print "\t\treverse_proxy {$PARKIO_GATEWAY_UPSTREAM}"; print "\t}"; print "" } { print }'
drift "a site-level directive on the web host" \
  '{ print } $0 == "{$PARKIO_WEB_DOMAIN} {" { print "\theader -Strict-Transport-Security" }'
drift "a named /api matcher inside the SPA handle" \
  '{ print } $0 == "\thandle {" { print "\t\t@other path /API/v2/*" }'
drift "the snippet without HSTS" '$0 !~ /^\t\tStrict-Transport-Security / || seen++'

echo
if [ "$FAILED" -eq 0 ]; then
  echo "=== RESULT: PASS — all $TESTS assertions passed ==="
else
  echo "=== RESULT: FAIL — $FAILED of $TESTS assertions failed ==="
  exit 1
fi
