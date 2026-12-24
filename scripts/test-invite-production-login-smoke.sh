#!/usr/bin/env bash
# Regression gate for PROD-DEPLOY-01A-R9H: a clean invite-production database
# must not inherit hosted-beta's seeded real-E2E login assumption.

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

tmp="$(mktemp -d)"
cleanup() { rm -rf -- "$tmp"; }
trap cleanup EXIT HUP INT TERM
mkdir -p "$tmp/bin"

cat > "$tmp/bin/curl" <<'FAKE_CURL'
#!/usr/bin/env bash
set -euo pipefail

output=""
headers=""
url=""
data=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    -o) output="$2"; shift 2 ;;
    -D) headers="$2"; shift 2 ;;
    -d|--data|--data-raw|--data-binary) data="$2"; shift 2 ;;
    -w|--write-out|--connect-timeout|-H|--header|--max-redirs)
      shift 2
      ;;
    -s|-S|-sS|-f|-fsS) shift ;;
    http://*|https://*) url="$1"; shift ;;
    *) shift ;;
  esac
done

case "${PARKIO_TEST_LOGIN:-} $url" in
  "nobody "*|"gone "*/auth/login) printf 000; exit 7 ;;  # nobody listens: curl writes 000 and no body, and fails
esac
[ -n "$headers" ] && : > "$headers"
body='{}'
code=200
case "$url" in
  */actuator/info)
    body='{"deployment":{"environment":"invite-production","gitSha":"0000000000000000000000000000000000000000"}}'
    ;;
  */actuator/health)
    body='{"status":"UP"}'
    ;;
  */auth/.well-known/jwks.json)
    body='{"keys":[{"kid":"test","kty":"RSA","alg":"RS256"}]}'
    ;;
  */parking/spots/nearby*)
    code=401
    body='{"code":"UNAUTHORIZED"}'
    ;;
  */auth/login)
    code=401
    body='{"code":"INVALID_CREDENTIALS","message":"Invalid email or password."}'
    [ -z "${PARKIO_TEST_LOGIN:-}" ] || { code="${PARKIO_TEST_LOGIN%% *}"; body="${PARKIO_TEST_LOGIN#* }"; }
    printf '%s' "$data" > "$PARKIO_TEST_LOGIN_PAYLOAD"
    ;;
  http://127.0.0.1:8083/*)
    code=000
    ;;
esac

[ -n "$output" ] && printf '%s' "$body" > "$output"
printf '%s' "$code"
case "$url" in */"${PARKIO_TEST_BREAKS_OFF:-nothing}") exit 18 ;; esac  # curl has written the status before it fails
FAKE_CURL
chmod +x "$tmp/bin/curl"

output="$tmp/smoke.out"
payload="$tmp/login.json"
PATH="$tmp/bin:$PATH" \
  TMPDIR="$tmp" \
  PARKIO_TEST_LOGIN_PAYLOAD="$payload" \
  PARKIO_DEPLOYMENT_PROFILE=invite-production \
  PARKIO_GATEWAY_URL=http://127.0.0.1:8080 \
  PARKIO_EXPECTED_GIT_SHA=0000000000000000000000000000000000000000 \
  PARKIO_SMOKE_EXPECT_DIRECT_BLOCKED=1 \
  bash scripts/smoke-hosted-beta.sh > "$output" 2>&1

grep -q 'PASS: clean-production login rejects unprovisioned credentials (401 INVALID_CREDENTIALS)' "$output"
grep -q '=== smoke summary: pass=7 fail=0 ===' "$output"
if grep -q 'user@real-e2e.parkio.local' "$payload"; then
  echo 'FAIL: invite-production smoke inherited hosted-beta credentials' >&2
  exit 1
fi
grep -q 'invite-production-smoke@parkio.invalid' "$payload"

if PATH="$tmp/bin:$PATH" \
    TMPDIR="$tmp" \
    PARKIO_TEST_LOGIN_PAYLOAD="$payload" \
    PARKIO_DEPLOYMENT_PROFILE=invite-production \
    PARKIO_GATEWAY_URL=http://127.0.0.1:8080 \
    PARKIO_REAL_USER_EMAIL=only-identifier-present \
    bash scripts/smoke-hosted-beta.sh > "$tmp/partial.out" 2>&1; then
  echo 'FAIL: partial invite-production smoke credentials were accepted' >&2
  exit 1
fi
grep -q 'must provide both identifier and password' "$tmp/partial.out"

# Production has no seeded account. --no-account proves it from outside; without the option the account stays required.
PATH="$tmp/bin:$PATH" TMPDIR="$tmp" PARKIO_TEST_LOGIN_PAYLOAD="$payload" PARKIO_DEPLOYMENT_PROFILE=azure-hosted-beta \
  bash scripts/smoke-hosted-beta.sh --no-account > "$output" 2>&1
grep -q '=== Parkio smoke (https://api.parkio.dev) ===' "$output"
grep -q 'PASS: clean-production login rejects unprovisioned credentials (401 INVALID_CREDENTIALS)' "$output"
grep -q '=== smoke summary: pass=5 fail=0 ===' "$output"
grep -q '@parkio.invalid' "$payload"
# Only the refusal of the sign-in counts. A gateway that is down or answers something else is a failed check
# with a summary, not a script that breaks off.
expect_failure() { # the answer to the sign-in, what the check says about it, the summary
  if PATH="$tmp/bin:$PATH" TMPDIR="$tmp" PARKIO_TEST_LOGIN_PAYLOAD="$payload" PARKIO_TEST_LOGIN="$1" \
      PARKIO_DEPLOYMENT_PROFILE=azure-hosted-beta bash scripts/smoke-hosted-beta.sh --no-account > "$output" 2>&1; then
    echo "FAIL: the smoke test passed with the answer '$1'" >&2
    exit 1
  fi
  if ! grep -qxF "FAIL: clean-production login rejection expected 401 INVALID_CREDENTIALS, got $2" "$output" \
      || ! grep -qxF "=== smoke summary: $3 ===" "$output" || grep -q Traceback "$output"; then
    echo "FAIL: with the answer '$1' the smoke test must report '$2' and '$3', and nothing else. It wrote:" >&2
    cat "$output" >&2
    exit 1
  fi
}
expect_failure '502 <html>Bad Gateway</html>' '502 <no-code>' 'pass=4 fail=1'
expect_failure '401 {"code":"UNAUTHORIZED"}' '401 UNAUTHORIZED' 'pass=4 fail=1'
expect_failure '429 {"code":"INVALID_CREDENTIALS"}' '429 INVALID_CREDENTIALS' 'pass=4 fail=1'
expect_failure '200 {"accessToken":"example"}' '200 <no-code>' 'pass=4 fail=1'
expect_failure gone '000 <no-code>' 'pass=4 fail=1'
expect_failure nobody '000 <no-code>' 'pass=1 fail=4'
# An answer that breaks off half way is no healthy gateway, although its status was 200.
if PATH="$tmp/bin:$PATH" TMPDIR="$tmp" PARKIO_TEST_LOGIN_PAYLOAD="$payload" PARKIO_TEST_BREAKS_OFF=actuator/health \
    PARKIO_DEPLOYMENT_PROFILE=azure-hosted-beta bash scripts/smoke-hosted-beta.sh --no-account > "$output" 2>&1 \
    || ! grep -qxF 'FAIL: gateway health (000)' "$output" \
    || ! grep -qxF '=== smoke summary: pass=4 fail=1 ===' "$output"; then
  echo 'FAIL: an answer that breaks off must be a failed check. The smoke test wrote:' >&2
  cat "$output" >&2
  exit 1
fi
for profile in azure-hosted-beta hosted-beta; do
  if PARKIO_DEPLOYMENT_PROFILE="$profile" bash scripts/smoke-hosted-beta.sh --check-credentials > "$tmp/none.out" 2>&1; then
    echo "FAIL: $profile smoke without --no-account must require the seeded account" >&2
    exit 1
  fi
done

echo 'Invite-production clean-login smoke contract: PASS'
