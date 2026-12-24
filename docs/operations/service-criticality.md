# Service Criticality Classification

Bounded tier model derived from dependency analysis in
[`reliability-guide.md`](reliability-guide.md) and gateway routing in
`services/gateway-service/src/main/resources/application.yml`.

## Tiers

| Tier | Definition | Operational consequence |
|------|------------|-------------------------|
| **TIER_0** | Security / control-plane critical | Outage blocks authentication or edge ingress; fail-closed; PAGE on sustained unavailability |
| **TIER_1** | Core user journey critical | Primary product flows unavailable; PAGE when journey success ratio burns budget |
| **TIER_2** | Important but degradable | Reduced UX; core flows may continue with fallback or delay; TICKET |
| **TIER_3** | Asynchronous / non-blocking | Backlog grows; user-facing latency unaffected if isolated; TICKET or DASHBOARD_ONLY |
| **TIER_4** | Internal analytics / shadow | Metrics-only or advisory; must not affect readiness or user responses; DASHBOARD_ONLY |

## Service Assignments (repository-verified)

| Service | Port | Tier | Rationale |
|---------|------|------|-----------|
| `gateway-service` | 8080 | TIER_0 | Sole public ingress; JWT/session checks (`parkio.gateway.*` timeouts) |
| `auth-service` | 8081 | TIER_0 | Login, refresh, JWKS; hard PostgreSQL + Redis dependency |
| `parking-service` | 8083 | TIER_1 | Spot report, search, claim/verify; PostGIS hard dependency |
| `user-service` | 8082 | TIER_1 | Profile and account status consumed by gateway |
| `media-service` | 8084 | TIER_1 | Upload and read gate for the photo of a spot |
| `moderation-service` | 8087 | TIER_2 | Human review pipeline; async Kafka path |
| `ai-validation-service` | 8088 | TIER_2 | Automatic photo check; without its answer a new spot is not published and ends after 30 minutes |
| `gamification-service` | 8085 | TIER_2 | Points/reputation; async from parking events |
| `notification-service` | 8086 | TIER_3 | Push/inbox; parking session reminders best-effort |
| `analytics-service` | 8089 | TIER_4 | Admin analytics only |

## WP-05 Engine Isolation (parking-service)

All WP-05 engines are **TIER_4** operationally. Failure must not flip
`/actuator/health/readiness` or change user-visible search order, balances, or
publication.

| Engine | Kill switch | Default | Verification |
|--------|-------------|---------|--------------|
| Decision shadow | `parkio.parking.decision.shadow-enabled` | `false` | Metrics only |
| Decision authority | `parkio.parking.decision.authority.enabled` | `false` | Canary `0%` |
| Exposure shadow | `parkio.parking.exposure-shadow.enabled` | `false` | Request-path budget 25ms |
| Trust shadow job | `parkio.lifecycle.trust-shadow.enabled` | `true`* | Async; no user mutation |
| Reward shadow | `parkio.lifecycle.reward-shadow.enabled` | `false` | No settlement |
| Fraud shadow | `parkio.lifecycle.fraud-shadow.enabled` | `false` | Non-enforcing |
| Calibration | `parkio.lifecycle.calibration.enabled` | `false` | Advisory only |
| Outcome validation | `parkio.lifecycle.outcome-validation.enabled` | `true` | Ground-truth pipeline |

\* Trust shadow scheduler defaults **on** in `application.yml` but only appends shadow
ledger entries; it does not change user-visible trust scores. Disable via
`PARKIO_TRUST_SHADOW_ENABLED=false` if operational policy requires all shadow jobs off.

## Consequences by Tier

- **TIER_0–1**: There is one container of each service and no load balancer. A container that fails its
  check (`/actuator/health/readiness`) is only marked `unhealthy`; nothing replaces or restarts it.
- **TIER_2–3**: Service may be unhealthy without blocking gateway if route unused;
  dependent async consumers retry/DLT per `reliability-guide.md`.
- **TIER_4**: Prometheus/Grafana visibility only; no paging unless spillover to TIER_1
  (e.g. exposure shadow exceeding time budget on search path — guarded by default-off).

## Ownership

| Area | Default owner | Status |
|------|---------------|--------|
| Tier assignments | Platform / backend lead | DOCUMENTED |
| On-call rotation | — | PRODUCT/INFRA INPUT REQUIRED |
| Per-service SLO approval | Service owner | BASELINING |
