# docker — Parkio local development infrastructure

Production-shaped local environment for Parkio. It provides every backing
service the microservices need, following the rules in
[`/docs/ai-context`](../docs/ai-context): **database-per-service**, externalized
config, Kafka for async events, Redis for cache/locks/idempotency, and MinIO for
media bytes.

## Layout

```
docker/
├── docker-compose.yml          # Infrastructure (databases, Redis, Kafka, MinIO, observability)
├── docker-compose.apps.yml     # The 10 application services (overlay on the infra file)
├── .env.example                # Copy to .env and edit
├── alertmanager/               # Alertmanager config + env-safe Slack renderer
├── loki/loki.yml               # Central log storage config
├── promtail/promtail.yml       # Docker log collection config
├── prometheus/prometheus.yml   # Scrape config
└── grafana/provisioning/       # Auto-provisioned datasource + dashboard provider
```

## What's included

| Component                | Container                     | Host port(s)    | Purpose                                   |
|--------------------------|-------------------------------|-----------------|-------------------------------------------|
| PostgreSQL (auth)        | `parkio-postgres-auth`        | 5432            | `auth-service` database                   |
| PostgreSQL (gateway)     | `parkio-postgres-gateway`     | 5441            | `gateway-service` waitlist database       |
| PostgreSQL (user)        | `parkio-postgres-user`        | 5433            | `user-service` database                   |
| PostgreSQL **+ PostGIS** | `parkio-postgres-parking`     | 5434            | `parking-service` database (geospatial)   |
| PostgreSQL (media)       | `parkio-postgres-media`       | 5435            | `media-service` database                  |
| PostgreSQL (gamification)| `parkio-postgres-gamification`| 5436            | `gamification-service` database           |
| PostgreSQL (notification)| `parkio-postgres-notification`| 5437            | `notification-service` database           |
| PostgreSQL (moderation)  | `parkio-postgres-moderation`  | 5438            | `moderation-service` database             |
| PostgreSQL (analytics)   | `parkio-postgres-analytics`   | 5439            | `analytics-service` database              |
| PostgreSQL (ai-validation)| `parkio-postgres-ai-validation`| 5440           | `ai-validation-service` database          |
| Redis                    | `parkio-redis`                | 6379            | Cache, locks, idempotency, rate limiting  |
| Kafka (KRaft)            | `parkio-kafka`                | 29092 (host)    | Async events; in-network listener `kafka:9092` |
| Kafka Exporter           | `parkio-kafka-exporter`       | 127.0.0.1:9308  | Broker lag / DLT metrics                  |
| Node Exporter            | `parkio-node-exporter`        | 127.0.0.1:9100  | Host CPU/memory/disk/inode metrics        |
| MinIO                    | `parkio-minio`                | 9000 / 9001     | S3 API / web console                      |
| Prometheus               | `parkio-prometheus`           | 9090            | Metrics scraping                          |
| Alertmanager             | `parkio-alertmanager`         | 127.0.0.1:9093  | Alert grouping/routing                    |
| Loki                     | `parkio-loki`                 | 127.0.0.1:3100  | Central log storage                       |
| Promtail                 | `parkio-promtail`             | 127.0.0.1:9080  | Docker log shipping                       |
| Grafana                  | `parkio-grafana`              | 3000            | Dashboards                                |

> **Database-per-service:** every service owns a *separate* PostgreSQL instance.
> Services never share a database or read another service's tables
> (`ai-context/01`, `ai-context/05`). `gateway-service` owns only the narrow public
> waitlist intake table; `ai-validation-service` owns one for its advisory results
> (Flyway + JPA).

> **Kafka uses KRaft mode** (no Zookeeper) — the modern, single-process setup,
> fewer containers to run locally.

## Prerequisites

- Docker Engine 25+ and the Docker Compose v2 plugin (`docker compose ...`). Compose refuses Kafka's
  health check (`start_interval`) on an older engine.

## Quick start (infrastructure only)

The common dev loop: run infra in Docker, run the services you're working on from
your IDE.

```bash
cd docker
cp .env.example .env          # then edit passwords if you like
docker compose up -d          # starts databases + Redis + Kafka + MinIO + observability
docker compose ps             # all should become "healthy"
```

`docker compose` automatically reads `./.env` when run from this directory.
Before starting the application overlay, set `PARKIO_JWT_PRIVATE_KEY_PEM` in the
git-ignored `.env` to a PKCS#8 RSA private key. Double-quoted `.env` values may
use `\n` escapes; the committed `.env.example` intentionally leaves the key blank.

## Full stack (infrastructure + all services)

```bash
cd docker
docker compose -f docker-compose.yml -f docker-compose.apps.yml up -d --build
```

Service images build from the repository root (each service's `Dockerfile`
compiles the whole monorepo via the Gradle wrapper), so the first build is slow.

## Endpoints

| Tool            | URL                              | Credentials                          |
|-----------------|----------------------------------|--------------------------------------|
| MinIO console   | http://localhost:9001            | `MINIO_ROOT_USER` / `MINIO_ROOT_PASSWORD` |
| Prometheus      | http://localhost:9090            | —                                    |
| Alertmanager    | http://localhost:9093            | —                                    |
| Loki            | http://localhost:3100            | —                                    |
| Grafana         | http://localhost:3000            | `GRAFANA_ADMIN_USER` / `GRAFANA_ADMIN_PASSWORD` |
| Kafka exporter  | http://localhost:9308/metrics    | —                                    |
| Node exporter   | http://localhost:9100/metrics    | —                                    |
| Kafka (from host)| `localhost:29092`               | —                                    |
| Kafka (in-net)  | `kafka:9092`                     | —                                    |

Connecting to a database from the host, e.g. parking:

```bash
psql "postgresql://parkio_parking:parking_local_dev_pw@localhost:5434/parkio_parking"
```

## How services connect (when run via the apps overlay)

Connection details are injected as environment variables — no values are baked
into service code (`ai-context/01`):

- `SPRING_DATASOURCE_URL` → `jdbc:postgresql://postgres-<svc>:5432/<db>` (own DB only)
- `SPRING_KAFKA_BOOTSTRAP_SERVERS` → `kafka:9092`
- `SPRING_DATA_REDIS_HOST` → `redis`
- `parking-service` → `PARKIO_MEDIA_SERVICE_URI` (internal media-service client for signed
  access URLs; defaults to `http://localhost:8084` for IDE dev, must be
  `http://media-service:8084` in compose)
- `media-service` storage → `PARKIO_MEDIA_STORAGE_ENDPOINT` (internal SDK ops, e.g.
  `http://minio:9000` in compose) / `PARKIO_MEDIA_STORAGE_PUBLIC_ENDPOINT` (host
  embedded in presigned GET URLs, e.g. `http://localhost:9000` for local beta) /
  `PARKIO_MEDIA_BUCKET` / `PARKIO_MEDIA_STORAGE_ACCESS_KEY` /
  `PARKIO_MEDIA_STORAGE_SECRET_KEY` (names must match `parkio.media.*` in
  `application.yml`; required — media-service refuses to start without them, and
  refuses MinIO's `minioadmin` default outside the `dev` profile). SigV4 signs the
  `Host` header — presigned URLs must be generated with the same host the browser
  will use.
- `gateway-service` → `PARKIO_<SVC>_SERVICE_URI` (downstream route targets, e.g.
  `http://user-service:8082`). These resolve the `${PARKIO_*_SERVICE_URI}` placeholders in
  the gateway's `application.yml`; their dev defaults (`localhost:808x`) only work when the
  gateway runs from the IDE. `PARKIO_USER_SERVICE_URI` also backs the per-request
  account-status lookup, so without it every authenticated request fails closed.
- `gateway-service` → `PARKIO_CORS_ALLOWED_ORIGINS` (browser CORS allow-list; defaults to
  the local Vite dev origin `http://localhost:5173`, never `*`)
- `auth-service` → `PARKIO_JWT_PRIVATE_KEY_PEM` for RS256 signing
- `gateway-service` → auth-service's internal JWKS URL for public-key validation

These variables are inert until a service adds the matching Spring starter; they
document the intended wiring without implying any business logic.

## Health & startup ordering

- Every infrastructure container defines a **healthcheck** (`pg_isready`,
  `redis-cli ping`, Kafka API versions, MinIO `/minio/health/live`,
  Prometheus `/-/healthy`, Grafana `/api/health`).
- Application services wait for their dependencies via `depends_on:
  condition: service_healthy`, so they only start once the databases, Kafka, etc.
  are actually ready. `media-service` also waits for the one-shot `minio-setup`
  job that creates the media bucket and media-service's own account, limited to that bucket
  ([details](../docs/operations/media-storage-account.md)).

## Networks

Two dedicated bridge networks isolate planes:

- `parkio-backend` — databases, Redis, Kafka, MinIO and the services.
- `parkio-observability` — Prometheus, Alertmanager, Loki, Promtail and Grafana
  (Prometheus also joins `parkio-backend` so it can scrape service metrics).

## Ingress & exposure — the gateway is the only public entrypoint

`gateway-service` (`:8080`) is the **only** component that should ever be reachable
from outside the cluster. It authenticates every request, role-gates privileged
routes, rate-limits, and injects the trusted `X-User-*` identity headers that
downstream services rely on. Those headers are believable **only** because backend
services are not directly reachable — a directly-exposed service would let a client
forge `X-User-Id`/`X-User-Roles` and bypass authentication and edge authorization
entirely (`ai-context/07`; see `services/gateway-service/README.md`).

Access-token signing is asymmetric: only `auth-service` receives the RSA private
key. `gateway-service` fetches and caches public keys from auth-service JWKS, so it
can validate tokens but cannot mint them.

**Defense in depth — `X-Gateway-Auth` shared secret.** The gateway stamps every routed
request with a shared internal secret (`PARKIO_GATEWAY_INTERNAL_SECRET`, set once in
`.env` and injected into every service via the compose `app-env-common` env). Each
service requires it and returns `401 GATEWAY_AUTH_REQUIRED` if it is missing/wrong, so
even a directly-reachable service rejects un-gatewayed calls. There is **no production
default** — services fail to start without the secret. Actuator `health`/`info`/
`prometheus` are exempt so probes and metric scraping keep working. This is a backstop,
**not** a replacement for keeping services private (below).

> **Local dev vs production.** In `docker-compose.apps.yml` each backend service maps
> a host port (`8081`–`8089`) purely for local convenience (hit a service directly
> while developing). **This is not a production layout.** In production:
> - publish **only** the gateway (`8080`) to the public network / load balancer;
> - keep every other service on the internal `parkio-backend` network with **no host
>   port / no public ingress** (Kubernetes: `ClusterIP`, never a public `LoadBalancer`
>   or `NodePort` for a backend service);
> - keep databases, Redis, Kafka and MinIO internal-only as well.

## Hosted beta (single VPS)

The files above publish every port for local convenience. For a small **hosted** beta on
one VPS, add the **`docker-compose.hosted-beta.yml`** overlay: it makes a **Caddy** TLS
reverse proxy the only public entrypoint and stops publishing all other ports.

> **Beta, not public production.** Single-broker Kafka (RF=1), single-node databases and
> MinIO. Automated backups are **required** (below). See
> [`../docs/architecture/production-readiness.md`](../docs/architecture/production-readiness.md)
> for the path to public production.

### What the overlay changes
- **Caddy** (`caddy/Caddyfile`) publishes only **80/443** and auto-issues TLS via ACME.
- **gateway-service** is no longer published; Caddy reaches it at `gateway-service:8080`
  on the private network. It sets `SERVER_FORWARD_HEADERS_STRATEGY=framework` so the gateway
  honors `X-Forwarded-Proto/Host` from Caddy.
- **Backend services (8081–8089), all databases, Redis, Kafka, MinIO**: no published ports.
- **Prometheus/Alertmanager/Loki/Promtail/Grafana**: bound to **127.0.0.1** only
  (SSH-tunnel to view).

### Proxy & media strategy (chosen)
- **Proxy: Caddy** — simplest path to automatic HTTPS, HTTP→HTTPS redirect, forwarded
  headers and HTTP/3.
- **Media: a dedicated media subdomain proxied to *private* MinIO.** The bucket stays
  private; images are served only via time-limited **SigV4 presigned GET URLs**. Caddy
  preserves the `Host` header (its default), which SigV4 validation requires — so
  `PARKIO_MEDIA_STORAGE_PUBLIC_ENDPOINT` must equal `https://${PARKIO_MEDIA_DOMAIN}` (the exact
  host the browser uses). Uploads go through the API (`/api/v1/media` → gateway →
  media-service → MinIO over the private network), never directly to MinIO. Caddy passes only
  GET and HEAD under `/${MINIO_BUCKET}/` to MinIO and answers 403 to anything else. `<img src>` loads
  need no bucket CORS; only set MinIO bucket CORS if the SPA fetches media via JS.

### Forwarded headers & proxy-aware rate limiting
`SERVER_FORWARD_HEADERS_STRATEGY=framework` makes the gateway honor `X-Forwarded-Proto/Host`
from Caddy (correct scheme/host behind TLS). This is safe **only because the gateway is
reachable solely from Caddy** on the Docker network (it publishes no host port).

With that strategy WebFlux also replaces the **socket peer** with the first `X-Forwarded-For`
entry and drops the forwarding headers before any gateway code runs; `ClientIpResolver` then
reads that address (see the paragraph after the note below). Without the strategy, the resolver
itself derives the anonymous rate-limit client IP in a **trusted-proxy-aware** way:

- It consults `X-Forwarded-For` **only** when the socket peer is in
  **`PARKIO_TRUSTED_PROXIES`** (CIDRs/IPs). The hosted-beta overlay defaults this to the
  Docker/RFC-1918 ranges (`172.16.0.0/12,10.0.0.0/8,127.0.0.1/32`), which is where Caddy
  sits. A direct-to-gateway connection (untrusted peer) → the header is ignored.
- The client is the **right-most non-proxy** hop in the chain, so a client-injected
  left-most `X-Forwarded-For` value can never win (spoofing-resistant). Malformed/empty
  values fall back to the socket peer (fails *closed*, never open).
- Authenticated requests are still keyed by the trusted `X-User-Id` (unchanged).

> **Never trust `X-Forwarded-For` globally.** Keep `PARKIO_TRUSTED_PROXIES` limited to your
> actual proxy/Docker ranges; do **not** add public ranges. Leaving it empty (the default
> outside hosted-beta) means the gateway trusts nothing and keys on the socket peer.

Caddy sets `X-Forwarded-For` to the real client and does not trust client-supplied values; it
does pass the RFC 7239 `Forwarded` header through, so the gateway block removes it
(`header_up -Forwarded`) and the gateway ignores it too (`EdgeOwnedForwardedHeaderTransformer`).
Under `SERVER_FORWARD_HEADERS_STRATEGY=framework` (hosted-beta) Spring sets the peer to the first
`X-Forwarded-For` entry before the trusted-proxy walk above can run, which is why the edge must own
that header. **Do not configure Caddy `trusted_proxies` while the gateway runs the framework
strategy:** Caddy would then keep the incoming `X-Forwarded-For` chain, and Spring takes its first,
client-controlled entry. If Caddy ever sits behind another load balancer, revisit the forwarding
design first (for example have that balancer overwrite `X-Forwarded-For`, or run the gateway without
the framework strategy so the trusted-proxy walk applies).
The same holds for `X-Forwarded-Prefix`, `X-Forwarded-Port` and `X-Forwarded-Ssl`, which Caddy
neither sets nor clears: the API block removes them, because a client prefix would change the path
the gateway's security filters check but not the path the request is routed by.

Request bodies are capped at the edge per path: `PARKIO_MAX_UPLOAD_SIZE` (default `25MB`) for
`/api/v1/media/upload` only, `PARKIO_MAX_JSON_BODY_SIZE` (default `1MB`) for every other API path.
A body whose `Content-Length` is over its cap is refused before anything reaches the gateway; a body
without a length is counted while Caddy streams it, so up to the cap can reach the gateway first. Both
get `413` with an empty body (not the JSON error envelope the apps parse).

### DNS
Point **three** records at the VPS public IP:
- `PARKIO_WEB_DOMAIN` (e.g. `app.beta.example.com`) → SPA (`web` container via Caddy); `/api/*` → gateway
- `PARKIO_DOMAIN` (e.g. `api.beta.example.com`) → gateway / API
- `PARKIO_MEDIA_DOMAIN` (e.g. `media.beta.example.com`) → media (private MinIO via Caddy)

Set `PARKIO_CORS_ALLOWED_ORIGINS` to the SPA origin (`https://${PARKIO_WEB_DOMAIN}`). A marketing site
that posts the public waitlist form goes in `PARKIO_CORS_PUBLIC_ORIGINS` instead: that list allows the
waitlist POSTs without credentials, while auth-service lets every origin of the first list use the
refresh cookie. Moving an existing host's marketing origin, in this order: (1) add
`PARKIO_CORS_PUBLIC_ORIGINS=https://parkio.dev` to the host env file; (2) deploy a gateway that reads
the public list (#904); (3) only then remove `parkio.dev` from `PARKIO_CORS_ALLOWED_ORIGINS` and
recreate gateway-service and auth-service, the only containers that get that variable. An older
gateway ignores the public list, so removing it earlier makes the waitlist form fail CORS; until
step 3, auth-service's refresh cookie keeps accepting parkio.dev. Rollback after step 3: before
rolling the gateway back to an image older than #904, put `https://parkio.dev` back into
`PARKIO_CORS_ALLOWED_ORIGINS` and recreate gateway-service and auth-service; otherwise the
marketing waitlist form stops working.
Build-time `VITE_API_BASE_URL` must be `https://${PARKIO_DOMAIN}/api/v1` or
`https://${PARKIO_WEB_DOMAIN}/api/v1`, the same API on the SPA's own origin
(`docs/operations/web-same-origin-api.md`).

### Web SPA container
The hosted-beta overlay adds a **`web`** service: nginx serving the Vite production build
(`frontend/apps/web/Dockerfile`). Caddy reverse-proxies `PARKIO_WEB_DOMAIN` to `web:80`,
except `/api/*`, which goes to the gateway.
Rebuild the `web` image whenever `VITE_*` build args change.

### First deploy

Prefer the deploy script (pins image tags, smoke tests, manifest):

```bash
# on the VPS, from the repo root
cp docker/.env.hosted-beta.example docker/.env
# edit .env — see HOSTED-BETA-RUNBOOK.md

PARKIO_ENV_FILE=docker/.env ./scripts/deploy-hosted-beta.sh
```

Manual equivalent (four compose files):

```bash
docker compose -f docker-compose.yml -f docker-compose.apps.yml \
  -f docker-compose.images.yml -f docker-compose.hosted-beta.yml up -d --build
```

Static validation without starting containers:

```bash
./scripts/validate-hosted-beta-compose.sh
```

### First-deploy checklist
1. DNS resolves all three hostnames to the VPS.
2. Firewall: only 22/80/443 inbound.
3. `.env` complete — no `CHANGE_ME`, JWT key set, CORS = real SPA origin,
   `VITE_API_BASE_URL` = `https://${PARKIO_DOMAIN}/api/v1` (or the same path on
   `PARKIO_WEB_DOMAIN`), media public endpoint =
   `https://${PARKIO_MEDIA_DOMAIN}`, Resend + Expo + OpenAPI disabled vars set, and
   `PARKIO_ALERT_SLACK_WEBHOOK_URL` set.
4. `docker compose ... ps` → all healthy; `docker logs parkio-caddy` shows certificates obtained.
   *(Tip: first run against the Let's Encrypt staging CA — commented in `caddy/Caddyfile` — to
   avoid production rate limits, then switch back.)*
5. `curl https://${PARKIO_DOMAIN}/actuator/health` → `{"status":"UP"}`.
6. `curl https://${PARKIO_DOMAIN}/api/v1/auth/.well-known/jwks.json` → a `keys` array.
7. From the SPA: register → login → upload a photo → confirm it renders from
   `https://${PARKIO_MEDIA_DOMAIN}/...`.

### Transactional email
Hosted beta uses Resend for email verification and password reset delivery:

```dotenv
PARKIO_EMAIL_PROVIDER=resend
PARKIO_RESEND_API_KEY=...
PARKIO_EMAIL_FROM="Parkio <verify@beta.example.com>"
PARKIO_EMAIL_REPLY_TO=support@beta.example.com
PARKIO_EMAIL_VERIFICATION_LOG_TOKEN=false
PARKIO_PASSWORD_RESET_LOG_TOKEN=false
```

If `PARKIO_EMAIL_PROVIDER=resend` is set without an API key or from address,
auth-service fails startup. Do not enable raw-token logging outside local dev.

### Alert notifications
Prometheus routes firing rules to Alertmanager at `alertmanager:9093`. The committed
`docker/alertmanager/alertmanager.yml` is a safe local no-op receiver: alerts are visible
in Alertmanager, but no outbound notification is sent.

Hosted beta should set Slack **or** a generic webhook in `.env` (never commit secrets):

```dotenv
# Option A — Slack incoming webhook
PARKIO_ALERT_SLACK_WEBHOOK_URL=https://hooks.slack.com/services/...
PARKIO_ALERT_SLACK_CHANNEL="#parkio-alerts"

# Option B — generic HTTPS webhook (PagerDuty, Opsgenie, custom)
PARKIO_ALERT_WEBHOOK_URL=https://events.example.com/alert
PARKIO_ALERT_WEBHOOK_SECRET=optional-shared-secret

PARKIO_ALERT_REPEAT_CRITICAL=1h
PARKIO_ALERT_REPEAT_WARNING=4h

# Optional heartbeat to an external dead-man's switch (docs/operations/alerting.md#heartbeat).
# Only the always-firing Watchdog goes there; the URL is a credential.
PARKIO_ALERT_HEARTBEAT_URL=https://hc.example.com/ping/<uuid>
PARKIO_ALERT_HEARTBEAT_SECRET=optional-bearer-token
PARKIO_ALERT_HEARTBEAT_REPEAT=2m
```

`render-config.sh` generates the runtime Alertmanager config inside the container, so the
Slack webhook never appears in committed YAML. Critical alerts repeat every hour by
default; warning alerts repeat every four hours. Alertmanager stays loopback-only on the
VPS and is not routed by Caddy.

### Kafka exporter
`parkio-kafka-exporter` connects to the private broker at `kafka:9092` and exposes
broker-level metrics for Prometheus:

- `kafka_consumergroup_lag` for service consumer lag.
- `kafka_topic_partition_current_offset` / `kafka_topic_partition_oldest_offset` for retained
  DLT topic depth (`parkio.dlt.*`).
- `kafka_brokers` for exporter-visible broker count.

The exporter is filtered to Parkio topics (`parkio.*`) and the services' consumer groups
(`parkio.*`: every listener sets its own group id, such as `parkio.parking` or `parkio.user.erasure`). It is bound to `127.0.0.1:9308` for admin/debug only and is not routed by
Caddy. Useful Prometheus/Grafana queries:

```promql
max by (consumergroup, topic) (kafka_consumergroup_lag{consumergroup=~"parkio\\..+",topic=~"parkio\\..+"})
sum by (topic) (kafka_topic_partition_current_offset{topic=~"parkio\\.dlt\\..+"} - kafka_topic_partition_oldest_offset{topic=~"parkio\\.dlt\\..+"})
up{job="kafka-exporter"}
kafka_brokers
```

DLT topics follow `parkio.dlt.<service>`. The retained offset depth query is a practical
broker-side proxy for poison messages waiting in delete-retention DLT topics; it is not a
business-level count from the applications.

### Host metrics (node exporter)
The hosted beta runs on a **single VPS**, so disk/inode/memory/CPU exhaustion on the host is a
direct production risk (a full disk stalls Postgres, the outbox, Loki and MinIO at once).
`parkio-node-exporter` (`prom/node-exporter`) collects host-level metrics for Prometheus
(`job="node-exporter"`):

- `node_filesystem_avail_bytes` / `node_filesystem_size_bytes` — disk free/used per filesystem.
- `node_filesystem_files_free` / `node_filesystem_files` — inode free/used per filesystem.
- `node_filesystem_readonly` — `1` when a filesystem flipped read-only (disk/IO failure).
- `node_memory_MemAvailable_bytes` / `node_memory_MemTotal_bytes` — real memory pressure.
- `node_cpu_seconds_total` — per-mode CPU time (idle subtracted for usage).

It mounts host `/proc`, `/sys` and `/` **read-only** and reports filesystem paths through
`--path.rootfs` so mountpoints read as the host sees them (e.g. `/`). Pseudo, overlay and bind
mounts are excluded by the collector flags so disk alerts track real host filesystems only. It
is **never publicly exposed**: bound to `127.0.0.1:9100` for admin/debug, scraped in-network as
`node-exporter:9100`, and not routed by Caddy. Useful Prometheus/Grafana queries:

```promql
# Disk free % by mountpoint (warn <20, critical <10)
100 * node_filesystem_avail_bytes{fstype!~"tmpfs|overlay|squashfs"} / node_filesystem_size_bytes{fstype!~"tmpfs|overlay|squashfs"}
# Memory used % (warn >85, critical >95)
100 * (1 - node_memory_MemAvailable_bytes / node_memory_MemTotal_bytes)
# CPU used % across cores (warn >85, critical >95)
100 * (1 - avg by (instance) (rate(node_cpu_seconds_total{mode="idle"}[5m])))
# Inode free % by mountpoint (warn <20, critical <10)
100 * node_filesystem_files_free{fstype!~"tmpfs|overlay|squashfs"} / node_filesystem_files{fstype!~"tmpfs|overlay|squashfs"}
up{job="node-exporter"}
```

These power the **Host (node-exporter)** row of the hosted-beta Grafana dashboard and the
`Host*` / `NodeExporterDown` alerts (see `docs/architecture/observability-metrics.md`).

### Centralized logs
Promtail discovers Docker containers through the Docker socket and ships only containers
whose Compose project label is `parkio`. It labels each stream with `service`, `container`,
`compose_project`, and `environment`, then sends logs to Loki. It does not scrape host log
directories, `.env` files, or arbitrary filesystem paths.

Loki keeps logs for `PARKIO_LOKI_RETENTION_PERIOD` (`168h` / 7 days by default). This is
beta-sized retention; increase it only with enough disk headroom in the `loki-data` volume.
Grafana provisions the `Loki` datasource automatically, so use **Explore -> Loki** for logs.

Useful LogQL queries:

```logql
{service="gateway-service"}
{environment="hosted-beta", service="gateway-service"} |= "ERROR"
{compose_project="parkio"} |= "traceId=4bf92f3577b34da6a3ce929d0e0e4736"
{compose_project="parkio"} |= "correlationId=abc-123"
{service="auth-service"} |= "login" |= "failure"
{service="media-service"} |~ "upload|rejected|malware|normalization"
```

Every log line carries `[<service>,traceId=<otel-hex>,spanId=<otel-hex>,correlationId=<uuid>]`.
`traceId`/`spanId` are the OpenTelemetry ids (the `traceId=` token links a log straight to its
Tempo trace via a Grafana derived field); `correlationId` is the user-facing request id echoed in
API errors and `X-Correlation-Id`. Full structured JSON logging is not complete yet. Do not log
secrets: access/refresh tokens, verification/reset tokens, passwords, Resend keys, MinIO
credentials, and DB passwords must stay out of application logs.

### Distributed tracing (Tempo)
Each service exports OpenTelemetry spans over OTLP/HTTP to **Tempo** (`tempo:4318`, never
published), built the Spring-native way: Micrometer Observations → `micrometer-tracing-bridge-otel`
→ `opentelemetry-exporter-otlp` (no second tracing stack). Trace context rides the W3C
`traceparent` header injected by the auto-configured HTTP clients and by Spring Kafka observation.
Outbox relays preserve W3C context through Kafka headers (`traceparent`, `tracestate`, `baggage`),
so one trace can span the gateway, downstream services, Kafka producer sends and Kafka consumers.

- Sampling: `PARKIO_TRACING_SAMPLING_PROBABILITY` (default `1.0` = 100% for beta; lower to
  `0.05`–`0.20` for production). `PARKIO_TRACING_ENABLED=false` turns tracing off.
- Storage: local `tempo-data` volume, retention `PARKIO_TEMPO_RETENTION` (default `48h`).
- Tempo's metrics-generator remote-writes service-graph/span metrics into Prometheus
  (`--web.enable-remote-write-receiver`) to power Grafana's **Service Graph**.
- View in **Grafana → Explore → Tempo**: search traces, read the latency waterfall, open the
  service map, and jump trace↔logs (Tempo `tracesToLogsV2` ↔ Loki derived field). See
  `docs/architecture/observability-metrics.md` for the full trace-lookup workflow and troubleshooting.

### Admin access (no public data ports)
- DB shell: `docker exec -it parkio-postgres-auth psql -U parkio_auth -d parkio_auth`
- Grafana/Prometheus/Alertmanager/Loki/Tempo/Kafka exporter/Node exporter (loopback only):
  `ssh -L 3000:localhost:3000 -L 9090:localhost:9090 -L 9093:localhost:9093 -L 3100:localhost:3100 -L 3200:localhost:3200 -L 9308:localhost:9308 -L 9100:localhost:9100 user@vps`,
  then open Grafana (`http://localhost:3000`) and use the provisioned Prometheus/Loki/Tempo
  datasources. Alertmanager is at `http://localhost:9093`; direct Loki admin access is
  `http://localhost:3100`, Tempo's query API is `http://localhost:3200`, Kafka exporter
  metrics are at `http://localhost:9308/metrics`, and Node exporter (host) metrics are at
  `http://localhost:9100/metrics`. Tempo's OTLP receivers (4317/4318) are never published —
  services reach them only in-network.

### Backups & restore (required)

Hosted-beta uses `scripts/backup-hosted-beta.sh` to orchestrate Postgres dumps, MinIO
mirror, a JSON manifest (`backup-artifacts/backup-<stamp>.json`), and Prometheus textfile
metrics (`parkio_backup_*`). Restore with `scripts/restore-hosted-beta.sh --manifest …`.

Three lower-level scripts under `scripts/` cover the full lifecycle. They `docker exec` into each
`parkio-postgres-*` container over its local socket (no DB password needed/logged) and cover
all nine service databases: auth, user, parking, media, gamification, notification,
moderation, analytics, ai-validation.

```bash
chmod +x scripts/backup-databases.sh scripts/backup-minio.sh scripts/backup-hosted-beta.sh \
  scripts/restore-hosted-beta.sh scripts/restore-database.sh scripts/verify-backup.sh
```

**Hosted-beta backup** (recommended — DB + MinIO + manifest + metrics):

```bash
PARKIO_ENV_FILE=docker/.env ./scripts/backup-hosted-beta.sh
# dry-run (manifest only, no docker):
PARKIO_ENV_FILE=docker/.env ./scripts/backup-hosted-beta.sh --dry-run
```

Schedule nightly via cron on the VPS:

```cron
30 3 * * * cd /opt/parkio && PARKIO_ENV_FILE=docker/.env ./scripts/backup-hosted-beta.sh >> /var/log/parkio-backup.log 2>&1
```

**Back up databases only** (timestamped, gzip; optional AES-256 + offsite upload):

```bash
PARKIO_ENV_FILE=docker/.env ./scripts/backup-databases.sh    # per-DB dumps -> $BACKUP_DIR/<UTC-stamp>/
```

**Restore from manifest** (databases and/or MinIO; use `--dry-run` first):

```bash
PARKIO_ENV_FILE=docker/.env ./scripts/restore-hosted-beta.sh --manifest backup-artifacts/backup-<stamp>.json --dry-run
PARKIO_ENV_FILE=docker/.env ./scripts/restore-hosted-beta.sh --manifest backup-artifacts/backup-<stamp>.json --yes
```

Set `BACKUP_ENCRYPT_PASSPHRASE` (encrypt at rest, recommended before any offsite upload) and
`BACKUP_MC_DEST` (an `mc` alias/bucket, e.g. `s3/parkio-backups`) in `.env` to encrypt and push
dumps **off-box** — a backup that only lives on the same VPS does not survive losing the VPS.
`BACKUP_RETENTION_DAYS` prunes old local backups.

**Restore** one database (DESTRUCTIVE — dumps use `--clean --if-exists`, so the target is
overwritten; requires typing the service name unless `--yes`):

```bash
PARKIO_ENV_FILE=docker/.env ./scripts/restore-database.sh auth /var/backups/parkio/<stamp>/auth.sql.gz
# encrypted dump (.sql.gz.enc) needs BACKUP_ENCRYPT_PASSPHRASE in the env:
PARKIO_ENV_FILE=docker/.env ./scripts/restore-database.sh media /var/backups/parkio/<stamp>/media.sql.gz.enc
```

**Verify** a dump is actually restorable WITHOUT touching live data — it restores into a
disposable `<db>_verify_<epoch>` database, asserts the schema came back, then drops it:

```bash
PARKIO_ENV_FILE=docker/.env ./scripts/verify-backup.sh analytics /var/backups/parkio/<stamp>/analytics.sql.gz
```

#### Restore drill — automated, one command

The full restore drill is now a single script, `scripts/restore-drill.sh`, and runs
automatically in CI (`.github/workflows/backup-restore-drill.yml`, weekly + on demand). It
seeds a uniquely-tagged canary row into every service DB, runs the real
`backup-databases.sh`, runs `verify-backup.sh`, then restores each dump into its own
disposable `*_drill_*` database and **asserts the canary survived the round-trip**. For
`parking` it additionally asserts the real PostGIS objects restore — the `postgis`
extension, the `idx_parking_spots_location` GiST index, the `trg_parking_spots_sync_location`
trigger — and that a live spatial query still works. If `parking`'s schema is not already
present (DB-only stack), the drill applies the real `V*.sql` migrations first so the dump
contains the production objects. Live business data is never overwritten; the canary table
is dropped afterwards.

Prerequisite: the Docker daemon and the `parkio-postgres-*` containers must be running.

```bash
# All nine services (recommended):
PARKIO_ENV_FILE=docker/.env ./scripts/restore-drill.sh

# Just the PostGIS path (the trickiest — extension + GiST index + location trigger):
PARKIO_ENV_FILE=docker/.env ./scripts/restore-drill.sh --service parking
```

Exit code `0` = every targeted dump restored with its canary (and parking's PostGIS
objects) intact; non-zero = at least one service failed.

**Run it on the target host before relying on backups, then monthly and after any
schema-heavy release.** Additionally, if encrypted/offsite is configured, pull a dump
back from `BACKUP_MC_DEST` and run `verify-backup.sh` against **that** copy — it proves
the offsite path, not just the local file. Record the date + result: a backup you have
never restored is not a backup.

#### RPO / RTO (hosted beta)
- **RPO ≈ 24h** with the nightly schedule (worst case: a full day of writes since the last dump).
  Tighten by running the backup more often (e.g. every 6h) — these are logical dumps, not WAL, so
  there is no point-in-time recovery between dumps.
- **RTO ≈ minutes per database** (restore is a single gzip→psql stream; total depends on dump size
  and how many services you restore).
- True PITR + automatic failover requires **managed Postgres** and is a public-production blocker —
  see `docs/architecture/production-readiness.md` §3.

### Host health & VPS sizing

The whole beta runs on one VPS, so **host resource exhaustion is a production risk** — a full
disk stalls Postgres, the outbox relay, Loki and MinIO simultaneously. `parkio-node-exporter`
feeds Prometheus the host metrics and the `Host*` / `NodeExporterDown` alerts fire before the
box tips over (disk <20% warn / <10% critical, memory >85/95%, CPU >85/95%, inodes <20/10%).

**Recommended sizing (single-VPS hosted beta):** 10 JVMs + Kafka + 9 Postgres + Redis + MinIO
+ ClamAV + the observability stack are memory-hungry.

| Resource | Minimum | Comfortable | Notes |
|---|---|---|---|
| vCPU | 4 | 6–8 | ClamAV scans and JVM warm-up are bursty. |
| RAM | 8 GB | 16 GB | 10 JVMs dominate; set `MaxRAMPercentage`/container limits. |
| Disk | 60 GB SSD | 100–160 GB SSD | DB volumes + Kafka + Loki/Tempo + Docker images + backups. |
| Swap | 2 GB | 2–4 GB | A safety margin against transient OOM, not a substitute for RAM. |

Keep the root filesystem comfortably under 80% — Docker, logs and backups all grow on it.

**Inspect host health quickly:**
```bash
df -h                       # disk free per filesystem
df -ih                      # inode free per filesystem
free -h                     # memory
docker stats --no-stream    # per-container CPU/mem
du -xh --max-depth=1 / | sort -h | tail   # biggest top-level dirs on the root fs
```
Or via Grafana (**Host (node-exporter)** dashboard row) over the SSH tunnel.

#### Disk-cleanup runbook (when `HostDiskSpaceLow`/`Critical` fires)

Work top-down; reclaim the cheap, safe space first. **Never** `docker compose down -v` or
delete a `*-data` volume to free space — that destroys databases, Kafka, MinIO objects and
issued TLS certs.

1. **Find the consumer:** `du -xh --max-depth=1 /var/lib/docker | sort -h | tail` and
   `docker system df -v` (shows images, containers, volumes, build cache by size).
2. **Docker container logs** (often the largest offender). The repo caps them — confirm
   `daemon.json` has `{"log-driver":"json-file","log-opts":{"max-size":"10m","max-file":"3"}}`
   and restart Docker if it was missing. Truncate an existing oversized log only as a last
   resort: `truncate -s 0 $(docker inspect --format='{{.LogPath}}' <container>)`.
3. **Dangling images & build cache** (safe): `docker image prune -f` then
   `docker builder prune -f`. Each `--build` redeploy leaves old layers behind.
4. **Old images** (safe): `docker image prune -a -f` removes images not used by any container.
   Re-pull/rebuild is the only cost.
5. **Loki retention:** logs live in the `loki-data` volume. Lower `PARKIO_LOKI_RETENTION_PERIOD`
   (default `168h`) and restart Loki to shrink it; Tempo similarly via `PARKIO_TEMPO_RETENTION`
   (`48h`). Prometheus TSDB is capped at 15d (`--storage.tsdb.retention.time`).
6. **Backup directories:** prune old local dumps in `$BACKUP_DIR` (`BACKUP_RETENTION_DAYS`
   handles this automatically). Safe to delete **only** if the dumps are already pushed
   off-box (`BACKUP_MC_DEST`) — never delete the only copy.
7. **Volumes — caution:** `docker volume prune` removes volumes not attached to a container,
   but Parkio's data volumes are referenced by the compose project; do **not** prune volumes to
   reclaim space. Resize the disk instead if the data itself is legitimately large.

If inodes are exhausted (`HostInodesLow`) rather than bytes, the culprit is many small files —
usually rotated logs or a runaway temp directory; the same Docker-log and prune steps apply.

### Secret & key rotation (zero-downtime)

Both rotations are designed so the old and new credential **overlap** — no coordinated
restart, no logout storm. Never put a private key or secret in git; only edit `.env`.

**JWT signing key (RS256).** auth-service signs with one active key but the gateway (and
auth itself) verify by `kid` against every key in the JWKS, so old access tokens stay valid
until they expire.

1. Generate a new key + kid:
   `openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out new.pem`
2. Publish the **new** public key first, still signing with the current key. In `.env`, set
   `PARKIO_JWT_ADDITIONAL_PUBLIC_KEYS_JSON` to
   `[{"kid":"<new-kid>","pem":"-----BEGIN PUBLIC KEY-----\n...\n-----END PUBLIC KEY-----"}]`
   (`openssl pkey -in new.pem -pubout`). Redeploy auth-service, then wait at least
   `parkio.security.jwt.jwks-cache-ttl` (15m), so that every gateway has the new kid cached.
3. Switch the signing key. Set `PARKIO_JWT_PRIVATE_KEY_PEM`/`PARKIO_JWT_KEY_ID` to the **new**
   key/kid. Replace the additional keys with the **old** key's public PEM
   (`openssl pkey -in current.pem -pubout`), and redeploy auth-service. New tokens use a kid the
   gateway already has; old tokens still verify against the old public key.
4. Wait at least one access-token TTL (`PARKIO_JWT_ACCESS_TTL`, ~15m) so all old tokens expire.
5. Clear `PARKIO_JWT_ADDITIONAL_PUBLIC_KEYS_JSON` and redeploy auth-service. Done.

**Why step 2 comes first: the gateway's JWKS refresh bounds** (U10, owner decision A1: the
defaults stay as shipped).

How a forced refresh is bounded:
- A token whose kid the gateway has not cached forces a JWKS refresh at most once per
  `PARKIO_AUTH_JWKS_REFRESH_COOLDOWN` (30s).
- There are at most `PARKIO_AUTH_JWKS_REFRESH_BUDGET` such refreshes (20) per
  `PARKIO_AUTH_JWKS_REFRESH_BUDGET_WINDOW` (1h).
- A kid that a refresh did not find is remembered for `PARKIO_AUTH_JWKS_NEGATIVE_CACHE_TTL`
  (5m, up to `PARKIO_AUTH_JWKS_NEGATIVE_CACHE_SIZE`, 1000 kids), and cannot force another
  refresh meanwhile.
- Each fetch ends after `PARKIO_AUTH_JWKS_FETCH_TIMEOUT` (10s) and fails into the normal 401.

The trade-offs:
- **Rotation.** If a new kid is used before the gateways cached it, its tokens are accepted at
  the first request after the cooldown, while the budget lasts. Once forged kids have spent the
  budget, those tokens get 401 until the next regular refresh, at most 15 minutes later.
  Publishing first (step 2) means a rotation never depends on a forced refresh.
- **Availability.** When auth-service's JWKS is unreachable, the cached keys keep working until
  the cache TTL (15m) runs out. After that every authenticated request gets 401 until a fetch
  succeeds: there is no stale fallback. Those regular refreshes are shared between concurrent
  requests and do not count against the budget, and each attempt ends after the 10s timeout.
- **Tuning.** A larger budget or a shorter cooldown recovers sooner from a rotation that skipped
  step 2, but lets unknown kids drive more fetches to auth-service. That load is what the bounds
  exist to stop: before them, 100 forged kids cost 101 fetches.
  Compose passes only `PARKIO_AUTH_JWKS_URI` to the gateway: the other `PARKIO_AUTH_JWKS_*`
  values in `.env` change nothing until they are added to the gateway's `environment` in
  `docker-compose.apps.yml`.
  The gateway's other tuning keys do reach it: the downstream connect and response timeouts,
  the `PARKIO_RL_*` rate-limit pairs, the session-epoch and user-status cache TTLs and timeouts,
  and the waitlist IP and e-mail limits, each with its `application.yml` default
  (`scripts/slack_biz/deploy/civo/validate-compose-integration.sh` checks that the two defaults
  are equal). `PARKIO_RL_DEFAULT_BURST` is the exception: `application.yml` uses it with two
  defaults (60, and 40 on `/api/v1/places/**`), so changing it needs a Compose change.

**Gateway internal secret (`X-Gateway-Auth`).** The gateway sends one secret; downstream
accepts a set (current + previous) during the window.

1. In `.env`, add the **new** secret to every downstream service's accepted list:
   `PARKIO_GATEWAY_INTERNAL_ACCEPTED_SECRETS=<new-secret>` (keep
   `PARKIO_GATEWAY_INTERNAL_SECRET` as the old value for now), then redeploy the downstream
   services. They now accept old **and** new.
2. Flip `PARKIO_GATEWAY_INTERNAL_SECRET` to the **new** secret and redeploy the gateway. It now
   sends the new secret, which downstream already accepts.
3. After the rollout settles, set every service's `PARKIO_GATEWAY_INTERNAL_SECRET` to the new
   value and clear `PARKIO_GATEWAY_INTERNAL_ACCEPTED_SECRETS`, then redeploy. The old secret is
   retired.

Both knobs default to empty (no rotation in progress). Comparisons are constant-time and
secrets are never logged. A blank `PARKIO_GATEWAY_INTERNAL_SECRET` still fails closed.

### Update / rollback / cleanup

```bash
# update to new code
git pull && docker compose -f docker-compose.yml -f docker-compose.apps.yml -f docker-compose.hosted-beta.yml up -d --build
# rollback: check out the previous known-good commit/tag, then re-run the same up --build
# stop (keep data):
docker compose -f docker-compose.yml -f docker-compose.apps.yml -f docker-compose.hosted-beta.yml down
# wipe (DESTROYS data AND issued TLS certs):
docker compose -f docker-compose.yml -f docker-compose.apps.yml -f docker-compose.hosted-beta.yml down -v
```

Image-tag-based rollback and CD arrive in Phase 2; this beta rebuilds from source.

### Validate the merged config (no Docker daemon work)

```bash
docker compose -f docker-compose.yml -f docker-compose.apps.yml -f docker-compose.hosted-beta.yml config
```

### Caveats
- **Single VPS — not public production.** One box = a single point of failure.
- **Kafka RF=1** (one broker): un-consumed events are lost if the broker's disk is lost (the
  Postgres outbox bounds this and consumers are idempotent). RF≥3 is a public-prod blocker.
- **Single-node Postgres/MinIO**, no PITR/HA → **backups are mandatory** and must be test-restored.

## Persistence

Each stateful component has a named volume (e.g. `postgres-parking-data`,
`kafka-data`, `minio-data`, `grafana-data`). Data survives `docker compose down`.

```bash
docker compose down       # stop, keep data
docker compose down -v    # stop and DELETE all volumes (fresh start)
```

## Metrics note

Prometheus is preconfigured to scrape each service at `/actuator/prometheus`.
Every service ships `micrometer-registry-prometheus` and exposes the endpoint
(only `health`/`info`/`prometheus` — never sensitive actuator endpoints), so all
targets should report **up** once the stack is healthy. The custom metric
catalogue (outbox/inbox backlog, notification delivery, parking lifecycle,
auth login, media upload, gateway rate-limit counters) is documented in
`docs/architecture/observability-metrics.md`. Kafka DLT depth and consumer lag
are monitored at the broker level (see the same doc).

## Single-image builds

```bash
# build context is the repository root
docker build -f ../services/auth-service/Dockerfile -t parkio/auth-service ..
```
