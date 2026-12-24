# Critical User Journeys

Repository-backed journey map. Entry points reference gateway routes in
`services/gateway-service/src/main/resources/application.yml`.

## Journey Summary

| # | Journey | Entry | Tier | Primary services |
|---|---------|-------|------|------------------|
| 1 | Register | `POST /api/v1/auth/register` | TIER_0 | gateway → auth |
| 2 | Log in | `POST /api/v1/auth/login` | TIER_0 | gateway → auth |
| 3 | Refresh session | `POST /api/v1/auth/refresh-token` | TIER_0 | gateway → auth (cookie/bearer) |
| 4 | Log out | `POST /api/v1/auth/logout` | TIER_0 | gateway → auth |
| 5 | Submit parking report | `POST /api/v1/parking/spots` | TIER_1 | gateway → parking |
| 6 | Upload parking media | `POST /api/v1/media/upload` (multipart) | TIER_1 | gateway → media → MinIO |
| 7 | Validate parking report | Kafka + schedulers | TIER_2 | moderation, ai-validation, parking consumers |
| 8 | Search nearby parking | `GET /api/v1/parking/spots/nearby` | TIER_1 | gateway → parking (PostGIS) |
| 9 | Claim candidate | `POST /api/v1/parking/spots/{id}/claim` | TIER_1 | gateway → parking |
| 10 | Verify, also as taken | `POST /api/v1/parking/spots/{id}/verify` (`FILLED`) | TIER_1 | gateway → parking |
| 11 | View contribution/reward | `GET /api/v1/gamification/**` | TIER_2 | gateway → gamification |
| 12 | Admin moderation | `POST /api/v1/moderation/**`, `/api/v1/admin/**` | TIER_2 | gateway → moderation/auth |
| 13 | Shadow/calibration (internal) | Schedulers in parking-service | TIER_4 | parking only |

## Journey Detail Template (example: Nearby Search)

| Dimension | Detail |
|-----------|--------|
| Entry | `GET /api/v1/parking/spots/nearby` via gateway route `parking-service` |
| Sync deps | parking-service PostgreSQL/PostGIS; optional geocoding (Resilience4j `geocoding` instance) |
| Async deps | None on read path |
| Redis | Geocoding cache (best-effort miss on outage) |
| Kafka | None on read path |
| Auth | Gateway JWT + `X-Gateway-Auth` to parking |
| Idempotency | Read-only |
| Timeout budget | Gateway default Netty; geocoding `read-timeout: 3s` (`parkio.geocoding.provider.read-timeout`) |
| Success | 200 + spot list within `parkio.parking.search.max-result-limit` (50) |
| Degraded | Geocoding failure → no suggestions except car parks of the cities by name; DB down → 500 `INTERNAL_ERROR`, the container stays `healthy` |
| Exposure shadow | Default **off**; when on, max `time-budget-millis: 25` — must not change order |
| Observability | `http_server_requests_seconds_*{service="parking-service"}`, PostGIS pool metrics |
| Rollback | Code/config rollback; no schema change on read path |
| Data loss | None (read) |

## Journey: Submit Parking Report

| Dimension | Detail |
|-----------|--------|
| Entry | `POST /api/v1/parking/spots` |
| Sync deps | parking DB transaction; may call media readiness |
| Async deps | Outbox → `parkio.parking.spot`; moderation/AI Kafka consumers |
| Idempotency | `parkio.idempotency.ttl` (24h default) on mutating endpoints |
| Success | Spot persisted PENDING; events queued |
| Failure | 4xx validation; 5xx on DB outage |
| WP-05 | Decision shadow optional post-AI; authority default off |

## Internal WP-05 Jobs (operational effect)

| Job | User impact when failing | Isolation |
|-----|--------------------------|-----------|
| Outcome validation | Delayed ground-truth; no user block | TIER_4 |
| Trust shadow | None (ledger only) | TIER_4 |
| Reward shadow | None (pending ledger) | TIER_4 |
| Fraud shadow | None (non-enforcing) | TIER_4 |
| Calibration | None (advisory reports) | TIER_4 |
| Exposure shadow | None when off; latency cap when on | Request-path guarded |

## Verification Status

| Journey | E2E automated | Integration | Manual smoke |
|---------|---------------|-------------|--------------|
| Auth | PARTIAL | auth-service tests | `scripts/smoke-hosted-beta.sh --no-account`, then a sign-in in the app |
| Parking CRUD/search | PARTIAL | `ParkingPostgisIntegrationTest` | runtime-validation CI |
| Media upload | PARTIAL | media-service tests | device smoke docs |
| Full chain | TESTED_LOCALLY_ONLY | Testcontainers | hosted-beta checklist |

See [`slo-sli-catalogue.md`](slo-sli-catalogue.md) for journey-level SLIs.
