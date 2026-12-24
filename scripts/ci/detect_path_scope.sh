#!/usr/bin/env bash
# Emit run=true|false for path-scoped CI (#418). Intended for GitHub Actions detect jobs.
#
# Env:
#   EVENT_NAME — github.event_name
#   BASE_REF   — github.base_ref (pull_request only; unused otherwise)
#   PATH_REGEX — ERE matched against changed paths (one pattern)
#   IGNORE_REGEX — ERE, optional: changed paths that match it do not count
#   GITHUB_OUTPUT — Actions output file (optional; also prints run=...)
#
# run=false skips required work. A file that moved out of the scope therefore counts at its old path,
# and a diff or a pattern that git or grep cannot read fails the job instead of ending as run=false.
set -euo pipefail

: "${EVENT_NAME:?}"
: "${PATH_REGEX:?}"

emit() {
  local v="$1"
  echo "run=${v}"
  if [ -n "${GITHUB_OUTPUT:-}" ]; then
    echo "run=${v}" >> "$GITHUB_OUTPUT"
  fi
}

if [ "$EVENT_NAME" != "pull_request" ]; then
  emit true
  exit 0
fi

: "${BASE_REF:?}"
if ! git rev-parse --verify -q "origin/${BASE_REF}" >/dev/null; then
  git fetch --no-tags --prune origin "+refs/heads/${BASE_REF}:refs/remotes/origin/${BASE_REF}"
fi
base="$(git merge-base HEAD "origin/${BASE_REF}")"
changed="$(git -c core.quotePath=false diff --name-only --no-renames "${base}...HEAD")"

lines() { grep "$@" || [ "$?" -eq 1 ]; } # 1 says that no line was left; more is an error.
if [ -n "${IGNORE_REGEX:-}" ]; then
  changed="$(lines -vE -- "${IGNORE_REGEX}" <<< "$changed")"
fi
relevant="$(lines -E -- "${PATH_REGEX}" <<< "$changed")"
if [ -n "$relevant" ]; then
  emit true
else
  emit false
fi
