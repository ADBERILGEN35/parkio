# Flyway migration failure

| Field | Detail |
|-------|--------|
| Severity | SEV-1 |
| Owner | Platform |
| Alert | `CoreServiceDown`, `ServiceDown` |

## Symptom

Service fails startup

The gateway is the exception. Only the waiting list uses its database, so it starts, is healthy and serves every
route; `/api/v1/waitlist/**` answers 503, `parkio_waitlist_available` is 0 and the log says
`The waitlist is not available` with the cause. It tries the migration again every 30 seconds. None of the alerts
above fires for it; the smoke test below does fail.

## Impact

Deploy blocked

## Immediate safety action

Stop rollout; do not edit applied migration

## Diagnostics

- Grafana, if it runs ([first steps](../alert-response-runbook.md#first-steps-any-alert)): parkio-operational-readiness, parkio-api-health
- Prometheus: http://localhost:9090 (SSH tunnel)
- Logs: `docker logs parkio-<service>-1 --since 1h` (Loki is off in production)
- Containers: `docker ps -a --filter name=parkio`

## Containment

Forward fix. A restore from backup is BLOCKED in production (see the [DR runbook](../disaster-recovery-runbook.md)).

## Rollback

See ../rollback-runbook.md and ../kill-switch-catalogue.md.

## Recovery verification

- /actuator/health/readiness green for affected services; for the gateway `parkio_waitlist_available` is 1 (its
  readiness says nothing about the waiting list)
- Error rate normalized 15m
- From outside: `PARKIO_DEPLOYMENT_PROFILE=azure-hosted-beta ./scripts/smoke-hosted-beta.sh --no-account` in `/opt/parkio`, then sign in once in the app

## Escalation

SEV-1: incident commander within 15m per ../incident-management.md

## Data reconciliation

Document any backlog replay (outbox, Kafka DLT) per ../dlq-redrive-runbook.md.

## Follow-up

Post-incident review if SEV-2+.