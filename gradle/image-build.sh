#!/usr/bin/env bash
# Runs Gradle inside a service image build: `bash gradle/image-build.sh <gradle arguments>` (every services/*/Dockerfile).
#
#   - The build context `gradle-ro-dep-cache` may hold dependencies, this repository's Gradle distribution and
#     the script that asks a copy of Maven Central first (scripts/ci/gradle_ro_dep_cache.py). What is there is
#     used; without it Gradle downloads everything from the declared repositories.
#   - A failed download is tried again, twice at most: the wrapper asks once for the distribution, and a 429 of
#     Maven Central can outlast Gradle's own retries. The next attempt keeps what the last one downloaded. Any
#     other failure (compilation, a dependency no repository has, 401, 403, 404) ends the build at once.
#
# Nothing here changes what Gradle builds, and the build stage is in no published layer.
set -uo pipefail

context="${GRADLE_RO_DEP_CONTEXT:-/gradle-ro-dep-cache}"
home="${GRADLE_USER_HOME:-$HOME/.gradle}"

if [ -d "$context/modules-2" ]; then
  export GRADLE_RO_DEP_CACHE="$context"
fi
if [ -d "$context/wrapper/dists" ]; then
  # A copy, because the wrapper writes a lock file beside the distribution. It looks the directory up by the
  # name and the address in gradle-wrapper.properties and downloads when it is not there.
  mkdir -p "$home/wrapper/dists" && cp -R "$context/wrapper/dists/." "$home/wrapper/dists/" || exit 1
fi
if [ -d "$context/init.d" ]; then
  mkdir -p "$home/init.d" && cp "$context/init.d/"*.gradle.kts "$home/init.d/" || exit 1
fi

failed_download='Received status code (429|5[0-9][0-9])|HTTP response code: (429|5[0-9][0-9])'
failed_download+='|failed: timeout|[Tt]imed out|Connection (reset|refused)|Network is unreachable|No route to host'
failed_download+='|UnknownHostException|Name or service not known|[Tt]emporary failure in name resolution'
failed_download+='|NoHttpResponseException|failed to respond|Unexpected end of file from server|Premature (EOF|end of)'
failed_download+='|SSLHandshakeException|Remote host terminated the handshake'

log="$(mktemp)" || exit 1
for pause in 60 120 0; do
  ./gradlew "$@" 2>&1 | tee "$log"
  status=${PIPESTATUS[0]}
  [ "$status" -ne 0 ] || break
  [ "$pause" -ne 0 ] || break
  grep -qE "$failed_download" "$log" || break
  # The compiler prints source lines, which may contain the same words.
  grep -qE 'Compilation (failed|error)' "$log" && break
  echo "image-build: a download failed; next attempt in ${pause} s"
  sleep "$pause"
done
rm -f "$log"
exit "$status"
