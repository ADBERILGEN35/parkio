#!/usr/bin/env bash
# #523: does İBB accept this host's address during the İSPARK access windows?
# Run it on the candidate VPS before İSPARK traffic is sent through it. It sends one direct GET every
# 5 minutes, without retries, until one whole evening window (15:00-17:00 UTC) and one whole night
# window (22:00-06:00 UTC) have passed. That takes at most 32 hours. Needs bash 4.2+ and curl.
#
#   nohup bash probe-ispark-access-windows.sh > ispark-probe.log 2>&1 &
#
# Each sample logs the UTC time, the HTTP status and the TCP connect time. The last lines are one
# summary per window. Exit code: 0 when every sample inside the windows got HTTP 200, otherwise 1.
set -euo pipefail

URL="https://api.ibb.gov.tr/ispark/Park"
UA="${PARKIO_EGRESS_PROBE_UA:-ParkioMunicipalEgressProbe/1.0}"
INTERVAL=300
DAY=86400
EVENING_START=$((15 * 3600)) EVENING_END=$((17 * 3600))
NIGHT_START=$((22 * 3600)) NIGHT_END=$((6 * 3600))

# The Unix epoch starts at 00:00 UTC, so epoch % DAY is the UTC time of day.
set_window() {
  local second=$(($1 % DAY))
  window=outside
  if ((second >= EVENING_START && second < EVENING_END)); then
    window=evening
  elif ((second >= NIGHT_START || second < NIGHT_END)); then
    window=night
  fi
}

# next_start NOW SECOND_OF_DAY: the first time at or after NOW with that UTC time of day.
next_start() { echo $(($1 + ($2 - $1 % DAY + DAY) % DAY)); }

start=$(date -u +%s)
evening_end=$(($(next_start "$start" "$EVENING_START") + EVENING_END - EVENING_START))
night_end=$(($(next_start "$start" "$NIGHT_START") + DAY - NIGHT_START + NIGHT_END))
end=$((evening_end > night_end ? evening_end : night_end))

declare -A samples=([evening]=0 [night]=0 [outside]=0) ok=([evening]=0 [night]=0 [outside]=0)
TZ=UTC printf 'probe_url=%s until=%(%Y-%m-%dT%H:%M:%SZ)T\n' "$URL" "$end"

now=$start
while ((now < end)); do
  set_window "$now"
  # curl prints the -w line even when the request fails (http=000); curl_exit 28 is a timeout.
  curl_exit=0
  result=$(curl -s -o /dev/null -w 'http=%{http_code} connect=%{time_connect}s bytes=%{size_download}' \
    --connect-timeout 5 --max-time 15 -A "$UA" "$URL") || curl_exit=$?
  TZ=UTC printf '%(%Y-%m-%dT%H:%M:%SZ)T window=%s %s curl_exit=%s\n' "$now" "$window" "$result" "$curl_exit"
  samples[$window]=$((samples[$window] + 1))
  if ((curl_exit == 0)) && [[ $result == "http=200 "* ]]; then
    ok[$window]=$((ok[$window] + 1))
  fi
  # Sleep to the next 5-minute mark. Samples missed while the host was paused are not made up.
  sleep $((INTERVAL - ($(date -u +%s) - start) % INTERVAL))
  now=$(date -u +%s)
done

status=0
for window in evening night; do
  verdict=PASS
  if ((samples[$window] == 0 || ok[$window] < samples[$window])); then
    verdict=FAIL
    status=1
  fi
  echo "summary window=$window samples=${samples[$window]} http_200=${ok[$window]} result=$verdict"
done
echo "summary window=outside samples=${samples[outside]} http_200=${ok[outside]}"
exit "$status"
