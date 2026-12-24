# Auth outage

| Field | Detail |
|-------|--------|
| Severity | SEV-1 |
| Owner | Platform |
| Alert | `CoreServiceDown`, `GatewayAvailabilityBaselining` |

## Symptom

Auth/login/refresh failures

## Impact

Users cannot authenticate

## Immediate safety action

Disable destructive admin actions; preserve logs

## Diagnostics

- Grafana, if it runs ([first steps](../alert-response-runbook.md#first-steps-any-alert)): parkio-operational-readiness, parkio-api-health
- Prometheus: http://localhost:9090 (SSH tunnel)
- Logs: `docker logs parkio-<service>-1 --since 1h` (Loki is off in production)
- Containers: `docker ps -a --filter name=parkio`

## Containment

Restart auth after DB/Redis recovery

## Rollback

See ../rollback-runbook.md and ../kill-switch-catalogue.md.

## Recovery verification

- /actuator/health/readiness green for affected services
- Error rate normalized 15m
- From outside: `PARKIO_DEPLOYMENT_PROFILE=azure-hosted-beta ./scripts/smoke-hosted-beta.sh --no-account` in `/opt/parkio`, then sign in once in the app

## Escalation

SEV-1: incident commander within 15m per ../incident-management.md

## Data reconciliation

Document any backlog replay (outbox, Kafka DLT) per ../dlq-redrive-runbook.md.

## Follow-up

Post-incident review if SEV-2+.