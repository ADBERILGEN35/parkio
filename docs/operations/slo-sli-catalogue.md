# SLO / SLI Catalogue

No universal platform SLO. Each SLI defines numerator, denominator, window, owner,
and **target status**. Do not treat PROPOSED targets as approved.

## Status Legend

| Status | Meaning |
|--------|---------|
| PROPOSED | Definition only; no paging |
| BASELINING | Measurement in progress |
| APPROVED | Error budget applies |
| BLOCKED | Missing metric or ownership |

---

## SLI: Gateway Availability (user-facing)

| Field | Value |
|-------|-------|
| Journey | All gateway-routed API calls |
| SLI | Successful request ratio |
| Numerator | `http_server_requests_seconds_count{service="gateway-service",status!~"5.."}` rate |
| Denominator | `http_server_requests_seconds_count{service="gateway-service"}` rate |
| Window | 30d rolling |
| Exclusions | Deliberate 401/403 from auth policy |
| Data source | Prometheus `job="parkio-services"` |
| Alerting | Burn rate when APPROVED |
| Owner | Platform |
| Target | 99.5% — **PROPOSED** |
| Zero denominator | `clamp_min(..., 1)` in recording rules |

Recording rule: `parkio:gateway:availability_ratio5m` in
`docker/prometheus/operational-readiness-recording-rules.yml`.

---

## SLI: Auth Login Success

| Field | Value |
|-------|-------|
| Journey | Log in (#2) |
| Numerator | auth 2xx on `/api/v1/auth/login` (via gateway labels) |
| Denominator | all login attempts |
| Window | 30d |
| Data source | `http_server_requests_seconds_count{service="auth-service",uri=~".*login.*"}` |
| Owner | Auth team |
| Target | 99.9% — **PROPOSED** |

---

## SLI: Nearby Search Latency

| Field | Value |
|-------|-------|
| Journey | Search nearby (#8) |
| SLI | p95 latency |
| Measurement | `http_server_requests_seconds_bucket{service="parking-service",uri=~".*nearby.*"}` |
| Window | 7d |
| Owner | Parking |
| Target p95 | 500ms — **BASELINING** (no production traffic proof) |

---

## SLI: Parking Mutation Success

| Field | Value |
|-------|-------|
| Journey | Claim/verify/report |
| Numerator | 2xx mutations |
| Denominator | all mutation requests |
| Data source | parking-service HTTP metrics |
| Owner | Parking |
| Target | 99% — **PROPOSED** |

---

## SLI: Outbox Durability

| Field | Value |
|-------|-------|
| SLI | Unpublished outbox age |
| Numerator | N/A (gauge) |
| Signal | `parkio_outbox_oldest_unpublished_age_seconds` |
| Threshold | >300s triggers existing **OutboxOldestUnpublishedTooOld** alert |
| Owner | Platform |
| Target | <60s p99 age — **PROPOSED** |
| Alert | PAGE via `docker/prometheus/alerts.yml` |

---

## SLI: Kafka Consumer Lag (critical consumers)

| Field | Value |
|-------|-------|
| SLI | Consumer lag seconds |
| Data source | kafka-exporter / consumer metrics |
| Owner | Platform |
| Target | **BASELINING** |
| Shadow consumers | Separate internal SLI — not user-facing budget |

---

## SLI: Shadow Engine Success (internal)

| Field | Value |
|-------|-------|
| Engines | trust, reward, fraud, calibration |
| Numerator | `*_success_total` per engine recording rules |
| Denominator | `*_received_total` or equivalent |
| Recording rules | `docker/prometheus/*-shadow-recording-rules.yml`, `continuous-calibration-recording-rules.yml` |
| Owner | Decision intelligence |
| Target | **NOT_APPLICABLE** for user budget |
| Alert | TICKET / dashboard only |

---

## SLI: Replay Mismatch Rate

| Field | Value |
|-------|-------|
| SLI | Replay mismatch ratio |
| Source | `parkio:continuous_calibration:replay_mismatch_rate5m`, decision/trust/fraud replay metrics |
| Owner | Decision intelligence |
| Target | **BASELINING** |
| Alert | TICKET — see [runbooks/replay-mismatch.md](runbooks/replay-mismatch.md) |

---

## SLI: Backup Freshness

| Field | Value |
|-------|-------|
| SLI | Time since last successful backup |
| Source | `parkio_backup_last_success` textfile metric |
| Owner | Infra |
| Target | <25h — **PROPOSED** (matches `BackupStale` / `BackupFailed` alerts) |
| Alert | PAGE when stale |

---

## Burn-Rate Alerts

Multi-window burn alerts are **BLOCKED** until at least one journey SLO is **APPROVED**.
Baselining panels live on Grafana dashboard `parkio-operational-readiness`.

See [`error-budget-policy.md`](error-budget-policy.md).
