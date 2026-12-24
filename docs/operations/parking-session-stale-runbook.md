# Parking Session stale lifecycle — production runbook

Operator guide for ACTIVE parking-session confirm / remind / auto-complete /
optional retention on hosted-beta and production-like Compose stacks.

**An alert led you here?** `ParkingSessionSchedulerFailures`, `ParkingSessionSchedulerFailuresSustained`:
[Scheduler stuck](#1-scheduler-stuck). `ParkingSessionAutoCompleteSpike`: [how to stop the job](#9-feature-flag-rollback).

Companion docs:

- Architecture: [`docs/architecture/PARKING-SESSION-LIFECYCLE.md`](../architecture/PARKING-SESSION-LIFECYCLE.md)
- Events: [`docs/architecture/PARKING-SESSION-LIFECYCLE-EVENTS.md`](../architecture/PARKING-SESSION-LIFECYCLE-EVENTS.md)
- Security: [`docs/architecture/PARKING-SESSION-SECURITY-AUDIT.md`](../architecture/PARKING-SESSION-SECURITY-AUDIT.md)
- Indexes: [`docs/operations/sql/parking-session-indexes-concurrent.md`](./sql/parking-session-indexes-concurrent.md)
- Performance: [`docs/operations/parking-session-performance.md`](./parking-session-performance.md)
- Alerts: [`docs/operations/alert-response-runbook.md`](./alert-response-runbook.md)

## Containers and commands (production host)

A changed value needs a recreated container; a restart keeps the old environment. The second line is refused without the registry
sign-in of [Commands on the production host](../../HOSTED-BETA-RUNBOOK.md#commands-on-the-production-host):

```bash
docker ps -a --filter name=parkio
scripts/parkio-prod-compose.sh up -d --no-build --no-deps --force-recreate parking-service
```

| Role | Compose service | Typical container |
|---|---|---|
| API + scheduler | `parking-service` | `parkio-parking-service-1` |
| Reminders / push | `notification-service` | `parkio-notification-service-1` |
| Session analytics | `analytics-service` | `parkio-analytics-service-1` |
| Parking DB | `postgres-parking` | `parkio-postgres-parking` |
| Broker | `kafka` | `parkio-kafka` |
| Metrics | `prometheus` / `grafana` | `parkio-prometheus` / `parkio-grafana` |

Parking actuator (in-network): `http://parking-service:8083`.  
Local stack only: `http://127.0.0.1:8083`. Production publishes no port of a service; the commands below ask from inside the container.

## Lifecycle

```
ACTIVE
  → (confirm-after, default 24h) FIRST reminder + in-app/push
  → (reminder-2-after, default 48h) SECOND reminder + in-app/push
  → user confirms (confirm-active) → reminder stage resets; windows restart
  → user leaves / completes → COMPLETED (completionType=MANUAL, completionReason=MANUAL)
  → (auto-complete-after, default 72h, and the SECOND reminder at least 24h old) scheduler → COMPLETED (AUTO / AUTO_TIMEOUT)
  → optional retention (disabled by default) hard-deletes old COMPLETED/CANCELLED rows
```

Never introduces `EXPIRED`. Forgotten ACTIVE sessions become COMPLETED.

After an outage of the scheduler a session can be past every window at once. The first run then sends only the
SECOND reminder, and the session ends in the first run at least 24h later (`auto-complete-after - reminder-2-after`).
An ACTIVE session older than 72h is therefore normal for a day after such an outage. With reminders off
(`reminders-enabled` or `notification-enabled` is `false`) there is nothing to wait for: the first run ends it.

## Configuration

| Property | Env | Default |
|---|---|---|
| `parkio.lifecycle.parking-session-stale.enabled` | `PARKIO_PARKING_SESSION_STALE_ENABLED` | `true` |
| `parkio.parking.session.confirm-after` | `PARKIO_PARKING_SESSION_CONFIRM_AFTER` | `PT24H` |
| `parkio.parking.session.reminder-2-after` | `PARKIO_PARKING_SESSION_REMINDER_2_AFTER` | `PT48H` |
| `parkio.parking.session.auto-complete-after` | `PARKIO_PARKING_SESSION_AUTO_COMPLETE_AFTER` | `PT72H` |
| `parkio.lifecycle.parking-session-stale.fixed-delay-ms` | `PARKIO_PARKING_SESSION_STALE_FIXED_DELAY_MS` | `3600000` |
| `parkio.parking.session.scheduler-rate` | `PARKIO_PARKING_SESSION_SCHEDULER_RATE` | `PT1H` |
| `parkio.parking.session.scheduler-batch-size` | `PARKIO_PARKING_SESSION_SCHEDULER_BATCH_SIZE` | `100` |
| `parkio.lifecycle.parking-session-stale.batch-size` | `PARKIO_PARKING_SESSION_STALE_BATCH_SIZE` | `0` (legacy override of `scheduler-batch-size`, which `0` leaves in force; not mapped in Compose) |
| `parkio.parking.session.reminders-enabled` | `PARKIO_PARKING_SESSION_REMINDERS_ENABLED` | `true` |
| `parkio.parking.session.auto-complete-enabled` | `PARKIO_PARKING_SESSION_AUTO_COMPLETE_ENABLED` | `true` |
| `parkio.parking.session.notification-enabled` | `PARKIO_PARKING_SESSION_NOTIFICATION_ENABLED` | `true` |
| `parkio.parking.session.retention-enabled` | `PARKIO_PARKING_SESSION_RETENTION_ENABLED` | `false` |
| `parkio.parking.session.retention-after` | `PARKIO_PARKING_SESSION_RETENTION_AFTER` | `P365D` |

Set a value in the host's env file and recreate parking-service. `docker/docker-compose.apps.yml` passes each
variable on, except the legacy one, with the default above.

Ordering constraint (startup): `confirm-after < reminder-2-after < auto-complete-after` (strict).

Clients should read effective thresholds from
`GET /api/v1/parking/sessions/lifecycle-config` (see architecture doc) instead of
hardcoding 24h / 48h / 72h.

Keep `PARKIO_PARKING_SESSION_STALE_FIXED_DELAY_MS` aligned with
`PARKIO_PARKING_SESSION_SCHEDULER_RATE` (PT1H ⇒ 3600000).

## Metrics

Micrometer names use dots; Prometheus renders underscores + `_total` on counters:

| Micrometer | Prometheus |
|---|---|
| `parking.sessions.active` | `parking_sessions_active` |
| `parking.sessions.auto_completed` | `parking_sessions_auto_completed_total` |
| `parking.sessions.confirmation` | `parking_sessions_confirmation_total` |
| `parking.sessions.reminder_sent` | `parking_sessions_reminder_sent_total{stage=FIRST\|SECOND}` |
| `parking.sessions.scheduler.duration` | `parking_sessions_scheduler_duration_seconds_*` |
| `parking.sessions.scheduler.processed` | `parking_sessions_scheduler_processed_total` |
| `parking.sessions.scheduler.failed` | `parking_sessions_scheduler_failed_total` |
| `parking.sessions.retention.deleted` | `parking_sessions_retention_deleted_total` |

Grafana: **Parkio — Parking Sessions (stale lifecycle)**, if its container runs ([first steps](./alert-response-runbook.md#first-steps-any-alert)).

### Useful PromQL

```promql
parking_sessions_active{service="parking-service"}
increase(parking_sessions_scheduler_failed_total{service="parking-service"}[30m])
increase(parking_sessions_auto_completed_total{service="parking-service"}[1h])
sum by (stage) (increase(parking_sessions_reminder_sent_total{service="parking-service"}[6h]))
rate(parking_sessions_scheduler_duration_seconds_sum{service="parking-service"}[5m])
  / clamp_min(rate(parking_sessions_scheduler_duration_seconds_count{service="parking-service"}[5m]), 1)
parkio_outbox_unpublished_count{service="parking-service"}
parkio_outbox_oldest_unpublished_age_seconds{service="parking-service"}
parkio_notification_delivery_pending_count
max by (consumergroup, topic) (
  kafka_consumergroup_lag{topic="parkio.parking.session"}
)
```

### Prometheus alerts (`docker/prometheus/alerts.yml`)

| Alert | Meaning |
|---|---|
| `ParkingSessionSchedulerFailures` | Any failed scheduler tick in 30m (warning), or one in which a session failed: `Stale parking-session candidate failed` in the log names it, the others went on. A session its owner changed at the same moment is skipped and not counted |
| `ParkingSessionAutoCompleteSpike` | >500 auto-completes in 1h (warning) |
| `ParkingSessionSchedulerFailuresSustained` | >3 such ticks in 6h (critical); one session that fails in every tick is enough. Formerly misnamed `ParkingSessionReminderPublicationIdleWhileActive` — it tracks **repeated scheduler failures**, not idle reminder publication. |

## Quick health checks

```bash
# Parking readiness + metrics
docker exec parkio-parking-service-1 curl -fsS http://127.0.0.1:8083/actuator/health/readiness
docker exec parkio-parking-service-1 curl -fsS http://127.0.0.1:8083/actuator/prometheus | grep -E 'parking_sessions_'

# Effective lifecycle config (via gateway; requires bearer)
curl -fsS -H "Authorization: Bearer $TOKEN" \
  https://<API host>/api/v1/parking/sessions/lifecycle-config

# Logs
docker logs parkio-parking-service-1 --tail 200
docker logs parkio-notification-service-1 --tail 200
docker logs parkio-analytics-service-1 --tail 200

# Flyway history on parking DB
docker exec -i parkio-postgres-parking \
  psql -U parkio_parking -d parkio_parking -c \
  "SELECT version, description, success, installed_on FROM flyway_schema_history ORDER BY installed_rank DESC LIMIT 10;"
```

---

## Incident playbooks

### 1. Scheduler stuck

**Symptoms:** `parking_sessions_active` flat/high; no growth in
`parking_sessions_reminder_sent_total` / `parking_sessions_auto_completed_total`;
`ParkingSessionSchedulerFailures*` firing; logs lack `REMINDER_SENT` /
`AUTO_COMPLETED`.

**Checks:**

```bash
docker exec parkio-parking-service-1 curl -fsS http://127.0.0.1:8083/actuator/prometheus | grep -E 'parking_sessions_scheduler_'
docker logs parkio-parking-service-1 --tail 300 | grep -iE 'Stale parking-session|scheduler|AUTO_COMPLETED|REMINDER_SENT'
docker exec parkio-parking-service-1 printenv | grep -E 'PARKIO_PARKING_SESSION_'
```

**Actions:**

1. Confirm `PARKIO_PARKING_SESSION_STALE_ENABLED=true` and
   `reminders-enabled` / `auto-complete-enabled` as intended.
2. Confirm duration ordering still valid (bad env ⇒ startup failure; if service
   is up, ordering passed).
3. Validate indexes (see SQL docs). Bad/missing indexes make ticks slow, not
   usually silent.
4. If tick exceptions: fix root cause (DB, OOM), then
   restart `parking-service` once.
5. Feature-flag rollback: set `PARKIO_PARKING_SESSION_STALE_ENABLED=false` and
   recreate parking-service to stop the job while investigating.

### 2. Outbox backlog

**Symptoms:** `parkio_outbox_unpublished_count{service="parking-service"}` rising;
`parkio_outbox_oldest_unpublished_age_seconds` high; reminders/completions
persisted but Kafka quiet.

**Checks:**

```promql
parkio_outbox_unpublished_count{service="parking-service"}
parkio_outbox_oldest_unpublished_age_seconds{service="parking-service"}
parkio_outbox_deadlettered_count{service="parking-service"}
rate(parkio_outbox_publish_failed_total{service="parking-service"}[15m])
```

```bash
docker logs parkio-parking-service-1 --tail 200 | grep -iE 'outbox|relay|kafka'
docker ps -a --filter name=parkio-kafka --filter name=parkio-parking-service
```

**Actions:**

1. Confirm Kafka healthy (`parkio-kafka`, exporter lag panels).
2. Use **Parkio - Outbox and DLQ** dashboard; for poison rows
   `scripts/outbox-deadletter-recovery.sh`.
3. Do not truncate outbox. Relays are at-least-once; consumers must be idempotent.

### 3. Notification backlog

**Symptoms:** Users report no reminder push/in-app; parking outbox drains;
`parkio_notification_delivery_pending_count` rising.

**Checks:**

```bash
docker exec parkio-notification-service-1 curl -fsS http://127.0.0.1:8086/actuator/prometheus | grep -E 'parkio_notification_delivery_'
docker logs parkio-notification-service-1 --tail 200 | grep -iE 'Reminder|ParkingSession|delivery'
```

```promql
parkio_notification_delivery_pending_count
rate(parkio_notification_delivery_worker_failure_count_total[15m])
kafka_consumergroup_lag{topic="parkio.parking.session", consumergroup=~".*notification.*"}
```

**Actions:**

1. Confirm `PARKIO_PARKING_SESSION_NOTIFICATION_ENABLED=true` on parking-service
   (controls whether reminder events are published for notification).
2. Confirm notification-service consumes `parkio.parking.session` and handles
   `ParkingSessionReminderRequested`.
3. Check device-token / provider skips (`delivery.skipped`) vs terminal failures.
4. Restart `notification-service` after Kafka is healthy if lag is stuck.

### 4. Kafka lag

**Symptoms:** `KafkaConsumerLagHigh` / `KafkaConsumerLagSustained` on
`parkio.parking.session`; delayed analytics or notifications.

**Checks:**

```promql
max by (consumergroup, topic) (
  kafka_consumergroup_lag{topic="parkio.parking.session"}
)
```

```bash
# Placeholder broker lag inspection (adjust group ids to match deploy)
docker exec parkio-kafka kafka-consumer-groups \
  --bootstrap-server kafka:9092 --describe --all-groups \
  | grep -E 'parkio.parking.session|GROUP|TOPIC|LAG'
```

**Actions:**

1. Identify lagging group (notification vs analytics).
2. Restart that consumer service after broker health is OK.
3. Inspect DLT depth:
   `sum by (topic) (kafka_topic_partition_current_offset{topic=~"parkio\\.dlt\\..+"} - kafka_topic_partition_oldest_offset{topic=~"parkio\\.dlt\\..+"})`
4. Redrive with `scripts/kafka-dlt-redrive.sh` (dry-run first; on the host with `--in-docker`, see `dlq-redrive-runbook.md`).

### 5. Analytics failures

**Symptoms:** Analytics DLT growth; missing session KPIs; consumer errors on
reminder deploy.

**Facts:** Analytics must **ignore + ack** `ParkingSessionReminderRequested`
(forward-compatible). Started/Completed/Cancelled are projected. See
[`PARKING-SESSION-ANALYTICS-INGESTION.md`](../architecture/PARKING-SESSION-ANALYTICS-INGESTION.md).

**Checks:**

```bash
docker logs parkio-analytics-service-1 --tail 200 | grep -iE 'ParkingSession|contract|DLT|Reminder'
docker exec parkio-analytics-service-1 curl -fsS http://127.0.0.1:8089/actuator/health/readiness
```

**Actions:**

1. If DLT after reminder rollout: confirm analytics build includes ignore path
   for `ParkingSessionReminderRequested`.
2. Contract exceptions (negative duration, etc.) → inspect payload; do not
   redrive poison without a fix.
3. Partial deploy: park analytics behind until parking-service + analytics are
   on compatible versions (additive fields are OK; unknown event types must not
   crash).

### 6. Flyway failure

**Symptoms:** `parking-service` crash-loops; logs show Flyway checksum/SQL
errors on V17/V18; CoreServiceDown.

**Checks:**

```bash
docker logs parkio-parking-service-1 --tail 400 | grep -iE 'Flyway|Migration|V17|V18'
docker exec -i parkio-postgres-parking \
  psql -U parkio_parking -d parkio_parking -c \
  "SELECT * FROM flyway_schema_history WHERE version IN ('17','18') OR success = false ORDER BY installed_rank;"
```

**Actions:**

1. Do **not** hand-edit `flyway_schema_history` without a planned repair.
2. If migration partially applied outside Flyway: stop parking-service, finish
   the DDL to match V17/V18, then `flyway repair` only with senior approval.
   A restore from backup is not a remedy here: production restore is BLOCKED, and the
   scripts allow only isolated fixture or drill restores, which start no application
   (see the [DR runbook](disaster-recovery-runbook.md)).
3. Recovery path: a [forward fix](../../HOSTED-BETA-RUNBOOK.md#rollback-checklist) (a deploy of corrected pins). A production database
   restore is BLOCKED (`restore-database.sh` refuses production apply; see the
   [DR runbook](disaster-recovery-runbook.md), "Data corruption (one DB)"), and a deploy of an earlier image is not an accepted rollback
   unless schema compatibility with the live databases is proven first.
4. Index-only issues: use CONCURRENTLY rebuild docs — do not re-run Flyway
   create statements that already succeeded.

### 7. Partial deployment

**Safe order:**

1. Migrate parking DB (V17+V18) with parking-service deploy.
2. Restart/redeploy `parking-service`.
3. Redeploy `notification-service` (reminder consumer).
4. Redeploy `analytics-service` (ignore reminder + additive completed fields).

Any order after migration is usually OK for additive contracts, but avoid
running an old analytics that hard-fails on unknown `eventType`.

**Verify:**

```bash
docker exec parkio-parking-service-1 curl -fsS http://127.0.0.1:8083/actuator/prometheus | grep parking_sessions
docker exec parkio-notification-service-1 curl -fsS http://127.0.0.1:8086/actuator/health/readiness
docker exec parkio-analytics-service-1 curl -fsS http://127.0.0.1:8089/actuator/health/readiness
```

### 8. Rollback (deploy)

Since U13 every app service is digest-pinned: `scripts/rollback-hosted-beta.sh` refuses (exit 3,
nothing to re-point), and a bad deploy is recovered with a forward fix, a deploy of corrected pins.
Committed migrations are forward-fix only, so a deploy of earlier pins or image tags is not an accepted
rollback unless schema compatibility with the live databases is proven first (see
`docs/beta/rollback-runbook.md`).

Notes:

- Rolling back application code does **not** automatically undo Flyway V17/V18.
  Forward-fix the DB if old code cannot read new columns.
  A restore from backup is BLOCKED in production (see the [DR runbook](disaster-recovery-runbook.md)).
- Prefer feature-flag rollback (below) when the schema is compatible.

### 9. Feature flag rollback

Disable work without schema revert:

| Goal | Env |
|---|---|
| Stop entire job | `PARKIO_PARKING_SESSION_STALE_ENABLED=false` |
| Stop reminders only (sessions then end after 72h without notice; stop auto-complete too to avoid that) | `PARKIO_PARKING_SESSION_REMINDERS_ENABLED=false` |
| Stop auto-complete only | `PARKIO_PARKING_SESSION_AUTO_COMPLETE_ENABLED=false` |
| Stop reminder publish for notifications | `PARKIO_PARKING_SESSION_NOTIFICATION_ENABLED=false` |
| Keep retention off (default) | `PARKIO_PARKING_SESSION_RETENTION_ENABLED=false` |

Then recreate parking-service ([command](#containers-and-commands-production-host)).

### 10. Manual recovery

**Confirm for a user (preferred):** user taps confirm-active in app, or:

```bash
curl -fsS -X POST -H "Authorization: Bearer $TOKEN" -H "Idempotency-Key: $KEY" \
  https://<API host>/api/v1/parking/sessions/$SESSION_ID/confirm-active
```

**Complete manually:** user leave/complete flow (MANUAL), not SQL updates.

**SQL inspection only (no mutations without approval):**

```sql
-- updated_at is the time of the last reminder while reminder_stage is 1 or 2
SELECT id, user_id, status, reminder_stage, updated_at, last_confirmed_at, started_at,
       completion_type, completion_reason, ended_at
FROM parking_sessions
WHERE status = 'ACTIVE'
ORDER BY last_confirmed_at ASC
LIMIT 50;
```

Do **not** hand-set `status` / `completion_*` in production without an
engineering-approved script — domain invariants and outbox events will diverge.

**Stuck invalid index after ops rebuild:** see
[`sql/parking-session-indexes-concurrent.md`](./sql/parking-session-indexes-concurrent.md).

## Hosted-beta smoke (manual)

1. Deploy Flyway V17+V18 with parking-service.
2. Restart parking-service → notification-service → analytics-service.
3. Confirm metrics scrape: `docker exec parkio-parking-service-1 curl -fsS http://127.0.0.1:8083/actuator/prometheus | grep parking_sessions`
4. Create ACTIVE session; advance clock in staging or wait; verify reminder
   outbox + inbox notification.
5. Confirm-active clears stale UI; leave dialog requires second confirm.

## Escalation

Capture: alert name/labels, Grafana **Parking Sessions** + Outbox panels,
`docker ps -a --filter name=parkio`, the image of the service (`docker inspect --format '{{.Config.Image}}' <container>`), and
whether feature flags were changed. If data loss suspected, stop writes and follow
the [DR runbook's incident response](./disaster-recovery-runbook.md#incident-response-while-data-recovery-is-blocked) (production restore is BLOCKED).