# Runtime Sizing & Production Runtime Hardening (P1.5)

This document describes **how the Parkio Docker Compose deployment is
sized and made operationally safe** on a single VPS. The running production host uses smaller limits for
some services: [Production profile](#production-profile). The other sections describe the general
hosted-beta overlay. It covers resource ceilings, JVM
memory, the container health model, graceful shutdown, log/disk growth, and the known
runtime limitations of the single-host beta topology.

It does **not** change architecture, services, APIs, schemas, Kafka contracts, or auth.
It governs the *runtime* only. Kubernetes is explicitly out of scope.

---

## Production profile

The memory limits of the running host, from `docker/compose.production.files` and the Alertmanager
overlay. `scripts/ci/test_operator_documents.py` compares this table with those files.

| Service | Limit | Note |
| --- | --- | --- |
| auth-service, parking-service | 768 MB | JVM heap 65 % of the limit |
| media-service | 768 MB | JVM heap 50 % of the limit (section 3) |
| gateway-service, user-service, gamification-service, notification-service, moderation-service, ai-validation-service, analytics-service | 640 MB | JVM heap 65 % of the limit |
| postgres-parking | 384 MB | PostGIS |
| postgres-auth, postgres-analytics | 320 MB | |
| postgres-gateway, postgres-user, postgres-media, postgres-gamification, postgres-notification, postgres-moderation, postgres-ai-validation | 256 MB | ten databases in all |
| clamav | 3072 MB | the largest one: the signatures are loaded twice while they are renewed |
| kafka | 1024 MB | heap 640 MB |
| prometheus | 576 MB | keeps 7 days |
| minio | 512 MB | |
| redis | 384 MB | |
| caddy | 256 MB | a burst of parallel requests stopped it at 96 MB ([edge-proxy-upgrade.md](edge-proxy-upgrade.md#memory)) |
| grafana | 224 MB | in the file set, but not running on the host |
| kafka-exporter, alertmanager | 128 MB | |
| node-exporter, blackbox-exporter, web | 64 MB | |

Loki, Tempo and Promtail are off. The limits add up to 16,096 MB, about 98 % of a 16 GB host
(16,384 MB), so the 85 % rule below is **not** kept there. That was accepted for the beta
([AZURE-GO-NO-GO.md](../azure/AZURE-GO-NO-GO.md), decision 5): the limits are ceilings, and the services
use far less in normal operation. Read `HostHighMemoryUsage` with that in mind, and give a new
machine 24 GB if the budget allows it.

---

## 1. Target host

| Profile | vCPU | RAM | Notes |
| --- | --- | --- | --- |
| **Recommended (all-in-one)** | 8 | **24 GB** | App + data + observability on one box, with headroom. |
| **Minimum (all-in-one)** | 8 | **16 GB** | Tight; move the observability plane off-box, or accept less cache headroom. |
| Split (app/data box + obs box) | 6 + 2 | 16 GB + 4 GB | Observability on a small second VPS drops the app host to ≈ 15 GB of ceilings, above the 85 % rule on 16 GB. |

The sum of all `mem_limit` **ceilings** is **18,176 MB** (17.8 GB). Ceilings are hard cgroup caps,
not reservations — real steady-state usage for a low-traffic beta is roughly half that.
The contract we hold is: **sum(mem_limit) ≤ ~85 % of host RAM**, so even if every container
simultaneously hit its ceiling, the kernel never has to OOM-kill an innocent neighbour.

> **Why ceilings at all?** Before P1.5 there were *no* limits and every JVM ran with
> `MaxRAMPercentage=75` against **total host RAM** — 10 JVMs each sizing their heap to 75 %
> of the whole box. The first real memory spike would have cascaded into host-wide OOM
> kills. Ceilings + a heap sized to 65 % *of the ceiling* + `ExitOnOutOfMemoryError` make
> memory pressure local, predictable, and self-healing.

---

## 2. Resource allocation table

`mem_limit` / `cpus` / `pids_limit` are set in `docker/docker-compose.hosted-beta.yml`
(host-specific). JVM flags, healthchecks, log rotation and shutdown grace are in
`docker/docker-compose.apps.yml` (environment-agnostic).

### Application services (JVM)

JVM heap = `MaxRAMPercentage=65 %` of `mem_limit` (media-service 50 %, see section 3); the remaining ~35 % is the native
footprint (metaspace ≤ 192 MB, thread stacks, code cache, direct/NIO buffers, GC).

| Service | Memory | CPU | JVM Heap (≈65%) | Reason |
| --- | --- | --- | --- | --- |
| gateway-service | 640 MB | 1.5 | ~416 MB | Reactive edge; CPU-heavy (JWT verify, JWKS, rate-limit, per-request status/epoch lookups). |
| auth-service | 768 MB | 1.5 | ~500 MB | Busiest security path: BCrypt, RSA signing, JWKS, refresh rotation, Redis throttles. |
| user-service | 640 MB | 1.0 | ~416 MB | JPA profile reads + the gateway account-status lookups. |
| parking-service | 768 MB | 1.5 | ~500 MB | PostGIS spatial search, geocoding (Resilience4j), Redis cache — heaviest read path. |
| media-service | 768 MB | 1.5 | 384 MB (50 %) | Multipart upload buffering, MinIO SDK, ClamAV streaming. |
| gamification-service | 640 MB | 1.0 | ~416 MB | JPA + Kafka consumer + Redis. |
| notification-service | 640 MB | 1.0 | ~416 MB | JPA + Kafka consumer + outbox relay. |
| moderation-service | 640 MB | 1.0 | ~416 MB | JPA + Kafka consumer/producer. |
| ai-validation-service | 640 MB | 1.0 | ~416 MB | JPA + Kafka + the photo check. |
| analytics-service | 640 MB | 1.0 | ~416 MB | JPA write path + Kafka consumer. |
| **Subtotal** | **6.6 GB** | | | 10 services. |

All app services additionally inherit (from the apps overlay): `pids_limit: 512`,
`stop_grace_period: 45s`, `cap_drop: [ALL]`, `security_opt: [no-new-privileges:true]`,
readiness healthcheck, and log rotation.

### Data plane

| Service | Memory | CPU | Reason |
| --- | --- | --- | --- |
| postgres-auth | 320 MB | 1.0 | Hot auth writes/reads. |
| postgres-parking | 384 MB | 1.0 | PostGIS + GiST index — heaviest DB. |
| postgres-analytics | 320 MB | 0.75 | Analytics write volume. |
| postgres-gateway/user/media/gamification/notification/moderation/ai-validation | 256 MB each | 0.5 each | Light per-service DBs (shared_buffers default 128 MB + work_mem + conns). |
| redis | 384 MB | 0.5 | Caches, rate-limit token buckets, login-failure/idempotency keys (appendonly). Redis itself is capped below this with `--maxmemory ${PARKIO_REDIS_MAXMEMORY:-256mb}` and `noeviction` ([alert-response-runbook.md](alert-response-runbook.md#redismemoryhigh)); raise both together. |
| kafka | 1280 MB | 2.0 | `KAFKA_HEAP_OPTS=-Xmx768m`; the rest is OS page cache (Kafka depends on it). The health check adds a JVM of about 100 MB for a few seconds each minute. |
| minio | 512 MB | 1.0 | S3 object storage for media bytes. |
| clamav | 3072 MB | 2.0 | **Dominant single consumer** — the full signature DB (~1.3 GB) is in RAM, and twice while it is renewed. |
| kafka-exporter | 128 MB | 0.25 | Metrics exporter. |
| **Subtotal** | **8.0 GB** | | Ten databases, Redis, Kafka, MinIO, ClamAV. |

Postgres also gets `pids_limit: 256` and `stop_grace_period: 60s` (clean shutdown
checkpoint); Kafka gets `pids_limit: 512` and `stop_grace_period: 60s` (KRaft log flush).

### Observability plane

| Service | Memory | CPU | Reason |
| --- | --- | --- | --- |
| prometheus | 1024 MB | 1.0 | 15-day TSDB + remote-write receiver + exemplars. |
| loki | 512 MB | 1.0 | Log store (168h retention, compactor). |
| tempo | 512 MB | 1.0 | Shared hosted-beta trace store limit. Invite-production overrides this to 1024 MB after R11D proved recurring memcg OOM kills at 512 MB during block flush/compaction. |
| grafana | 384 MB | 0.5 | Dashboards. |
| promtail | 128 MB | 0.5 | Log shipper. |
| alertmanager | 128 MB | 0.25 | Alert routing. |
| node-exporter | 64 MB | 0.25 | Host metrics. |
| blackbox-exporter | 64 MB | 0.25 | Probes of the public addresses and the data plane. |
| caddy | 256 MB | 0.5 | TLS reverse proxy (hosted-beta only). |
| **Subtotal** | **3.0 GB** | | incl. Caddy. |

**Grand total ceilings, with web (128 MB): 18,176 MB** → recommended **24 GB** host (≈ 74 % committed, the rest
for OS + filesystem cache), minimum **16 GB** with observability moved off-box.

> CPU `cpus` values are **ceilings** and are intentionally oversubscribed (sum > 8): CPU is
> compressible (throttle, not kill) and the workloads do not peak simultaneously. Memory is
> not compressible, so memory ceilings are sized to fit; CPU ceilings are sized to bound any
> single runaway.

---

## 3. JVM memory model

Set in `docker-compose.apps.yml` via `JAVA_TOOL_OPTIONS`; `docker-compose.hosted-beta.yml` gives media-service
50 % and the same other flags. `JAVA_TOOL_OPTIONS` in the env file replaces both, for every service:

```
-XX:MaxRAMPercentage=65.0      # heap ≤ 65% of the container mem_limit
-XX:InitialRAMPercentage=40.0  # commit a sane starting heap, reduce resize churn
-XX:MaxMetaspaceSize=192m      # cap a common native-OOM source (classloader leaks)
-XX:+UseG1GC                   # explicit, predictable collector for these heap sizes
-XX:+ExitOnOutOfMemoryError    # heap OOM -> fast exit -> `restart: unless-stopped` recycles
```

- **Why 65 %, not 75 %?** The native footprint (metaspace, ~thread stacks, code cache,
  direct buffers) is roughly fixed regardless of heap. On a 640–768 MB container, leaving
  35 % (~224–268 MB) for native keeps RSS under the cgroup limit, so the kernel does not
  `SIGKILL` the container. 75 % left too little and risked silent OOM-kills.
- **media-service takes more outside the heap than the other services.** Decoding a JPEG
  stored in several scans (a progressive one) holds up to 36 MiB of coefficients outside
  the heap, 44 MiB with the decoder's other buffers (42 MiB measured), for every upload
  in flight; a JPEG stored in one scan takes about 9 MiB. The JVM itself took 241 MiB
  outside the heap on a running instance of the local stack (class metadata, compiled
  code, thread stacks, collector and allocator data; serial collector and first compiler
  tier only, so a hosted instance with G1 and both tiers takes more and should be
  measured), and the service reserves 256 MiB for it. At startup it
  sizes its upload slots to the smallest of the configured number, what half the heap
  carries (84 MiB an upload) and what the container limit less the largest heap and that
  reserve carries (44 MiB an upload), never below one, and logs the figures. The
  hosted container has 768 MB and a 50 % heap (384 MiB): 128 MiB are left, room for two
  uploads at once. Any share from 44 to 55 % does. An own `JAVA_TOOL_OPTIONS` in the env
  file with 65 % (500 MiB) leaves 12 MiB: one upload at a time, and a startup warning,
  because a progressive JPEG near the limit can still take the container over its memory
  limit. Then keep the share within that range, or give the service 1024 MB. The decision is exported as the gauges
  `parkio_media_upload_slots`, `parkio_media_upload_slots_configured`,
  `parkio_media_upload_offheap_headroom_bytes` (absent when the limit could not be read) and
  `parkio_media_upload_offheap_required_bytes`. See `services/media-service/README.md`,
  "Upload capacity".
- **`ExitOnOutOfMemoryError`** converts a heap exhaustion into a clean, fast restart instead
  of an endless GC-thrash. It pairs with the existing `HighJvmMemoryUsage` Prometheus alert
  (heap > 90 % for 10 m) which warns *before* the exit.
- Hikari pool (default 10) and Tomcat threads (default 200) are left at Spring defaults
  deliberately — database-per-service keeps connection counts isolated, and the
  `DatabaseConnectionPoolExhausted` alert covers the pool. Tuning these is a follow-up, not
  a launch blocker (avoid over-tuning).

---

## 4. Health model

Every app container has a Docker `HEALTHCHECK` (defined in the apps overlay) that probes
the Spring Boot Actuator **readiness** endpoint with `curl` (added to the runtime image):

```
curl -fsS http://localhost:<port>/actuator/health/readiness
interval: 15s  timeout: 5s  retries: 5  start_period: 180s
```

- **Start window.** Probe failures during `start_period` do not count. A container that is
  still not ready turns *unhealthy* about `start_period` + 60 s after it starts (five failed
  probes 15 s apart), so with 180 s a service that never becomes ready fails after about
  4 minutes. That is when `docker compose up`, in CI and in the deploy and rollback scripts
  (`parkio_compose_up` in `scripts/lib/deploy-common.sh`), gives up on the
  `depends_on: service_healthy` gates (gateway on auth and user). A fast start is not
  delayed: the first passing probe marks the container healthy. Once healthy, the start
  period no longer applies: a later failure turns it unhealthy after five probes (~75 s), as
  before. The window is sized from a cold start of the whole stack (#617): with all ten JVMs
  starting at once on a 4-vCPU CI runner, `auth-service` logged Spring `Started` 83–125 s
  after its container started (in one run it had not by 127 s) and `parking-service` up to
  136 s, past the ~123 s that the former 60 s start period allowed. A host with fewer vCPUs
  is slower still, so after a cold start check `process running for` in the `Started …` log
  line of each app service and widen the window if it nears 180 s.

- **Readiness vs liveness.** We gate the *startup graph* on readiness: a service is healthy
  for its dependents only once the Spring context has fully started (Flyway migrated,
  datasource pool up, Kafka admin connected) and the `ReadinessState` is
  `ACCEPTING_TRAFFIC`. This is exactly the signal `depends_on: condition: service_healthy`
  needs. Liveness (`/actuator/health/liveness`) remains available for external watchdogs.
- **Probe is unauthenticated by design.** `/actuator/**` is excluded from each service's
  `GatewayAuthFilter` and `permitAll` in Spring Security; the reactive gateway marks
  `/actuator/health/**` public. The probe runs *inside* the container against localhost, so
  it never traverses the gateway.
- **Startup ordering.** `gateway-service` now waits for `auth-service` and `user-service` to
  be **healthy** (in addition to Redis), removing the window of fail-closed 503s while JWKS /
  account-status dependencies are still booting. App services wait for their Postgres + Kafka
  (+ Redis / MinIO / ClamAV where used) to be healthy first.

> **Known limitation:** plain Docker Compose does **not** auto-restart a container that goes
> *unhealthy* but is still running (a hung/deadlocked JVM). `restart: unless-stopped` only
> reacts to process exit (which `ExitOnOutOfMemoryError` guarantees for heap OOM). Auto-
> restart on `unhealthy` needs an external watchdog (e.g. `willfarrell/autoheal`) or an
> orchestrator — tracked in the follow-up backlog.

---

## 5. Graceful shutdown

- Each service sets `server.shutdown: graceful` in `application.yml`. On `SIGTERM`, the HTTP
  server stops accepting new requests and lets in-flight ones finish before the context
  closes — for both the MVC services and the reactive gateway.
- The drain budget is `spring.lifecycle.timeout-per-shutdown-phase=30s`, injected centrally
  via `SPRING_LIFECYCLE_TIMEOUT_PER_SHUTDOWN_PHASE` in the apps overlay.
- Compose `stop_grace_period` is **45s** for app services (> 30s drain) and **60s** for
  Postgres/Kafka, so Docker never escalates to `SIGKILL` mid-drain or mid-checkpoint.
- **Signal delivery is correct without `tini`:** the Dockerfile `ENTRYPOINT` is exec-form
  (`["java","-jar",...]`), so the JVM is PID 1 and receives `SIGTERM` directly. The services
  spawn no child processes, so there are no zombies to reap — `tini` would add nothing and is
  intentionally omitted.
- Outbox relay, Kafka listeners (manual ack), the HTTP server, the Hikari pool and Redis
  connections are all Spring-managed beans and are closed in dependency order by the same
  graceful shutdown — no extra wiring needed.

---

## 6. Disk & log growth

| Source | Bound | Where |
| --- | --- | --- |
| Container stdout/stderr (json-file) | 50 MB/container (5 × 10 MB rotated) | `x-logging` anchor in base + apps overlays |
| Prometheus TSDB | 15 days | `--storage.tsdb.retention.time=15d` |
| Loki logs | 168h + compactor delete | `loki.yml` (`PARKIO_LOKI_RETENTION_PERIOD`) |
| Tempo traces | 48h block retention | `tempo.yml` (`PARKIO_TEMPO_RETENTION`) |
| Kafka topic logs | 7 days / 2 GiB per partition, 256 MiB segments | `KAFKA_LOG_RETENTION_*` (beta overlay) |
| Outbox/inbox tables | 7 days / 30 days | `parkio.lifecycle.retention.*` (RetentionCleanupJob) |
| `parking_spot_claims` (parking) | 2 days | RetentionCleanupJob, no setting |
| `idempotency_records` (media, parking) | 24 hours, swept hourly | `PARKIO_IDEMPOTENCY_TTL` (`IdempotencyService.deleteExpired`) |
| Postgres data / MinIO media | **unbounded** (real data) | Monitored, not capped — see below |

Postgres volumes and MinIO media are genuine business data and are deliberately not capped.
They are covered operationally by host-level alerts already in `prometheus/alerts.yml`:
`HostDiskSpaceLow`, `HostDiskSpaceCritical`, `HostDiskWillFillSoon`, `HostInodesLow/Critical`
(from node-exporter). Run the scheduled backup (`scripts/backup-hosted-beta.sh`; see
[backup-runbook.md](./backup-runbook.md)) and watch those alerts; storage expansion is a
manual, planned operation on a single VPS.

---

## 7. Container security posture

- Non-root: images run as system uid `10001` (`USER parkio`), no login, no home.
- `no-new-privileges:true` + `cap_drop: [ALL]` on every app container (HTTP/JVM services
  need no Linux capabilities; they bind ports > 1024).
- `pids_limit` caps thread/process explosions.
- Only one extra runtime package (`curl`) is installed — solely for the readiness probe.
- **Read-only root filesystem (B8).** Every app container runs with `read_only: true`. `/tmp`
  is a 128 MB tmpfs, except in media-service, where it is a disk-backed anonymous volume:
  multipart upload bodies go there, and tmpfs pages would count against the 768 MB limit. No
  heap-dump path is configured (`ExitOnOutOfMemoryError` only). The writable paths and the
  probes are listed in `container-hardening-inventory.md`.

---

## 8. Known runtime risks (unchanged by this sprint)

These are topology limits of the single-host beta, documented in
`docs/architecture/production-readiness.md`. P1.5 does not (and is not meant to) fix them:

- **Single Kafka broker, RF=1** — `acks=all` only guarantees one replica; broker disk loss
  loses unconsumed events. Published outbox rows stay for 7 days, but nothing sends them again by itself.
- **Single-node Postgres ×10, no PITR** — backups are logical `pg_dump` (CI restore-drilled);
  RPO = time since last dump. No WAL archiving / streaming replica.
- **Single Redis / single MinIO** — no replication; loss degrades rate-limiting/sessions /
  media respectively.
- **No auto-restart on `unhealthy`** (hung JVM) without an external watchdog — see §4.
- **Secrets via environment/.env** — not a secret manager.

---

## 9. Operational quick reference

`up` is refused without the registry sign-in of [Commands on the production host](../../HOSTED-BETA-RUNBOOK.md#commands-on-the-production-host).

```bash
# Health of all containers:
docker ps -a --filter name=parkio

# Confirm a service became healthy (readiness):
docker inspect --format '{{.State.Health.Status}}' parkio-auth-service-1

# Verify a JVM honoured its container limit (heap should be ~65% of mem_limit (media-service 50%)):
docker exec parkio-<service>-1 java -XX:+PrintFlagsFinal -version | grep -E 'MaxHeapSize|MaxRAMPercentage'

# Recreate one service, for example after a changed limit (production):
scripts/parkio-prod-compose.sh up -d --no-build --no-deps auth-service

# Graceful stop (sends SIGTERM, waits stop_grace_period). It stays off, also after a restart of the machine, until somebody starts it:
scripts/parkio-prod-compose.sh stop auth-service
```
