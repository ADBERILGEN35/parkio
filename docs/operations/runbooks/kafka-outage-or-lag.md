# Kafka outage or lag

| Field | Detail |
|-------|--------|
| Severity | SEV-2 |
| Owner | Platform |
| Alert | `KafkaBrokerUnavailable`, `KafkaConsumerLagHigh`, `KafkaConsumerLagSustained`, `OutboxOldestUnpublishedTooOld` |

## Symptom

Outbox age high; consumer lag

## Impact

Async processing delayed

## Immediate safety action

Do not acknowledge poison messages manually

## Diagnostics

- Grafana, if it runs ([first steps](../alert-response-runbook.md#first-steps-any-alert)): parkio-operational-readiness, parkio-api-health
- Prometheus: http://localhost:9090 (SSH tunnel)
- Logs: `docker logs parkio-<service>-1 --since 1h` (Loki is off in production)
- Compose: docker compose ps (from docker/)

## Containment

Restart kafka; drain outbox

## Rollback

See ../rollback-runbook.md and ../kill-switch-catalogue.md.

## Recovery verification

- /actuator/health/readiness green for affected services
- Error rate normalized 15m
- Run smoke: scripts/smoke-hosted-beta.sh (hosted-beta; export PARKIO_REAL_USER_PASSWORD from the secret store first)

## Escalation

SEV-1: incident commander within 15m per ../incident-management.md

## Data reconciliation

Document any backlog replay (outbox, Kafka DLT) per ../dlq-redrive-runbook.md.

## Follow-up

Post-incident review if SEV-2+.