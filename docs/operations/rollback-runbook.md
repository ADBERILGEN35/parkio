# Rollback Runbook

Application rollback is not equivalent to database rollback. See kill-switch-catalogue.md for immediate authority disable.

## Application rollback
Since U13 the production list (`docker/compose.production.files`) pins every app service, and committed migrations are forward-fix only. Recover from a bad release with a forward fix, a deploy of corrected pins: [Rollback Checklist](../../HOSTED-BETA-RUNBOOK.md#rollback-checklist). Then `PARKIO_DEPLOYMENT_PROFILE=azure-hosted-beta ./scripts/smoke-hosted-beta.sh --no-account`, and sign in once in the app. A deploy of a previous image is not an accepted rollback unless schema compatibility with the live databases is proven first, and `scripts/rollback-hosted-beta.sh` refuses while every app service is pinned (see docs/beta/rollback-runbook.md). The invite-production profile builds its app services; its gated rollback is separate (docs/operations/invite-production-rollback-runbook.md).

## Config rollback
Restore the env file, then recreate the containers that read it with `scripts/parkio-prod-compose.sh up -d --no-build --no-deps <service>` in the shell of [Commands on the production host](../../HOSTED-BETA-RUNBOOK.md#commands-on-the-production-host); a restart keeps the old environment.

## Kill switches
Set `PARKIO_PARKING_DECISION_AUTHORITY_ENABLED=false` and `PARKIO_PARKING_DECISION_AUTHORITY_CANARY_PERCENTAGE=0`, then recreate parking-service in the same way. Every other switch: [kill-switch-catalogue.md](kill-switch-catalogue.md).

## Migration incident
Do not edit applied Flyway files. Forward-fix. A restore from backup is BLOCKED in production (see [disaster-recovery-runbook.md](disaster-recovery-runbook.md)). See [runbooks/flyway-migration-failure.md](runbooks/flyway-migration-failure.md).