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

# AWK helpers for the mutations: W is 1 inside the web site block, A inside its /api handle.
STATE='$0 == "{$PARKIO_WEB_DOMAIN} {" { W = 1 } W && $0 == "}" { W = 0 }
  W && $0 == "\thandle /api/* {" { A = 1 }'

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
# append NAME TEXT: the committed file with TEXT appended must be refused.
append() {
  drift "$1" "{ print } END { printf \"%s\", \"$2\" }"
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
  "$STATE"' A && $0 == "\t\timport parkio_gateway_api" { print "\t\treverse_proxy gateway-service:8080"; next } { print }'
drift "a header removed after the import on the web /api route" \
  "$STATE"' { print } A && $0 == "\t\timport parkio_gateway_api" { print "\t\theader -Strict-Transport-Security"; A = 0 }'
drift "a more specific web handle that skips the snippet" \
  "$STATE"' W && $0 == "\thandle /api/* {" { print "\thandle /api/v1/auth/* {"; print "\t\treverse_proxy {$PARKIO_GATEWAY_UPSTREAM}"; print "\t}" } { print }'
drift "a site-level directive on the web host" \
  '{ print } $0 == "{$PARKIO_WEB_DOMAIN} {" { print "\theader -Strict-Transport-Security" }'
drift "a named /api matcher inside the SPA handle" \
  "$STATE"' { print } W && $0 == "\thandle {" { print "\t\t@other path /API/v2/*" }'
drift "the snippet without HSTS" '$0 !~ /^\t\tStrict-Transport-Security / || seen++'
drift "the snippet that lets Via through" '$0 != "\t\t-Via" || seen++'
# Review of #975 (indentation, comments, extra site blocks, weakened snippet lines).
drift "A5: matcher and redir between the web handles, two-tab indented" \
  "$STATE"' { print } A && $0 == "\t}" { print "\t\t@auth path_regexp ^/[aA][pP][iI]/v1/auth/"; print "\t\tredir @auth https://{$PARKIO_DOMAIN}{uri}"; A = 0 }'
drift "A1b: HSTS removed between the web handles, two-tab indented" \
  "$STATE"' { print } A && $0 == "\t}" { print "\t\theader -Strict-Transport-Security"; A = 0 }'
drift "A2: HSTS removed at the top of the web host, space indented" \
  '{ print } $0 == "{$PARKIO_WEB_DOMAIN} {" { print "  header -Strict-Transport-Security" }'
append "B1: a path-scoped web site block answering itself" '\n{$PARKIO_WEB_DOMAIN}/api/v1/auth/* {\n\trespond 503\n}\n'
append "B2: a path-scoped web site block with its own proxy" \
  '\n{$PARKIO_WEB_DOMAIN}/api/v1/auth/* {\n\treverse_proxy {$PARKIO_GATEWAY_UPSTREAM}\n}\n'
append "B3: a path-scoped API site block" '\n{$PARKIO_DOMAIN}/api/v1/auth/* {\n\trespond 503\n}\n'
drift "C2: a forwarded-header deletion commented out" \
  '$0 == "\t\t\theader_up -X-Forwarded-Prefix" { print "\t\t\t#header_up -X-Forwarded-Prefix"; next } { print }'
drift "H1: the blocked actuator paths narrowed" \
  '/^\t@blocked_actuator path / { print "\t@blocked_actuator path /actuator/info"; next } { print }'
drift "S1: a forwarded prefix added to the snippet" \
  '{ print } $0 == "\t\t\theader_up -X-Forwarded-Ssl" { print "\t\t\theader_up X-Forwarded-Prefix /internal" }'

echo
if [ "$FAILED" -eq 0 ]; then
  echo "=== RESULT: PASS — all $TESTS assertions passed ==="
else
  echo "=== RESULT: FAIL — $FAILED of $TESTS assertions failed ==="
  exit 1
fi
