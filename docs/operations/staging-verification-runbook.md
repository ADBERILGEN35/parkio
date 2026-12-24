# Staging Verification Runbook

## Quick start (local, isolated)

Stop your own `parkio` stack first: the container names are fixed, so two stacks cannot run side by side.

```bash
export PARKIO_ENVIRONMENT_TYPE=STAGING_LOCAL
export PARKIO_STAGING_ISOLATION_MARKER="wp062-local-$(date +%s)"
export COMPOSE_PROJECT_NAME="parkio-wp062-$(date +%s)"
export PARKIO_STAGING_RUN_RESTORE=yes
export PARKIO_STAGING_ALLOW_DESTRUCTIVE=yes

cp -n docker/.env.example docker/.env      # keeps an env file that is already there
docker compose --env-file docker/.env -f docker/docker-compose.yml up -d --wait \
  postgres-auth postgres-user postgres-parking postgres-media \
  postgres-gamification postgres-notification postgres-moderation \
  postgres-analytics postgres-ai-validation postgres-gateway

chmod +x scripts/staging/*.sh scripts/staging/lib/*.sh scripts/*.sh
./scripts/staging/run-verification-pipeline.sh
```

Evidence output: `build/operational-evidence/<run-id>/`

## Full stack + journeys

Requires application services (see `runtime-validation.yml`):

```bash
export PARKIO_STAGING_RUN_JOURNEYS=yes
export PARKIO_GATEWAY_URL=http://127.0.0.1:8080
```

## CI

- PR: `.github/workflows/staging-verification.yml` (structural)
- Weekly restore evidence: same workflow `restore-evidence` job

## Safety

Never set `PARKIO_ENVIRONMENT_TYPE=PRODUCTION`. Never restore without drill suffix on
target database names.
