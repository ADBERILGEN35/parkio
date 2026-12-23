#!/usr/bin/env bash
#
# Parkio - verify hosted-beta security boundaries (ports + gateway path probes).
#
# Usage:
#   PARKIO_ENV_FILE=docker/.env ./scripts/verify-security-boundaries.sh
#   GATEWAY_BASE_URL=http://localhost:8080 ./scripts/verify-security-boundaries.sh
#
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ENV_FILE="${PARKIO_ENV_FILE:-docker/.env.example}"
GATEWAY="${GATEWAY_BASE_URL:-http://localhost:8080}"
COMPOSE_FILES="-f docker/docker-compose.yml -f docker/docker-compose.apps.yml -f docker/docker-compose.hosted-beta.yml"

echo "=== Parkio security boundary verification ==="
echo "envFile=${ENV_FILE}"
echo "gateway=${GATEWAY}"

if [ -f "${ROOT}/${ENV_FILE}" ]; then
  docker compose --env-file "${ROOT}/${ENV_FILE}" ${COMPOSE_FILES} config --quiet
  echo "OK: compose config renders"
else
  echo "WARN: env file not found; skipping compose config"
fi

missed=0
if command -v curl >/dev/null 2>&1; then
  # --path-as-is: without it curl resolves the dots itself and never sends them.
  code="$(curl --path-as-is -sS -o /dev/null -w '%{http_code}' "${GATEWAY}/api/v1/analytics/users/../overview" || true)"
  if [ "${code}" = "400" ]; then
    echo "OK: gateway rejects path traversal (HTTP 400)"
  else
    echo "FAIL: expected HTTP 400 for traversal probe, got ${code:-unreachable}"
    missed=1
  fi

  code="$(curl --path-as-is -sS -o /dev/null -w '%{http_code}' \
    "${GATEWAY}/api/v1/parking/%2e%2e/%2e%2e/internal" || true)"
  if [ "${code}" = "400" ]; then
    echo "OK: gateway rejects encoded traversal (HTTP 400)"
  else
    echo "FAIL: expected HTTP 400 for encoded traversal, got ${code:-unreachable}"
    missed=1
  fi
else
  echo "FAIL: curl not available; the gateway was not probed"
  missed=1
fi

echo "Done. See docs/operations/security-boundaries.md for Kafka ACL owner tasks."
exit "$missed"
