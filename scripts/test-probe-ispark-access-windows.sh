#!/usr/bin/env bash
# Tests probe-ispark-access-windows.sh with a fake clock and a fake curl. No network, no waiting.
set -euo pipefail

PROBE="$(cd "$(dirname "$0")" && pwd)/probe-ispark-access-windows.sh"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# Exported functions replace the commands. sleep advances the clock, by an extra hour at PAUSE_HOUR
# (UTC), and curl times out in the UTC hours listed in BLOCKED_HOURS.
export FAKE_CLOCK="$WORK/clock"
date() { echo "$(<"$FAKE_CLOCK")"; }
sleep() {
  local now=$(<"$FAKE_CLOCK") pause=0
  if ((now % 86400 / 3600 == ${PAUSE_HOUR:--1})); then pause=3600; fi
  echo $((now + $1 + pause)) > "$FAKE_CLOCK"
}
curl() {
  local hour=$(($(<"$FAKE_CLOCK") % 86400 / 3600))
  if [[ " $BLOCKED_HOURS " == *" $hour "* ]]; then
    printf 'http=000 connect=0.000000s bytes=0'
    return 28
  fi
  printf 'http=200 connect=0.030000s bytes=53571'
}
export -f date sleep curl

fail() { echo "FAIL: $1" >&2; cat "$WORK/out" >&2; exit 1; }
has() { grep -qF -- "$1" "$WORK/out" || fail "missing: $1"; }
set_clock() { echo $((20000 * 86400 + $1)) > "$FAKE_CLOCK"; } # day 20000 is 2024-10-04

# run START_SECOND_OF_DAY BLOCKED_HOURS EXPECTED_EXIT: a whole probe run.
run() {
  set_clock "$1"
  local code=0
  BLOCKED_HOURS="$2" bash "$PROBE" > "$WORK/out" 2>&1 || code=$?
  [ "$code" -eq "$3" ] || fail "start=$1 blocked='$2': exit $code, expected $3"
}

# ends START_SECOND_OF_DAY EXPECTED_END: only the planned end, which the first line states.
ends() {
  set_clock "$1"
  BLOCKED_HOURS="" bash "$PROBE" 2> /dev/null | head -n 1 > "$WORK/out" || true
  has "until=$2"
}

ends $((15 * 3600)) 2024-10-05T06:00:00Z      # a window that starts now counts as whole
ends $((17 * 3600 + 60)) 2024-10-05T17:00:00Z # tonight, then tomorrow evening
ends $((22 * 3600 + 60)) 2024-10-06T06:00:00Z # the longest run, just under 32 hours

run $((14 * 3600)) "" 0
has "2024-10-04T14:00:00Z window=outside http=200 connect=0.030000s bytes=53571 curl_exit=0"
has "2024-10-04T15:00:00Z window=evening"
has "2024-10-04T17:00:00Z window=outside"
has "2024-10-04T22:00:00Z window=night"
has "2024-10-05T05:55:00Z window=night"
has "summary window=evening samples=24 http_200=24 result=PASS"
has "summary window=night samples=96 http_200=96 result=PASS"
[ "$(grep -c 'curl_exit=' "$WORK/out")" -eq 192 ] || fail "expected one request every 5 minutes for 16 hours"

# The night is blocked. The host is also paused from 14:00 to 15:05, and the samples it missed are
# skipped, not sent in a burst.
PAUSE_HOUR=14 run $((14 * 3600)) "22 23 0 1 2 3 4 5" 1
has "window=night http=000 connect=0.000000s bytes=0 curl_exit=28"
has "summary window=evening samples=23 http_200=23 result=PASS"
has "summary window=night samples=96 http_200=0 result=FAIL"
[ "$(grep -c 'curl_exit=' "$WORK/out")" -eq 180 ] || fail "expected the paused samples to be skipped"

echo "probe-ispark-access-windows: all tests passed"
