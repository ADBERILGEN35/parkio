# Storage exhaustion

| Field | Detail |
|-------|--------|
| Severity | SEV-1 |
| Owner | Platform |
| Alert | `HostDiskSpaceCritical`, `HostDiskSpaceLow`, `HostDiskWillFillSoon` |

## Symptom

Disk full alerts

## Impact

Write failures

## Immediate safety action

Follow [hosted-beta-disk-cleanup.md](../hosted-beta-disk-cleanup.md): it keeps the images of the previous release and every volume. Then enlarge the disk. Never remove a volume and never restart Docker: live-restore is off, so that stops every container.

## Diagnostics

- Grafana, if it runs ([first steps](../alert-response-runbook.md#first-steps-any-alert)): parkio-operational-readiness, parkio-api-health
- Prometheus: http://localhost:9090 (SSH tunnel)
- Logs: `docker logs parkio-<service>-1 --since 1h` (Loki is off in production)
- Containers: `docker ps -a --filter name=parkio`

## Containment

Verify backup still runs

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