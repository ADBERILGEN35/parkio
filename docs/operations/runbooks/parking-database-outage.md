# Parking database outage

| Field | Detail |
|-------|--------|
| Severity | SEV-1 |
| Owner | Platform |
| Alert | `PostgresDown` |

## Symptom

Parking readiness down

## Impact

Search and mutations unavailable

## Immediate safety action

Stop deploys; fail closed at gateway

## Diagnostics

- Grafana, if it runs ([first steps](../alert-response-runbook.md#first-steps-any-alert)): parkio-operational-readiness, parkio-api-health
- Prometheus: http://localhost:9090 (SSH tunnel)
- Logs: `docker logs parkio-<service>-1 --since 1h` (Loki is off in production)
- Containers: `docker ps -a --filter name=parkio`

## Containment

Corruption: a restore from backup is BLOCKED in production (see the [DR runbook](../disaster-recovery-runbook.md)). Keep parking-service stopped or in maintenance, preserve the evidence, and escalate to the incident commander and the data/privacy owner ([DR runbook, "Incident response while data recovery is BLOCKED"](../disaster-recovery-runbook.md#incident-response-while-data-recovery-is-blocked)).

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