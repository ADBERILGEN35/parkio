# Reliability Guide

This guide covers the P2.1 reliability posture for the Parkio backend and
hosted-beta Docker Compose runtime. It is operational documentation only: no REST
contracts, Kafka event contracts, database schemas, authentication flows, or
frontend behavior are changed by the reliability work.

## Executive Summary

Parkio is resilient to many common single-container failures through:

- gateway-only ingress with downstream fail-closed checks;
- database-per-service isolation;
- transactional outbox for event durability;
- inbox deduplication for idempotent consumers;
- Kafka DLTs and outbox dead-letter recovery;
- explicit container healthchecks and startup ordering;
- graceful Spring shutdown and Docker `stop_grace_period`;
- bounded JVM/container resources;
- Prometheus and Alertmanager (Loki, Tempo and Grafana are off in production).

P2.1 adds explicit client deadlines for Hikari, Kafka producers/consumers, Redis,
Resend, and MinIO/S3-compatible storage, plus a repeatable Docker Compose chaos
validation drill.

## Reliability Score

Current score: **82 / 100** for hosted-beta suitability.

Why not higher:

- stateful dependencies are still single-node in Compose;
- Kafka topic replication is `1` in hosted-beta/local defaults;
- full chaos runtime validation needs a Docker host and must run in CI or on an
  operator machine with Docker;
- no production load/soak test has proven thread and pool sizing under real traffic;
- no managed Postgres/Kafka/S3 failover has been validated.

## Service Dependency Matrix

- **A service without its database stays `healthy` for Docker:** its health holds only its own state. Requests that need the
  database get 500 `INTERNAL_ERROR`. The sign is the alert `PostgresDown`, not the state of the container.
- **Kafka** is needed by every service except the gateway, and no request waits for it: events to send stay in the outbox, and
  the consumers go on when it is back. An event that cannot be processed goes to its dead-letter topic.
- MinIO is needed by media-service alone: without it no photo can be sent or opened.

| Service | What fails without its database | Redis | Other services it asks, and what happens without an answer |
|---|---|---|---|
| gateway-service | the waiting list (`postgres-gateway`): its addresses answer 503 and its notices wait; the routes go on. The gateway starts without this database and looks for it every 30 seconds | requests pass without their limit; the waiting list refuses | auth-service (ended sessions) and user-service (state of the account): every signed-in request gets 503, at most 30 seconds later (cache) |
| auth-service | registration, sign-in and sessions | sign-in and the mails for a reset or a new link fail, because their limits cannot be checked | Resend for e-mail, with a time limit |
| user-service | profiles, favourites and Smart Return | not used | none |
| parking-service | the map, the search, sharing and claiming | the addresses found before are asked again (cache) | media-service for photos; user-service for favourites (300 ms and a circuit breaker, the ranking goes on without them); moderation-service for spots it holds (the clean-up of ended spots deletes nothing); the cities (the last data stays); the search of addresses, with a circuit breaker |
| media-service | sending and opening photos | not used | ClamAV: a new photo gets 503; parking-service, which photos are in use: the clean-up deletes nothing |
| gamification-service | points, levels and the ranking | not used | none |
| notification-service | the inbox and new notices | not used | user-service for the language (Turkish without it) and for Smart Return; parking-service for Smart Return; Expo for pushes (`PARKIO_PUSH_DELIVERY_PROVIDER=expo`; with `noop` every push is dropped without an error) |
| moderation-service | reports, appeals and the review queue | not used | parking-service, who shared the spot: a decision is refused with 503 `PARKING_UNAVAILABLE`, a report is taken unchecked |
| ai-validation-service | the check of new photos | not used | media-service for the photo and the AI provider (Claude in production) behind a circuit breaker: the photo waits for a moderator ([ai-vision-validation.md](../architecture/ai-vision-validation.md#circuit-breaker-and-recovery)) |
| analytics-service | the numbers in the admin panel | not used | none |

## Failure Matrix

| Failure | Expected behavior | Recovery signal | Residual risk |
|---|---|---|---|
| PostgreSQL dies | Its service answers 500 `INTERNAL_ERROR` and stays `healthy` for Docker; in-flight DB calls fail; outbox/inbox data remains durable up to last committed transaction | `PostgresDown` ends, requests of that service succeed again without a restart | no HA/PITR in local Compose; active requests fail |
| Kafka dies | Outbox rows remain unpublished. The first 15 minutes of an outage count no attempt; after that rows are dead-lettered when their attempts are used up (kept, and can be sent again); consumers stop receiving; startup does not fail because Kafka admin fail-fast is disabled | Kafka healthy, relays publish backlog, consumer lag drains | single broker means broker loss stalls async processing |
| Redis dies | the gateway lets requests pass without their limit; nobody can sign in, because the limit of sign-ins cannot be checked; who is signed in goes on | `RedisDown` ends, a sign-in works | without the limit the gateway is open to floods, so Redis is operationally treated as required |
| MinIO dies | media object operations fail fast; metadata DB transactions are not redesigned; uploads/access URL generation fail until storage returns | `MinIODown` ends, a photo opens | no replicated object store in Compose |
| Downstream microservice dies | gateway route to that service fails; protected account/session checks fail closed; async events remain durable via Kafka/outbox | service health returns, gateway routes succeed | no service mesh retry/circuit breaker on general gateway routes |
| DNS resolution fails | affected clients fail within configured connect/request timeout; no infinite wait | DNS restored and clients reconnect | Compose DNS is single runtime dependency |
| Network latency spikes | explicit HTTP/Kafka/Redis/JDBC/MinIO timeouts bound request waits; geocoding bulkhead/rate-limit avoids thread pile-up | latency metrics normalize; no queue growth | no full latency-injection test in local WSL |
| Kafka becomes slow | producer `delivery.timeout.ms`, `request.timeout.ms`, `max.block.ms`, and outbox relay send timeout bound publisher waits | outbox backlog stops growing and drains | high latency can still create backlog and DLTs |
| One consumer is blocked | DefaultErrorHandler retries briefly (about five minutes while the database is away), then DLT; manual ack prevents acknowledging failed processing | DLT depth visible; partition continues after poison message is routed | long-running business logic can still hold a listener thread until Kafka max poll interval |
| One relay crashes | Outbox rows remain unpublished; next relay run/container restart resumes from DB | relay metrics/backlog return to normal | no separate leader election; currently one container per service |
| Container restarts | Docker restart policy restarts apps; readiness gates dependents; graceful shutdown drains within 30s phase budget | container healthy and logs show clean startup | in-flight HTTP requests can fail during restart |
| Disk becomes full | Docker log rotation limits app container logs; node-exporter disk alerts fire | disk alert resolved; containers write normally | Postgres/Kafka/MinIO data volumes still require host capacity management |
| JVM OOM | `ExitOnOutOfMemoryError` exits; Docker restarts; memory alert should fire before sustained OOM | container restarts and readiness healthy | repeated OOM needs heap/thread/payload investigation |

## Retry Policy Review

| Channel | Current policy |
|---|---|
| HTTP gateway to downstream routes | no blanket retries; avoids retry storms on user requests |
| gateway user-status/session-epoch | bounded `WebClient.timeout`; fail closed with 503 on timeout/connection/non-2xx |
| parking geocoding provider | no retry; short timeout plus rate limiter, bulkhead, circuit breaker, fallback to application degradation |
| parking media-service client | short connect/read timeouts; no retry; caller receives fast failure |
| Resend email | no retry in request thread; bounded connect/read timeout; failures are logged/metriced and surfaced |
| Kafka producer | idempotent producer, `acks=all`, bounded request/delivery/max-block timeouts; outbox relay retries by polling persisted rows |
| Kafka consumer | manual ack; 2 retries 500 ms apart, or about five minutes of retries while the database is away, then DLT ([details](../architecture/kafka-transport.md#consumer-error-handling)) |
| Redis | bounded command timeout; no app-level retry loop; parking-service looks the address up again after 5 seconds, so it follows a container that came back with another one |
| JDBC/Hikari | bounded connection/validation timeout; no app-level retry loop |
| MinIO/S3 | bounded connect/read/write/call timeout; no app-level retry loop |
| ClamAV | bounded connect/read timeout; fail-closed |
| AI provider | one retry on a timeout, 429 or 5xx (`Retry-After` honoured up to 2 s); circuit breaker; a photo that still fails goes to a moderator |

## Timeout Review

Explicit timeouts now exist for:

- Hikari connection acquisition and validation;
- an answer of PostgreSQL to the gateway (`socketTimeout`, 30 s for one statement);
- Kafka producer request, delivery, and max-block waits;
- Kafka consumer request/default API/max poll/session/heartbeat windows;
- Redis command timeout;
- gateway user-status and session-epoch checks;
- parking geocoding HTTP client;
- parking media-service HTTP client;
- auth-service Resend HTTP client;
- media-service ClamAV scanner;
- media-service MinIO/S3-compatible SDK client.

The gateway waits 2 s for a connection and 30 s for an answer, 120 s on the media route
([gateway-timeout-governance.md](gateway-timeout-governance.md)).

## Circuit Breaker Review

Three calls have a Resilience4j breaker: the geocoding provider, the favourites lookup of
parking-service in user-service, and the AI provider of ai-validation-service. All three can fail
without stopping the request behind them.

Configuration of the geocoding breaker:

- count-based sliding window of 10 calls;
- minimum 5 calls;
- 50% failure threshold;
- 30s open-state wait;
- 2 half-open probes;
- bulkhead max concurrency default 4;
- rate limiter default 1 request/second.

No blanket `catch(Exception)` retry loop was added. Other dependencies are fail-fast
or durable-through-outbox rather than circuit-broken.

## Thread And Resource Review

- App containers have `pids_limit`.
- Hosted-beta overlay sets memory/CPU limits.
- JVM uses container-aware heap percentages, G1, capped metaspace, and exits on OOM.
- Hikari pools are explicitly capped.
- Scheduled jobs use fixed-delay polling with bounded batch sizes.
- Kafka listeners use manual ack and DLT routing.
- No `newCachedThreadPool` or unbounded custom executor was found in application code.

## Chaos drill: local or CI stack only

```bash
PARKIO_CHAOS_CONFIRM=local-or-ci ./scripts/chaos-compose-validation.sh \
  --env-file docker/.env.runtime-validation
```

The script validates recovery for:

- Kafka unavailable;
- Redis unavailable;
- PostgreSQL unavailable (`postgres-parking` representative DB);
- MinIO unavailable;
- gateway unavailable;
- notification-service unavailable;
- analytics-service unavailable.

It captures `docker compose ps`, health snapshots, compose config, and logs under
`chaos-validation-artifacts/`.

The same drill runs in GitHub Actions via `.github/workflows/chaos-validation.yml`
on demand, weekly, and for PRs that touch runtime-sensitive files.

## Recovery Procedures

| Incident | First response |
|---|---|
| service unhealthy | inspect `/actuator/health/readiness`, container logs, dependency health, and recent deploy diff |
| DB unavailable | restore DB container/managed DB first, then restart only affected service if it does not reconnect |
| Kafka unavailable | restore broker, watch outbox backlog and consumer lag drain; do not manually delete outbox rows |
| Redis unavailable | restore Redis; treat gateway limiting as degraded until Redis is healthy |
| MinIO unavailable | restore storage, then verify media upload/access-url paths; inspect failed upload logs |
| DLT depth > 0 | use DLQ/DLT redrive runbook; do not blindly replay poison records |
| outbox dead-letter > 0 | inspect reason and trace/event id; retry only after cause is fixed |
| JVM OOM | inspect heap, thread count, largest requests/payloads, and recent code/config changes before raising limits |
| disk full | stop noisy source, expand/prune disk, keep DB/Kafka/MinIO volume integrity first |

## Operational Limits

- Hosted-beta is a single-node runtime. It is acceptable for beta, not public
  production HA.
- Kafka replication factor defaults to `1` in local/hosted-beta.
- Postgres, Redis, Kafka, and MinIO are not managed HA services in Compose.
- Gateway protected traffic intentionally fails closed when account-status or
  session-epoch dependencies are unavailable.
- Real production should use managed Postgres, managed Kafka/Redpanda, managed
  Redis, and managed S3-compatible object storage.

## Known Failure Modes

- A stuck external provider can still consume request budget until its timeout
  fires; geocoding has a bulkhead, the gateway routes have only their response timeout.
- A Kafka outage of more than 15 minutes grows the outbox backlog and eventually dead-letters rows.
- A slow consumer can lag even though poison records route to DLT.
- Single-node disk exhaustion can affect every stateful service.
- Runtime validation and chaos validation require Docker; local WSL environments
  without Docker can only verify syntax/config, not live recovery.

## P2.2 Backlog

1. Tune the gateway response timeouts (30 s, media 120 s) with real latency data.
2. Add latency-injection chaos scenarios, not just container stop/start.
3. Add a soak/load profile that records pool utilization, GC, Kafka lag, and p95/p99.
4. Move stateful dependencies to managed HA services for public production.
5. Add service-specific Hikari sizing after load data rather than using one default.
6. Add bounded concurrency controls for expensive media upload paths.
7. Add backup/PITR drills against the target hosted-beta VPS or managed DB.
