#!/usr/bin/env bash
set -euo pipefail

# Bootstraps the first SUPER_ADMIN via auth-service internal endpoint.
#
# Required environment variables:
#   PARKIO_ADMIN_BOOTSTRAP_TOKEN  - shared bootstrap secret (must match auth-service config)
#   PARKIO_GATEWAY_INTERNAL_SECRET - X-Gateway-Auth header value (required by GatewayAuthFilter)
#   BOOTSTRAP_EMAIL               - existing ACTIVE, verified user email to promote
#
# Optional:
#   AUTH_SERVICE_URL              - ask this address from here instead of asking inside the container
#   PARKIO_AUTH_CONTAINER         - default parkio-auth-service-1
#
# On the host: docs/operations/ADMIN-PANEL.md, "First SUPER_ADMIN bootstrap".

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=lib/auth-internal-post.sh
source "$ROOT/scripts/lib/auth-internal-post.sh"

BOOTSTRAP_EMAIL="${1:-${BOOTSTRAP_EMAIL:-}}"
if [[ -z "${BOOTSTRAP_EMAIL}" ]]; then
  echo "Usage: $0 <email>   or set BOOTSTRAP_EMAIL" >&2
  exit 1
fi
PARKIO_GATEWAY_INTERNAL_SECRET="${PARKIO_GATEWAY_INTERNAL_SECRET:?PARKIO_GATEWAY_INTERNAL_SECRET is required}"
PARKIO_ADMIN_BOOTSTRAP_TOKEN="${PARKIO_ADMIN_BOOTSTRAP_TOKEN:?PARKIO_ADMIN_BOOTSTRAP_TOKEN is required}"

parkio_auth_post /internal/auth/admin/bootstrap-super-admin \
  "$(python3 -c 'import json,sys; print(json.dumps({"email": sys.argv[1]}))' "$BOOTSTRAP_EMAIL")" \
  "X-Gateway-Auth: ${PARKIO_GATEWAY_INTERNAL_SECRET}" \
  "X-Parkio-Admin-Bootstrap-Token: ${PARKIO_ADMIN_BOOTSTRAP_TOKEN}"

echo "Bootstrapped SUPER_ADMIN for ${BOOTSTRAP_EMAIL}"
