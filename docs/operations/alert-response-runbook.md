# Alert response runbook (R5.2)

Operator guide for Prometheus alerts on hosted-beta. Alerts route through Alertmanager
when `PARKIO_ALERT_SLACK_WEBHOOK_URL` or `PARKIO_ALERT_WEBHOOK_URL` is set in the host's env file
(`docker/.env.azure-hosted-beta`).
Paging architecture, secrets, silences, and the synthetic probe:
[alerting.md](./alerting.md).

## First steps (any alert)

1. `docker ps -a --filter name=parkio` on the host: what is not running or not healthy.
2. The firing alert in Prometheus (`http://127.0.0.1:9090`, **Alerts**) or Alertmanager (`http://127.0.0.1:9093`), both through an SSH tunnel.
3. The query of the alert in Prometheus. **Grafana is off in production** (decided 2026-12-22): where a runbook names a board, take the query of the panel from `docker/grafana/provisioning/dashboards/`. Whoever wants the boards starts it with `scripts/parkio-prod-compose.sh up -d --no-build --no-deps grafana` (224 MB, needs `GRAFANA_ADMIN_PASSWORD` in the env file) and opens `http://127.0.0.1:3000` through an SSH tunnel.
4. A runbook tells you to recreate a container or to use `scripts/parkio-prod-compose.sh up`: first the registry sign-in and the rehearsal of [Commands on the production host](../../HOSTED-BETA-RUNBOOK.md#commands-on-the-production-host). Without them the command is refused.

On the production host no service, database, Redis or MinIO publishes a port, and Loki, Promtail and Tempo are off. Ask a service from inside its container (`docker exec parkio-parking-service-1 curl -fsS http://127.0.0.1:8083/...`) and read logs with `docker logs`.

<a id="gatewaydown"></a>

## GatewayDown

- Confirm `gateway-service` container is up and healthy.
- The whole machine was restarted: [host-restart-runbook.md](host-restart-runbook.md#after).
- Check recent deploy (`deploy-artifacts/current.json` git SHA vs `git rev-parse HEAD`).
- `docker logs parkio-gateway-service-1 --since 30m`.
- If OOM: check **Parkio - JVM** and host memory alerts.
- The waiting list's database is not a reason for this alert, only for [PublicAddressDown](#publicaddressdown). When `postgres-gateway` is away, stays silent, refuses the password or cannot be migrated, the gateway starts all the same: `/api/v1/waitlist/**` answers 503, the log says `The waitlist is not available` with the cause, and `parkio_waitlist_available` is 0. The gateway tries again every 30 seconds and logs `The waitlist is available now`. Its readiness says nothing about it, so look at one of the three after a release that migrates this database.
- Compose waits for a healthy `postgres-gateway` before it starts the gateway. To start the gateway without that database, recreate only `gateway-service`, with `--no-deps`, as in
  [Commands on the production host](../../HOSTED-BETA-RUNBOOK.md#commands-on-the-production-host).
- Wrong keys of the waiting list do refuse the start: `parkio.waitlist.hash-secret-previous is required` or `parkio.waitlist.hash-token-secret is required`. Put the former key back; the order of a rotation is in [HOSTED-BETA-RUNBOOK.md](../../HOSTED-BETA-RUNBOOK.md).

<a id="coreservicedown"></a>

## CoreServiceDown

- Identify which core service is down from the alert label. All of them at once: the machine was restarted
  ([host-restart-runbook.md](host-restart-runbook.md#after)), or a database, Kafka or Docker itself is down.
- `docker logs parkio-<service>-1 --tail 200`
- Common causes: Flyway migration failure, DB unreachable, Kafka down, bad env secret.
- If a bad deploy caused it, recover with a forward fix, a deploy of corrected pins: [Rollback Checklist](../../HOSTED-BETA-RUNBOOK.md#rollback-checklist). Since U13 every app service is digest-pinned, so `scripts/rollback-hosted-beta.sh` refuses (exit 3: nothing to re-point). Committed migrations are forward-fix only: a deploy of earlier pins is not an accepted rollback unless schema compatibility with the live databases is proven first ([rollback runbook](../beta/rollback-runbook.md)).

<a id="gateway5xx"></a>

## Gateway5xx / GatewayHigh5xxRate

- Look at `increase(parkio_media_limited_count_total{limit="parallel"}[15m])` first: a photo that an account sends
  while another upload of its own is in progress is answered `503` at once, so one account that keeps doing that can
  raise the rate alone, and then nothing is down.
- Correlate with **CoreServiceDown** or **PostgresDown**.
- Check downstream service logs for stack traces.
- Verify Kafka and outbox dashboards if errors mention messaging.
- `Gateway error 503 for <method> <path>` at WARN in the gateway log: the gateway could not reach the service
  (connection refused, not opened in time or ended without an answer, or an unknown name), or an app dropped
  its connection during an upload. The line names the cause. A few while a service restarts are normal. `500`
  at ERROR with a stack trace is an unexpected failure, or an upload that the app broke off.
- The rate also counts the gateway's own `503 ACCOUNT_SETUP_PENDING` (with `Retry-After: 2`): a signed-in
  account whose user-service profile does not exist yet (or no longer exists, after an erasure). The
  metric carries no error code, so these cannot be left out of the rule; a share of them that keeps
  the alert up means profiles are not being created: check user-service's consumption of the
  registration events (lag of `parkio.user`, auth-service's outbox, the DLT).

<a id="gatewayhighlatencyp95"></a>

## GatewayHighLatencyP95 / GatewayLatencyP95High

- Check host CPU/memory (**Parkio - Hosted Beta Overview** host row).
- Check DB pool pending connections (**Parkio - PostgreSQL**).
- Check Kafka consumer lag (**Parkio - Kafka**).

<a id="kafkaconsumerlagsustained"></a><a id="kafkaconsumerlaghigh"></a>

## KafkaConsumerLagHigh / KafkaConsumerLagSustained

- Identify `consumergroup` and `topic` from the alert.
- Restart the affected service after confirming Kafka is healthy.
- If lag persists, inspect poison messages / DLT topics.

<a id="outboxbacklog"></a>

## Outbox backlog / dead-letter

- **Parkio - Outbox and DLQ** dashboard.
- For dead-letters: `scripts/outbox-deadletter-recovery.sh`
- Erasure messages (event types `UserErasure*`, or `AccountErasureStuck`): see
  [Erasure messages](dlq-redrive-runbook.md#erasure-messages). Retry them; never acknowledge them.
- For Kafka DLT: `scripts/kafka-dlt-redrive.sh` (dry-run first; on the host with `--in-docker`, see the runbook).

## ErasureEvidenceBucketCheckFailing

auth-service has not confirmed the erasure evidence bucket's settings (Object Retention Lock and Object Versioning) for 15 minutes or more. It checks every 5 minutes (#365 finding 7). The metric exists only while the GCS evidence store is enabled, and it is off by default.

- **Do not restart or redeploy auth-service before the cause is fixed.** Startup makes the same check and stops the service when it fails, so logins would stop too.
- Read the cause in the log:

  ```bash
  docker logs parkio-auth-service-1 --since 1h 2>&1 | grep 'erasure evidence bucket check failed'
  ```

  - `does not have Object Versioning enabled`: someone suspended versioning. Find out who and why, then have the bucket's owner turn it back on.
  - `does not have Object Retention Lock enabled`: it cannot be turned off on a bucket that has it, so the service points at another bucket. Check the configured project and bucket.
  - `StorageException`: the provider did not answer, or the service account may no longer read the bucket's settings.
  - No such line: no check is running. Check auth-service's scheduled jobs.
- Never delete or rewrite evidence objects to clear the alert.
- Meanwhile new erasures can wait in `PENDING_DURABLE`. The retry worker keeps trying, at most about 15 minutes apart, and records them once the bucket is back. `AccountErasureStuck` fires for a request still open after about 1 h 15 min.

```promql
parkio_erasure_store_bucket_check_age_seconds{service="auth-service"}
```

## RedisMemoryHigh

Used memory above 80% of the Redis limit for 10 minutes (warning).

Redis runs with `--maxmemory ${PARKIO_REDIS_MAXMEMORY:-256mb} --maxmemory-policy noeviction`
(`docker/docker-compose.yml`), below the container's `mem_limit: 384m`. At the limit Redis keeps
every key and refuses writes with `OOM command not allowed`; reads, `DEL`, `EXPIRE` and `PING`
keep working. Before this limit, a full Redis was killed by the container limit and replayed the
same keys from its append-only file.

What a refused write means (checked against the services at e4bfef6a):

- gateway request rate limits fail **open** (the limiter's script errors; Spring Cloud Gateway
  lets the request through), as with Redis down;
- waitlist sign-ups fail **closed**, as with Redis down;
- password logins fail with 500 (the login-throttle counters cannot be written), as with Redis
  down; refresh-token rotation keeps working;
- a request for a password-reset link or for a new verification link answers 503
  (`EMAIL_DELIVERY_UNAVAILABLE`) for every address and sends nothing; a registration's own mail
  still goes out, without its waiting time and without the limits of mails, and registrations are
  not limited per client;
- the geocoding cache degrades to misses.

Both Redis memory alerts read the `parkio_redis_*` gauges that auth-service reports; both
stay silent while no running image reports them, while Redis is unreachable (NaN) and when the
limit is 0.

1. Read the state (the password stays in the container's environment):

   ```bash
   docker exec parkio-redis sh -c 'REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli INFO memory' \
     | grep -E '^(used_memory|used_memory_human|maxmemory|maxmemory_human|maxmemory_policy):'
   docker exec parkio-redis sh -c 'REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli INFO errorstats'
   ```

2. Find the growing key family before raising anything:

   ```bash
   docker exec parkio-redis sh -c 'REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli --bigkeys'
   ```

   Rate-limit and throttle keys expire on their own; a family without a TTL is a bug to report.
3. Raise the limit when the growth is real load: set `PARKIO_REDIS_MAXMEMORY` (for example
   `300mb`) in the host env file, run the preflight and the Compose validator (both refuse a value
   at or above the container limit), then recreate only redis, in the shell of
   [Commands on the production host](../../HOSTED-BETA-RUNBOOK.md#commands-on-the-production-host):
   `scripts/parkio-prod-compose.sh up -d --no-build --no-deps redis`.
   A larger value than the container allows needs the
   `mem_limit` in `docker/docker-compose.hosted-beta.yml` raised first (`runtime-sizing.md`).
4. To switch the limit off in an emergency, set `PARKIO_REDIS_MAXMEMORY=0` and recreate redis; the
   preflight warns. The container limit then applies again, as before this change.

**Before the first deploy with the limit**, read `used_memory` (step 1) on the running host. If it
is above 256 MB, set `PARKIO_REDIS_MAXMEMORY` above it (and below 384mb) first: Redis loads an
append-only file larger than the limit, then refuses every write.

## RedisWritesRefused

Redis refused at least one command with OOM in the last 5 minutes (critical): the effects listed
under [RedisMemoryHigh](#redismemoryhigh) are happening now. Follow its steps; when step 2 shows
real load, raise the limit (step 3) before looking further.

<a id="postgresdown"></a><a id="redisdown"></a><a id="miniodown"></a><a id="clamavdown"></a>

## Infra: Postgres / Redis / MinIO / ClamAV

| Alert | Check |
|-------|--------|
| PostgresDown | `docker ps -a --filter name=parkio-postgres`; disk space; volume mounts |
| RedisDown | `docker exec parkio-redis sh -c 'REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli ping'` |
| RedisMemoryHigh, RedisWritesRefused | See [RedisMemoryHigh](#redismemoryhigh) below |
| MinIODown | `docker inspect --format '{{.State.Health.Status}}' parkio-minio` |
| ClamAVDown | First boot can take minutes for virus DB; check `docker logs parkio-clamav` |

## BlackboxExporterDown

Means: for 2 minutes Prometheus has not reached `parkio-blackbox-exporter`, which asks the databases, Redis, MinIO, ClamAV and the public addresses whether they answer. They may be well, but until it is back none of [their alerts](#infra-postgres--redis--minio--clamav), [PublicAddressDown](#publicaddressdown) and [PublicCertificateExpiresSoon](#publiccertificateexpiressoon) can fire.

1. Look for yourself at what it watched: `docker ps -a --filter name=parkio` (what is not healthy), and open the app from outside.
2. `docker logs parkio-blackbox-exporter --tail 100`. Right after a release: a mistake in `docker/blackbox/blackbox.yml`.
3. `docker restart parkio-blackbox-exporter`. It also starts one that was stopped by hand, and reads the file again.
4. Only when there is no such container any more, in the shell of [Commands on the production host](../../HOSTED-BETA-RUNBOOK.md#commands-on-the-production-host): `scripts/parkio-prod-compose.sh up -d --no-build --no-deps blackbox-exporter`. It leaves a running one as it is, also when that does not answer.

## GatewayRateLimitSpike

Means: the gateway answered more than 60 requests a minute with 429 for 10 minutes.

1. How many, and since when: `increase(parkio_gateway_rate_limit_rejected_count_total[15m])`. A 429 that a service answers itself, such as the photo quota of media-service, counts too; `increase(parkio_media_limited_count_total{limit="hourly"}[15m])` shows how many are its limit of upload attempts per account and hour.
2. One client in a loop, or an attack on the sign-in ([AuthLoginFailuresHigh](../architecture/observability-metrics.md#runbook--authloginfailureshigh) fires with it): the limits do their work; block the address at the firewall if it goes on.
3. Many ordinary people (an office, a campus or a mobile carrier shares one address): the limit is too tight. A changed `PARKIO_RL_*` value needs a recreated gateway-service.

## NotificationDeliveryFailuresHigh

Means: more than half of at least 6 delivery attempts of the push worker failed in 15 minutes. The notices stay in the app's list; only the push does not arrive.

1. `docker logs parkio-notification-service-1 --since 30m 2>&1 | grep -i 'deliver\|expo\|push'`: a refused key or project concerns every phone, `DeviceNotRegistered` only old installations.
2. The worker tries again by itself (`parkio_notification_delivery_retry_count_total`) and gives up on a message after its last attempt.

## PublicAddressDown

Means: this host has asked a public address every minute through DNS, TLS and Caddy, and for 5 minutes the answer was not the expected one (200 for the web and the API host, 403 for the media host).

1. `curl -sSI https://app.parkio.dev/`, `https://api.parkio.dev/actuator/health` and `https://media.parkio.dev/` from another network. An answer there means that only the way from the host to its own address is broken.
2. All three at once: Caddy, DNS or the firewall. `docker ps --filter name=caddy`, `docker logs parkio-caddy --tail 100`, then the DNS records and the firewall rule for 443.
3. One of them: what is behind it. The web container, gateway-service ([GatewayDown](#gatewaydown)) or MinIO.
4. Only the API host, while the app works: the waiting list's database. The routes do not use it, but `/actuator/health` asks for it and answers 503 while `postgres-gateway` is away, stays silent or refuses the password. `docker logs parkio-gateway-service-1 --since 5m 2>&1 | grep -E 'health check failed|^Caused by'` names it (`DataSource`) and the cause; then `docker ps --filter name=parkio-postgres-gateway` and `docker logs parkio-postgres-gateway --tail 50`. When it can be used again, the address answers 200 and the waiting list opens by itself, within about a minute.
5. The reason that the probe saw: `curl -s 'http://127.0.0.1:9115/probe?module=http_2xx&debug=true&target=https://app.parkio.dev/'` on the host.

## PublicCertificateExpiresSoon

Means: less than 14 days are left. Caddy renews 30 days before the end and tries again and again, so this has been failing for two weeks.

1. `docker logs parkio-caddy 2>&1 | grep -iE 'acme|certificate|renew' | tail -50`: the reason, usually a closed port 80, a changed DNS record or a limit of the certificate authority.
2. Correct it, then restart Caddy; it tries at once.

## EmailDeliveryFailing

Means: auth-service could not hand at least three letters to the e-mail provider in 30 minutes. People who register or reset a password see the usual answer and wait for a letter that does not come.

1. `docker logs parkio-auth-service-1 --since 1h 2>&1 | grep -i 'resend\|email'`: 401 or 403 means the API key, 422 or "domain is not verified" the sender domain, 429 the limit of the plan, a timeout the network.
2. Correct the key or the domain at the provider. A changed key in the env file needs a recreated container, a restart keeps the old one: `scripts/parkio-prod-compose.sh up -d --no-build --no-deps auth-service` in the shell of [Commands on the production host](../../HOSTED-BETA-RUNBOOK.md#commands-on-the-production-host).
3. Nothing is sent again by itself. People ask for a new letter in the app.

A letter that a limit kept back is not among them: `email_withheld_total` counts it, and the log says `Mail withheld, its limit is reached`. `limit="address"`: one address had 5 letters in 24 hours, or two without a link; it has a link that works until the next letter can go out. The others are about the 60 letters of an hour. `limit="registrations"`: 40 are used up, so sign-ups get none; `limit="unverified"`: 50 are, so nobody gets one whose address is not confirmed; in both cases people with a confirmed address still get their password reset. `limit="all"`: all 60 are, and nobody gets one. On a busy day raise `PARKIO_AUTH_MAIL_HOURLY_LIMIT` as far as the provider's plan allows; with many addresses that nobody has asked for, look at the registrations (`registration_client_limited_total`, `Registration refused, its client sent too many`) first.

The waitlist letters of the gateway have no counter of failures; look for `Waitlist confirmation delivery failed` in the log of gateway-service. Their number a day is limited too (`PARKIO_WAITLIST_MAIL_DAILY_LIMIT`, 40, from 00:00 UTC). `parkio_waitlist_mail_queued` shows the sign-ups that wait for their letter; while admissions are open, the gateway sends these letters every ten minutes, the longest waiting first:

- Without a connection, with 429 or with 503 a run ends and everybody keeps their place. After any other refusal the letter is tried again an hour later, and nobody waits for it.
- `Waitlist confirmation got no clear answer and counts as sent`: the provider answered too late, so the letter may have arrived, and it is not sent again. Who got none signs up again.
- `Waitlist confirmation given up, the provider does not accept the mail` (400 or 422) takes one sign-up out of the queue. If the sender's setting was wrong and not the address, correct it and queue them again:

```sql
UPDATE waitlist_interest SET confirmation_queued_at = created_at
WHERE status = 'PENDING' AND verification_sent_at IS NULL AND confirmation_queued_at IS NULL;
```

This also queues the made-up addresses again that the statement below has taken out: run that one again afterwards.

Made-up addresses in the queue hold up everybody who signs up after them: one client address can add 60 in an hour, more than a day's letters. Look for one that added many, and take its sign-ups out of the queue. A real person among them signs up again and gets the letter then:

```sql
SELECT ip_hash, count(*), min(created_at), max(created_at) FROM waitlist_interest
WHERE status = 'PENDING' AND confirmation_queued_at IS NOT NULL GROUP BY ip_hash ORDER BY count(*) DESC LIMIT 10;
UPDATE waitlist_interest SET confirmation_queued_at = NULL
WHERE status = 'PENDING' AND ip_hash = '<the value from above>';
```

## MediaScanFailing

Means: ClamAV takes connections, so [ClamAVDown](#postgresdown) stays quiet, but at least three scans in 15 minutes did not finish. Each of these uploads was refused with 503.

1. `docker logs parkio-clamav --tail 100` and `docker stats --no-stream parkio-clamav`: a reload of the signatures takes a few minutes and ends by itself; memory at the limit does not.
2. `docker logs parkio-media-service-1 --since 30m 2>&1 | grep -i 'scan\|clam'`.
3. If it lasts longer than a reload, restart ClamAV and wait until it is healthy. Do not switch the scan off.

<a id="host"></a>

## Host disk / memory

- See `docs/architecture/observability-metrics.md` host runbooks.
- Make room in the order of [hosted-beta-disk-cleanup.md](hosted-beta-disk-cleanup.md), which also says what must stay. Look at the growth of the volumes: `docker system df -v`.

<a id="parkingsessionschedulerfailures"></a>

## Parking session stale lifecycle

Alerts: `ParkingSessionSchedulerFailures`, `ParkingSessionAutoCompleteSpike`,
`ParkingSessionSchedulerFailuresSustained` (formerly misnamed
`ParkingSessionReminderPublicationIdleWhileActive` — it tracks **repeated
scheduler failures**, not idle reminder publication).

Full playbooks: [parking-session-stale-runbook.md](./parking-session-stale-runbook.md).

Quick checks:

```bash
docker exec parkio-parking-service-1 curl -fsS http://127.0.0.1:8083/actuator/prometheus | grep parking_sessions_
docker logs parkio-parking-service-1 --tail 200 | grep -iE 'Stale parking-session|AUTO_COMPLETED|REMINDER_SENT'
docker ps -a --filter name=parkio
```

```promql
increase(parking_sessions_scheduler_failed_total{service="parking-service"}[30m])
increase(parking_sessions_auto_completed_total{service="parking-service"}[1h])
parkio_outbox_unpublished_count{service="parking-service"}
max by (consumergroup) (kafka_consumergroup_lag{topic="parkio.parking.session"})
```

Feature-flag rollback (recreate parking-service after env change):
`PARKIO_PARKING_SESSION_STALE_ENABLED=false` or disable reminders /
auto-complete individually (see stale runbook).

<a id="highjvmmemoryusage"></a>

## HighJvmMemoryUsage

- Heap >90% of max for 10m. Inspect Grafana **Parkio - JVM** and `docker stats`.
- Safe first action: confirm no leak (steady climb vs a traffic spike). Restarting a JVM drops the symptom and loses in-memory state — do that only after checking health and current requests.
- Do not raise heap without checking host `HostHighMemoryUsage*` (10 JVMs on one VPS).
- Escalation: if the climb started after a recent deploy, recover with a forward fix (a deploy of corrected pins). A deploy of earlier pins is not an accepted rollback unless schema compatibility with the live databases is proven first (see the bad-deploy note above).

<a id="backupfailed"></a>

## BackupFailed / BackupStale / offsite / encryption

- Meaning: last backup **attempt metrics** say failed, stale, offsite-failed, or encryption off in production mode. File existence is not success.
- Inspect: `parkio_backup_*` in Prometheus, `/var/log/parkio-backup.log`, `backup-artifacts/`.
- Safe first action: run the nightly job again: `sudo flock -n /var/lock/parkio-backup.lock /opt/parkio/scripts/run-production-backup.sh`. After an offsite outage first read [Offsite outage](./backup-runbook.md#offsite-outage).
- Do not: disable encryption, skip offsite, or "fix" the alert by writing a fake `parkio_backup.prom`.
- Escalation: [backup-runbook.md](./backup-runbook.md), [restore-runbook.md](./restore-runbook.md).

<a id="parkioalertingacceptancetest"></a>

## ParkioAlertingAcceptanceTest

- Meaning: synthetic plumbing probe is armed. Not a product outage.
- Inspect: who armed `parkio_alerting_acceptance_test`.
- Safe first action: set the gauge to 0 / remove the textfile.
- Do not leave it firing on hosted-beta.
- Procedure: [alerting.md](./alerting.md#synthetic-acceptance).

<a id="watchdog"></a>

## Watchdog / heartbeat silence

- Meaning: the external dead-man's switch reports that the `Watchdog` heartbeat stopped. The alerting pipeline (host, Prometheus, Alertmanager or egress) is down or misconfigured. The `Watchdog` alert itself is never a page; it is meant to fire forever.
- Inspect, in order: is the host reachable (SSH)? `docker ps -a` for `parkio-prometheus` and `parkio-alertmanager`; Alertmanager `/-/healthy` and `/api/v2/alerts` through the SSH tunnel (the list must contain `Watchdog`); `alertmanager_notifications_failed_total{integration="webhook"}` and the Alertmanager log for the heartbeat receiver error. **That log is not safe to share as is:** on a non-2xx answer (404 deleted check, 401/403 bad token, 429) Alertmanager v0.27.0 logs the full heartbeat URL, which for a ping-style switch is the credential; only transport errors are redacted. Redact before pasting it anywhere, for example `docker logs parkio-alertmanager 2>&1 | sed -E 's#https?://[^[:space:]"]+#<url>#g'`; the Bearer `PARKIO_ALERT_HEARTBEAT_SECRET` never appears in the log. Then check outbound HTTPS from the host to the switch, and whether `PARKIO_ALERT_HEARTBEAT_URL` or the switch's URL changed.
- Safe first action: start the stopped component (`docker start parkio-alertmanager` or `parkio-prometheus`). If the URL or token changed, update the host env and recreate Alertmanager so `render-config.sh` re-runs.
- Do not: silence `Watchdog`, point a drill or test stack at the production switch, or lengthen the switch's grace to make the page stop.
- While the heartbeat is silent, no other alert reaches the operator: check backups, disk and service health by hand until it is back.
- Procedure and contract: [alerting.md#heartbeat](./alerting.md#heartbeat).

## Escalation

- Capture alert labels, the graph of the alert's query in Prometheus, and `docker ps -a --filter name=parkio`.
- If data loss suspected, stop writes and follow the [DR runbook's incident response](./disaster-recovery-runbook.md#incident-response-while-data-recovery-is-blocked) (production restore is BLOCKED).
- Do not paste webhook URLs, tokens, or DB passwords into tickets or chat.


## WaitlistOpsOutboxPending

Waitlist ops outbox pending > 0 for 30m. Check gateway `WaitlistOpsNotificationExporter`, inbox directory free space / backlog, and slack_biz waitlist consumer.

## WaitlistOpsOutboxStale

Oldest PENDING waitlist ops outbox row age > 30m. Same response as WaitlistOpsOutboxPending; confirm the exporter schedule is running.

## WaitlistOpsInboxBacklog

slack_biz waitlist inbox envelope count high. Consume or archive inbox JSON so export can resume.

## SlackBizDeliveryUnknown

`parkio_slack_biz_delivery_unknown > 0` from the textfile bridge (`scripts/slack_biz/export_textfile_metrics.py`). Inspect with `worker.py --list-unknown` and resolve deliberately.

## SlackBizDltGrowth

Slack biz DLT table depth increased. Inspect `worker.py --list-dlt`, fix the cause, then send each event again with `worker.py --requeue-dead EVENT_ID --operator <name>` within 7 days. An event whose reason starts with `delivery_unknown:` may already stand in the channel: look there first, then use `worker.py --resolve-unknown` ([slack-biz-notifications.md](slack-biz-notifications.md#send-a-dead-event-again)). An event that nobody needs any more can stay: its copy is deleted after 30 days. Distinct from Kafka DLT growth alerts.

## SlackBizTextfileStale

`parkio_slack_biz_textfile_last_success_unixtime` is more than 10 minutes behind wall clock. Check `parkio-slack-biz-textfile-export.timer` and the node-exporter textfile mount (`/opt/parkio/docker/prometheus/textfile`).

## SlackBizTextfileAbsent

No `parkio_slack_biz_textfile_last_success_unixtime` series. Install/enable the textfile-export timer; without it SlackBizDeliveryUnknown / SlackBizDltGrowth stay blind.

## SlackBizRelayStopped

Fires after 15 minutes of any of these conditions (#544, #599):

- `parkio_slack_biz_worker_heartbeat_age_seconds > 300` while `parkio_slack_biz_delivery_enabled` is 1. The delivery worker refreshes its lock heartbeat on every poll (every 2s) while delivery is enabled. A finite, growing age means one of these:
  - it crashed or was killed (SIGKILL, OOM) and did not come back, or it hangs;
  - delivery is enabled without a webhook (it never heartbeats then);
  - `PARKIO_SLACK_BIZ_ENABLED=true` was set in `slack-biz.conf.env` but the worker was not restarted. The export reads the conf on every run, but a worker started while delivery was disabled holds the lock and never heartbeats. Restart it: activation step 4 in [waitlist-slack-notifications.md](./waitlist-slack-notifications.md#rollout-each-phase-separately-authorised) includes the restart.

  `+Inf` means no worker holds the lock: it stopped cleanly or never started.
- `parkio_slack_biz_oldest_queued_age_seconds > 900` while delivery is enabled: the oldest `queued` or `retry` row was admitted more than 15 minutes ago. The worker polls every 2s and the retry budget (5 attempts) ends a row in less than 15 minutes, so a row this old means that the worker takes no rows, or that Slack asked for a longer pause (`Retry-After`: `last_error` of the row starts with `rate_limited:` or `http_`, and `next_attempt_at` shows the pause). This catches a worker that crash-loops after it takes the lock (SIGKILL, OOM, segfault): each start refreshes the heartbeat, so the first condition stays quiet, and the journal shows the restarts. The age reads 0 when no row waits. A backlog queued while delivery was disabled is old once delivery is enabled; it fires only if it takes longer than 15 minutes to drain, and the age falls as it drains.
- `parkio_slack_biz_relay_db_open == 0`: neither `parkio-slack-biz-worker` nor `parkio-slack-biz-waitlist-consumer` holds the delivery DB open, and the last one closed cleanly (a stop, an error exit). This fires with delivery disabled too. The textfile export keeps publishing the counts from the checkpointed database (#488).

`parkio_slack_biz_relay_db_open 1` does not prove a relay runs: a crash leaves the WAL side files behind, so the gauge stays 1 until a relay opens and closes the DB again.

Check `systemctl status parkio-slack-biz-worker parkio-slack-biz-waitlist-consumer` and their journals (`journalctl -u parkio-slack-biz-worker`). A unit that hit its start limit needs `systemctl reset-failed` before it starts again. With delivery enabled, confirm the webhook secret is installed (see [waitlist-slack-notifications.md](./waitlist-slack-notifications.md#secret-ownership-and-rotation)). Start the units once the cause is fixed. Queued events wait in the delivery DB until then.

Not covered: the waitlist consumer stopping while the worker runs (its backlog shows as WaitlistOpsInboxBacklog); a worker that crash-loops after taking the lock while no row waits, since each restart refreshes the heartbeat and nothing ages (the journal shows the restarts); a crashed or stopped worker while delivery is disabled, unless every relay process has closed the DB.

## NrBudgetGateExhausted

The log transport to New Relic is off and its timer disabled ([state](new-relic-log-continuous-operation.md)), so this alert fires only after somebody has switched the transport on. That is a decision of its own.

Textfile probe of NR budget-gate `/health` reported failure (HTTP 507 exhaustion or probe error while the gate container is running). Silent when the NR pilot/gate is absent. Check `/stats`. Host timer: `parkio-nr-gate-probe.timer`.

With the transport on, install or re-install the probe timer from the NR continuous release tree (review the dry run, then apply):

```bash
sudo /opt/parkio-nr-log-continuous/current/scripts/newrelic_log_pilot/deploy/civo/install-gate-probe.sh
sudo /opt/parkio-nr-log-continuous/current/scripts/newrelic_log_pilot/deploy/civo/install-gate-probe.sh --apply
```

## SmartReturnMorningPromptUsersLeft

The day's last Smart Return morning-prompt run in notification-service stopped before a batch came back short, in the last 24 hours (#769). With the default schedule (`PARKIO_SMART_RETURN_MORNING_PROMPT_CRON`), the day's last run is the 10:55 one, in `PARKIO_SMART_RETURN_SCHEDULER_ZONE` (Europe/Istanbul by default). Users may have been left: they got no prompt that day, and none of them gets a duplicate. A run earlier in the window that stops early never fires this, since the next run goes on with its users. The `reason` label says what stopped the run:

- `batches` or `time`: the run reached its claim bound (`PARKIO_SMART_RETURN_MORNING_PROMPT_MAX_BATCHES`) or its time budget (`PARKIO_SMART_RETURN_MORNING_PROMPT_RUN_BUDGET`). The backlog outlasted every run of the morning. Raise `PARKIO_SMART_RETURN_SCHEDULER_BATCH_SIZE` (at most 500), the bound (at most 100) or the budget (at most 5m) in the host `.env`, then recreate notification-service; `docker/docker-compose.apps.yml` passes these variables through. `time` after a few batches points at a slow user-service: each prompt's locale lookup can wait out its 2s read timeout.
- `failure`: the run stopped on a failed claim, a failed prompt or a user handed out twice. The failure's own WARN line comes before the run's "last run of the day" WARN. Fix that cause; see [SmartReturnMorningPromptFailuresRepeated](#smartreturnmorningpromptfailuresrepeated).

  A `failure` WARN with `batches=0` and `eligibleUsers=0` means the run's first claim failed while users that an earlier run left due that day were still due (#779): that run stopped with a full batch, and no later batch came back short.
- `first_claim` never fires this alert (#779). The day's last run failed on its first claim, for example while user-service restarted at that run. As far as notification-service knows, no users were still due: no earlier run that day stopped with a full batch, or a later run's batch came back short. The run saw no user, so possibly no one was due. The counter and the run's "last run of the day" WARN still record it, and the failed run counts towards [SmartReturnMorningPromptFailuresRepeated](#smartreturnmorningpromptfailuresrepeated).

  notification-service keeps what its runs found in memory only, and each replica knows only its own runs. So a failed first claim at the day's last run also counts as `first_claim` when users were due but notification-service did not see it:
  - **After a restart, neither alert fires.** For example, the 10:50 run is capped, notification-service is redeployed at 10:52, and the 10:55 run's first claim fails. The users the 10:50 run left get no prompt, `first_claim` leaves this alert out, and one failed run does not fire SmartReturnMorningPromptFailuresRepeated. Only the WARN and the counter record it: `increase(parkio_smart_return_morning_prompt_last_runs_stopped_early_total{reason="first_claim"}[1d])`.
  - **When every claim of the morning failed**, for example while user-service was down from the first run, no run saw a user, so the last run counts as `first_claim` too, and no one got the prompt that day. SmartReturnMorningPromptFailuresRepeated fires then, with failed claims through the whole window.

Settings and bounds: the "Smart Return morning prompt" part of [production-readiness.md](../architecture/production-readiness.md).

```bash
docker logs parkio-notification-service-1 --since 24h 2>&1 | grep 'Smart Return morning prompt'
```

```promql
increase(parkio_smart_return_morning_prompt_last_runs_stopped_early_total{service="notification-service"}[1d])
increase(parkio_smart_return_morning_prompt_runs_capped_total{service="notification-service"}[1d])
```

## SmartReturnMorningPromptFailuresRepeated

At least two Smart Return morning-prompt runs in notification-service had a failure within 2 days, in one morning or across mornings (#769). A run counts once, however many of its prompts failed. One failed run never fires this. Each failure has its own WARN line in notification-service's log:

- `Smart Return morning prompt tick failed`: a claim failed, for example user-service was unreachable. The users it would have claimed stay due, and the next run claims them, unless user-service committed the claim and only its response was lost.
- `Smart Return morning prompt failed for <user id>`: user-service had already marked that user for the day, so the user gets no prompt that day. The line carries the exception. While notification-service's database is down, every prompt of a batch fails.
- `user-service handed out <user id> twice in one run`: user-service's day mark (`last_smart_return_prompt_date`) did not hold. Check user-service's claim before the next morning.

A failure stops the run's claims, and the next run goes on with the users left. The alert clears 2 days after the older of the two failures, after a one-off incident too: once the cause is fixed, a [silence](./alerting.md#silence--acknowledgement) until then is expected.

```promql
increase(parkio_smart_return_morning_prompt_runs_failed_total{service="notification-service"}[2d])
increase(parkio_smart_return_scheduler_failures_total{service="notification-service"}[2d])
```

## AiVisionCircuitBreakerOpen

The vision provider's circuit breaker in ai-validation-service (`claudeVision` or `geminiVision`, per `PARKIO_AI_VISION_PROVIDER`) has not been closed for 10m while provider calls kept failing. Every new photo fails closed into PENDING_REVIEW: nothing goes public without a moderator, and the uploader sees no error. Timeouts, 429, 5xx, 4xx and malformed answers count toward the breaker; a refusal or an answer cut off at the token limit is specific to its photo and does not.

Find the cause by category and error type:

```promql
sum by (category, error_type) (increase(parkio_ai_vision_provider_errors_total{service="ai-validation-service"}[15m]))
```

- `http_4xx`: the provider rejects every request. [AiVisionProviderRejectingRequests](#aivisionproviderrejectingrequests) fires too and names the fix.
- `timeout`, `http_429` or `http_5xx` (`error_type` `api_error` or `overloaded_error` for claude): the provider is slow, rate limited or down. Check its status page. The breaker tries again every 30s and closes once calls succeed. If it stays open with `timeout` for claude while the provider is up and the image is older than #1059, restart ai-validation-service: one dropped connection can make every later call fail until then.
- Only `unavailable`: the open breaker rejects the calls; the cause is in the categories that counted before it opened.

For claude, each failed photo logs one WARN line with the HTTP status, error type, error code and request id, never the key. Gemini logs only the fail-closed line.

```bash
docker logs parkio-ai-validation-service-1 --since 1h 2>&1 | grep -E 'Claude vision request failed|Vision validation failed closed'
```

The photos that failed closed wait in PENDING_REVIEW for a moderator. Those not approved within `max-publishable-age` (30 minutes from submission) become REVIEW_FAILED, and their uploaders can share again; see [ParkioSpotReviewExpired](#parkiospotreviewexpired). Nothing re-checks them once the provider recovers: the re-check sweep was removed in [#815](https://github.com/ADBERILGEN35/parkio/issues/815); see [ai-vision-validation.md](../architecture/ai-vision-validation.md#circuit-breaker-and-recovery).

## AiVisionProviderRejectingRequests

The vision provider answered with a non-retryable 4xx in the last 15m. Such an answer is not retried, and the request is the same for every photo, so each new photo fails closed into PENDING_REVIEW until the cause is fixed. The alert fires once per `error_type`, the Claude API's error type (gemini: always `other`):

| `error_type` | Cause | Fix |
| --- | --- | --- |
| `authentication_error` (401) | invalid, expired or revoked key | new key from the Claude Console into `PARKIO_AI_VISION_CLAUDE_API_KEY` in the host `.env`, then recreate ai-validation-service |
| `billing_error` (402) | credit used up, or a payment problem | add credit or fix billing in the Claude Console |
| `permission_error` (403) | the key may not use this model or feature | check the key's workspace and the model |
| `not_found_error` (404) | model retired or misspelled | set `PARKIO_AI_VISION_CLAUDE_MODEL` to a current model, then recreate ai-validation-service |
| `rate_limit_error` (429) | monthly spend limit reached (`errorCode=enforced_spend_limit_reached`) | raise the limit in the Claude Console; ordinary 429s are retried and count as `http_429` |
| `invalid_request_error` (400) | the API rejected the request; low credit can also arrive as a 400 | the WARN line's request id identifies the request for Anthropic support |
| `conflict_error` (409) | the request conflicts with another one | not expected: every photo check is a request of its own; report it |
| `request_too_large` (413) | request over the size limit | not expected: the photo rendition is capped; report it |
| `other` | gemini, or a type outside the list | read the logs |

```bash
docker logs parkio-ai-validation-service-1 --since 1h 2>&1 | grep 'Claude vision request failed'
```

The alert clears 15m after the last rejection. The photos that failed closed meanwhile wait in PENDING_REVIEW for a moderator until `max-publishable-age`, as above.

## AiVisionFailClosedShareHigh

More than half of the last day's vision validations in ai-validation-service failed closed into PENDING_REVIEW, out of at least three (reused results do not count), and one failed closed in the last 6h. Nothing goes public without a moderator, and the uploader sees no error. This alert catches what the other two AI vision alerts miss: a refusal or an answer cut off at the token limit never counts toward the breaker, a malformed answer or a media fetch failure is not a 4xx, and at beta volume provider errors may be too few to open the breaker. If [AiVisionCircuitBreakerOpen](#aivisioncircuitbreakeropen) or [AiVisionProviderRejectingRequests](#aivisionproviderrejectingrequests) fires too, start there.

Find the reason:

```promql
sum by (reason) (increase(parkio_ai_vision_fail_closed_total{service="ai-validation-service"}[1d]))
```

| `reason` | Cause | Next step |
| --- | --- | --- |
| `refusal` | the model declined to analyse the photos | look at them in the moderation queue; ordinary parking photos being refused points at a model or prompt change, so report it |
| `max_tokens` | answers cut off at `PARKIO_AI_VISION_CLAUDE_MAX_TOKENS` (2048) | report it; raising the limit costs more per photo and is the owner's decision |
| `malformed_response` | answers no longer match the response schema | usually a model change: set `PARKIO_AI_VISION_CLAUDE_MODEL` to the last good model, then recreate ai-validation-service |
| `media_not_found`, `media_too_large`, `media_unsupported_type`, `media_unavailable` | ai-validation-service could not fetch or use the photo from media-service | check media-service and its internal content endpoint |
| `timeout`, `http_429`, `http_5xx`, `unavailable` | the provider is slow, rate limited or down | as in [AiVisionCircuitBreakerOpen](#aivisioncircuitbreakeropen) |
| `http_4xx` | the provider rejects the requests | as in [AiVisionProviderRejectingRequests](#aivisionproviderrejectingrequests) |
| `unexpected` | a defect in ai-validation-service | the WARN line names the exception |

Each photo that failed closed logs one WARN line with its reason:

```bash
docker logs parkio-ai-validation-service-1 --since 24h 2>&1 | grep 'Vision validation failed closed'
```

The alert clears once passing photos bring the fail-closed share to half or less, or 6h after the last failed photo. While the day's share stays above half, a new failed photo fires it again 10m later, so failures more than 6h apart clear it and fire it again each time. After a fix, a [silence](./alerting.md#silence--acknowledgement) for those 6h is expected.

After `PARKIO_AI_VISION_PROVIDER` changes, ai-validation-service no longer exports the old provider's series, and the old provider's alert clears within an hour. Until then, silence it with the matchers `alertname="AiVisionFailClosedShareHigh"` and `provider="<old provider>"`, for example `provider="gemini"`, with a 1h expiry. The new provider's alert counts only its own validations.

The photos that failed closed wait in PENDING_REVIEW for a moderator until `max-publishable-age`, as above.

## GeocodingCircuitBreakerOpen

The address search circuit breaker in parking-service (resilience instance `geocoding`) has not been closed for 10m while searches kept failing or being turned away. Every search for a place or address suggests nothing, except car parks of the cities whose name matches; the map and nearby parking still work. The provider is `PARKIO_GEOCODING_BASE_URL`, the public OpenStreetMap server by default, which may block a User-Agent or a server address that breaks its usage policy.

Each failed search logs the cause's class name:

```bash
docker logs parkio-parking-service-1 --since 1h 2>&1 | grep 'geocoding provider unavailable'
```

- `Forbidden`: the provider blocks Parkio's User-Agent or the host address. Check `PARKIO_GEOCODING_USER_AGENT` names a contact the provider can reach; a block on the public server needs a request to its operators or another provider (an account with a geocoding provider, then `PARKIO_GEOCODING_BASE_URL`).
- `TooManyRequests`: the provider's rate limit. Parkio sends at most `PARKIO_GEOCODING_RL_LIMIT_FOR_PERIOD` requests per `PARKIO_GEOCODING_RL_REFRESH_PERIOD` (1 per second by default); do not raise them for the public server. Searches without an account get at most one of them per `PARKIO_GEOCODING_ANONYMOUS_RL_REFRESH_PERIOD` (2 seconds), and one account at most every second one after three at once.
- A timeout or a 5xx: a provider outage. The breaker tries again every 30s and closes once searches succeed.
- `CallNotPermittedException` only: the open breaker turns searches away; the cause is in the lines from before it opened.

Cached answers keep being served for 24h (`PARKIO_GEOCODING_CACHE_POSITIVE_TTL`; 1h for searches without an account, `PARKIO_GEOCODING_CACHE_ANONYMOUS_TTL`), so searches made before still answer.

## ParkioSpotReviewOverdue

`parkio_parking_moderation_overdue_count` stayed above 0 for 10 minutes (#807). It counts spots still in `PENDING_VALIDATION` or `PENDING_REVIEW` more than 5 minutes past `max-publishable-age` (`PARKIO_MODERATION_MAX_PUBLISHABLE_AGE`, 30m from submission by default). parking-service counts them in its database, at most once a minute, whether or not the moderation timeout job runs. The job moves such spots to `REVIEW_FAILED` with reason `STALE_BEFORE_PUBLICATION`, oldest first, one batch (`PARKIO_MODERATION_TIMEOUT_BATCH_SIZE`, 100) per run (`PARKIO_MODERATION_TIMEOUT_FIXED_DELAY_MS`, every minute). So the count holds only when:

- the job is off: `PARKIO_MODERATION_TIMEOUT_ENABLED=false`;
- its runs fail: Spring logs `Unexpected error occurred in scheduled task` with the cause on every run;
- a backlog of more than about a thousand overdue spots is still draining, for example after the job was off;
- the job skips some spots because it cannot load or update them. Each spot runs in its own transaction, so the rest of the batch goes on, but every run logs `Moderation timeout skipped spotId=<id>` at WARN with the cause and adds one to `parkio_parking_moderation_timeout_job_skipped_count_total`. A skipped spot stays pending, and the gauge counts it, until a reviewed fix repairs or removes it. Do not edit such rows by hand. Open an issue with the cause and the counts from the check below. Never put spot ids in a public issue. If a whole batch (100) of them exists, they fill every run and nothing behind them fails.

An open spot without a photo (`media_id` NULL) is one known cause. Account erasure clears the photo of every spot the user owns, and parking-service cannot load an open spot without one. Since #816, erasure first ends the user's open spots in the same transaction: a spot waiting on moderation becomes `REVIEW_FAILED` and a published one `EXPIRED`, each with history reason `OWNER_ERASED`. Neither this alert nor [ParkioSpotReviewExpired](#parkiospotreviewexpired) fires for them: the ended spots leave the overdue gauge, since they are no longer pending, and erasure records no failure counter. Migration V44 ended the rows an erasure left open before that release. A later erasure could still leave a published spot open when a driver gave it back at the same moment; erasure now waits for the driver, and the expiry job ends such a row once its time is up (`Ended an open spot without a photo` in the log). Any other open spot without a photo has another cause and needs an issue. An erased owner's spot that was in review keeps its moderation case open, and a decision on that case does not change the spot; see [An erased owner's spots](./spot-moderation-lifecycle-runbook.md#an-erased-owners-spots).

Until the job fails them, their owners see these spots as under review. Fix the cause. The next runs fail the backlog, the gauge drops to 0 within a minute after that (except for skipped spots), and [ParkioSpotReviewExpired](#parkiospotreviewexpired) fires for the failed spots.

```bash
docker logs parkio-parking-service-1 --since 1h 2>&1 | grep -E 'scheduled task|Moderation failed terminally|Moderation timeout skipped'
```

```promql
parkio_parking_moderation_overdue_count{service="parking-service"}
parkio_parking_moderation_pending_oldest_seconds{service="parking-service"}
increase(parkio_parking_moderation_timeout_job_handled_count_total{service="parking-service"}[30m])
increase(parkio_parking_moderation_timeout_job_skipped_count_total{service="parking-service"}[30m])
```

Spots without a photo, per status (read-only, #816):

```sql
SELECT status, count(*) FROM parking_spots WHERE media_id IS NULL GROUP BY status;
```

Expect rows only in closed statuses (`REVIEW_FAILED`, `EXPIRED`, `FILLED`, `REJECTED`): those are spots of erased accounts. A count in `PENDING_VALIDATION`, `PENDING_REVIEW`, `ACTIVE`, `VERIFIED` or `SUSPICIOUS` is an open spot parking-service cannot load. Report the counts only in public issues; never spot ids.

## ParkioTrustOutcomesSetAside

`parkio_parking_trust_outcome_set_aside_current` stayed above 0 for an hour. parking-service's trust shadow job failed on these outcomes five runs in a row and now leaves each one out for a day, then tries it once more. Trust is a shadow computation; nothing a user sees depends on it. The outcomes are not lost: a build that can read them, or a fixed cause, lets the next daily run take them without a redrive. Read the cause before changing anything:

```sql
SELECT last_failure, count(*), min(updated_at), max(updated_at)
FROM trust_shadow_outcome_attempts WHERE attempts >= 5 GROUP BY last_failure;
```

- `OUTCOME_READ_FAILURE`: the outcome row holds a value this build does not know, usually after a rollback to an older image than the one that wrote it, or after a hand edit. After rolling forward, each such outcome goes through at its next daily run.
- Another stage: the trust update keeps failing; the parking-service log has the cause at each run. Open an issue with the stage and the counts. Never put user or spot ids in a public issue.

An outcome leaves `trust_shadow_outcome_attempts` in the transaction that writes its trust ledger row, so the gauge falls as the set-aside outcomes go through and the alert clears within a minute after the last one. An outcome whose spot owner erased the account is never claimed again; the next shadow job run deletes its attempts row (in all three attempts tables), so it leaves the gauge within about two minutes of the erasure. To have a set-aside outcome tried at the next run instead of the next day, set its `next_attempt_at` to `now()`. Do not delete the row: the trust job reads on from the first outcome that is pending, and would find an older one without its row only when it looks at all of them, once a day and after a restart. Do not edit `outcome_history` by hand.

## ParkioRewardOutcomesSetAside

`parkio_parking_reward_outcome_set_aside_current` stayed above 0 for an hour. parking-service's reward shadow job (off by default) failed on these outcomes five runs in a row and now leaves each one out for a day, then tries it once more. Pending rewards are a shadow computation; no points are granted from them. It works as [ParkioTrustOutcomesSetAside](#parkiotrustoutcomessetaside), with `reward_shadow_outcome_attempts`:

```sql
SELECT last_failure, count(*), min(updated_at), max(updated_at)
FROM reward_shadow_outcome_attempts WHERE attempts >= 5 GROUP BY last_failure;
```

- `OUTCOME_READ_FAILURE`: the outcome row holds a value this build does not know (a rollback to an older image than the one that wrote it, or a hand edit). After rolling forward, each such outcome goes through at its next daily run.
- Another stage: the reward evaluation keeps failing; the parking-service log has the cause at each run. Open an issue with the stage and the counts, never with user or spot ids.

Turning the job off stops the runs but not the alert: the set-aside rows stay until their outcomes go through.

## ParkioFraudOutcomesSetAside

`parkio_parking_fraud_outcome_set_aside_current` stayed above 0 for an hour. parking-service's fraud shadow job (off by default) failed on these outcomes five runs in a row and now leaves each one out for a day, then tries it once more. Fraud evaluation is a shadow computation; nothing a user sees depends on it. It works as [ParkioTrustOutcomesSetAside](#parkiotrustoutcomessetaside), with `fraud_shadow_outcome_attempts`:

```sql
SELECT last_failure, count(*), min(updated_at), max(updated_at)
FROM fraud_shadow_outcome_attempts WHERE attempts >= 5 GROUP BY last_failure;
```

- `OUTCOME_READ_FAILURE`: the outcome row holds a value this build does not know (a rollback to an older image than the one that wrote it, or a hand edit). After rolling forward, each such outcome goes through at its next daily run.
- Another stage: the fraud evaluation keeps failing; the parking-service log has the cause at each run. Open an issue with the stage and the counts, never with user or spot ids.

Turning the job off stops the runs but not the alert: the set-aside rows stay until their outcomes go through.

## ParkioOutcomeTriggerDeadLettered

`parkio_parking_outcome_trigger_dead_lettered_total` rose in the last hour. parking-service's outcome trigger job failed on a trigger `max-processing-attempts` runs (10 by default) and dead-lettered it. Each trigger is handled in its own transaction, so the rest of the queue goes on, but a dead-lettered trigger is never retried on its own: its outcome is not evaluated until it is redriven. The alert's `stage` label is the last failure:

- `UNREADABLE_TRIGGER`: the row holds a `trigger_type` this build does not know, usually after a rollback to an older image than the one that wrote it, or after a hand edit. Roll forward first.
- `PERSISTENCE_FAILURE`: a database error while the trigger was handled; the parking-service log has a WARN with the trigger id and the exception class at each failed run.
- Another stage: the outcome evaluation failed at that stage; read `last_failure_stage` and the evaluation's logs around `last_failed_at`.

Find the rows (read-only):

```sql
SELECT id, last_failure_stage, failure_count, last_failed_at
FROM outcome_evaluation_triggers WHERE dead_lettered = true ORDER BY last_failed_at;
```

Redrive one row after the cause is fixed, never before (it would only fail the same way and be dead-lettered again after another 10 runs):

```sql
UPDATE outcome_evaluation_triggers
SET dead_lettered = false, failure_count = 0
WHERE id = '<trigger id>' AND dead_lettered = true AND processed = false;
```

The next run of the job (every minute by default) processes the row: `processed` becomes `true`, and the counter stops rising. If it fails again, `failure_count` and `last_failure_stage` show it, one count per run, and after 10 more runs it is dead-lettered again with a WARN naming the trigger id and stage. The alert clears an hour after the last dead letter. Do not set `processed = true` by hand: the outcome would never be evaluated. Never put spot or user ids in a public issue.

## ParkioSpotReviewExpired

The moderation timeout job moved at least one spot to `REVIEW_FAILED` with reason `STALE_BEFORE_PUBLICATION` in the last hour (#807): the spot got no review and no AI verdict before `max-publishable-age`, so it was never published. A spot that needs a human review waits in the spot review queue on Admin › Moderation (#808); this alert tells you that one waited there until it could no longer be published. It clears an hour after the last such failure.

- Nothing needs repairing. `REVIEW_FAILED` is terminal by design: the owner sees that the review could not be completed, that their score is unaffected, and that they can share the spot again.
- A spot that failed in `PENDING_VALIDATION` got no AI verdict. Check ai-validation-service and the parking consumer's dead letters; see [Recovering a stalled pipeline](./spot-moderation-lifecycle-runbook.md#recovering-a-stalled-pipeline). A spot that failed in `PENDING_REVIEW` waited in the spot review queue with no decision: check that someone with the moderator or admin role watches Admin › Moderation.
- The first deploy of #807 fails every spot that was stuck in review, however old, so the alert fires once after that deploy.

A verdict that arrives after `max-publishable-age` fails the spot too, with the same reason, and is counted with `path="late_verdict"`. That can happen only before the job's next run gets to the spot, so it does not fire this alert. A stopped job fires [ParkioSpotReviewOverdue](#parkiospotreviewoverdue) instead.

```bash
docker logs parkio-parking-service-1 --since 1h 2>&1 | grep 'reason=STALE_BEFORE_PUBLICATION'
```

```promql
increase(parkio_parking_moderation_failed_count_total{service="parking-service"}[1h])
```

## GamificationRejectionPenaltiesWaiting

Means: parking-service has stopped sending `ParkingSpotRejectionApplied` for moderator rejections, so their owners are not penalised (#896). It fires when, over the last 6 hours, both hold:

- owner-naming moderator decisions (`ParkingSpotRejectedByModerator`) kept piling up past `parkio.gamification.rejection-penalty.waiting-alert-after` (1h): the rises of `parkio_gamification_rejection_penalty_waiting_count` add up to more than 2. Only rises count, so the hourly retention delete that lowers the gauge neither fires the alert nor clears it;
- gamification-service handled no moderator `ParkingSpotRejectionApplied` (`parkio_gamification_rejection_applied_moderator_total`, 0 from service start).

It clears as soon as a moderator applied event is handled again. A quiet period without moderator rejections does not fire. Decisions parking-service ignored (spot already closed, review failed, stale decision, queue decision for a spot not in review) stay in the gauge until the retention deletes their row (inbox retention 30 days plus 15) and cost the owner nothing; each adds one rise when it passes the hour. So a quiet stretch in which parking-service legitimately ignored every moderator decision (three or more owner-naming rejections in 6h, each for one of those reasons) also raises the alert. gamification-service also logs `N rejection penalties have waited longer than PT1H` once an hour.

Check first:

1. Whether the waiting decisions are ones parking-service ignored. Conclude that only when both hold; otherwise go on to steps 2 and 3.
   - parking-service is up and consuming: `up{job="parkio-services",service="parking-service"}` is 1 for the whole window, and the lag of group `parkio.parking` on `parkio.moderation.action` (`kafka_consumergroup_lag`, query below; the same series as [KafkaConsumerLagSustained](#kafkaconsumerlagsustained)) is near zero. Where `kafka_consumergroup_lag` is not scraped, read the group's lag on the broker (`kafka-consumer-groups --describe --group parkio.parking`, as in the [parking session stale runbook](parking-session-stale-runbook.md)). If parking-service is down or lagging, it handled nothing, and no applied rejection is expected yet.
   - the ignore outcomes cover the waiting decisions: in `parkio_parking_moderation_processing_duration_seconds_count` (tag `outcome`, query below), `MODERATOR_REJECTED` (a moderator rejection it applied) did not rise, and the ignore outcomes rose by at least the number of waiting decisions. The timer has no other label, so AI verdicts and moderator decisions cannot be told apart in `NO_CHANGE`, `STALE` and `REVIEW_ALREADY_FAILED`, which both write; only `ERASED_ACTOR`, `UNKNOWN_SPOT`, `OWN_SPOT` and `NOT_IN_REVIEW` are moderator decisions alone. The metric can therefore rule this case out (a rise of `MODERATOR_REJECTED`, or too few ignore outcomes) but not prove it. To prove it, find each waiting spot in the parking-service log: `Ignoring ... moderator decision` (stale, review failed, erased moderator, own spot) or `Ignoring review-queue decision` (not in review, unknown spot); a decision on a spot already closed (`NO_CHANGE`) is not logged, so check that the spot was `FILLED`, `EXPIRED`, `REJECTED` or `REVIEW_FAILED` before the decision.
   If both hold, nothing is missing: the rows leave the gauge with the retention, and the alert clears once a moderator applied event is handled.
2. Which parking-service image runs, against the release pins. An image older than #917 applies rejections without publishing the event: roll it forward. Decisions it applied while rolled back are never penalised (no applied event is re-emitted). Do not edit `spot_rejection_penalties` or the ledger by hand.
3. Otherwise the event is late, not missing: the parking-service consumer lag on `parkio.moderation.action` and the `parkio.gamification` consumer lag on `parkio.parking.spot` ([KafkaConsumerLagSustained](#kafkaconsumerlagsustained)). The alert clears when the applied events are handled.

```promql
parkio_gamification_rejection_penalty_waiting_count{service="gamification-service"}
increase(parkio_gamification_rejection_applied_moderator_total{service="gamification-service"}[6h])
sum by (outcome) (increase(parkio_parking_moderation_processing_duration_seconds_count{service="parking-service"}[6h]))
min_over_time(up{job="parkio-services",service="parking-service"}[6h])
max_over_time(kafka_consumergroup_lag{consumergroup="parkio.parking",topic="parkio.moderation.action"}[6h])
```
