# Hosted Beta Infrastructure Plan (RC2A)

> Plan of August 2026, kept as history. Today's state: [HOSTED-BETA-RUNBOOK.md](../../HOSTED-BETA-RUNBOOK.md),
> [backup-restore-readiness.md](backup-restore-readiness.md) and [security-boundaries.md](security-boundaries.md).

> **Status:** planning document — no VPS provisioned yet.  
> **Application baseline:** `v1.0.0-rc1` (release-candidate complete).  
> **Scope:** infrastructure, DNS, TLS, security, backups, monitoring, alerting, disaster recovery, and cost — **no application code or architecture changes**.

This plan is the pre-purchase blueprint for Parkio’s **single-VPS Docker Compose hosted beta**. It aligns with existing repo contracts:

| Source | What it governs |
|--------|-----------------|
| [`runtime-sizing.md`](./runtime-sizing.md) | Container `mem_limit` ceilings (~15.8 GB), recommended **8 vCPU / 24 GB** host |
| [`vps-hosted-beta-checklist.md`](./vps-hosted-beta-checklist.md) | Operator steps R6.1 |
| [`production-readiness.md`](../architecture/production-readiness.md) | Hosted beta **GO (conditional)**; public production **NO-GO** |
| [`backup-runbook.md`](./backup-runbook.md) / [`disaster-recovery-runbook.md`](./disaster-recovery-runbook.md) | RPO/RTO and restore paths |
| `docker/docker-compose.hosted-beta.yml` + `docker/caddy/Caddyfile` | TLS edge, private data plane |

---

## 1. Executive summary

| Decision | Recommendation |
|----------|----------------|
| **Topology** | One VPS, Docker Compose (base + apps + hosted-beta overlay), Caddy as sole public ingress |
| **Launch tier (≤50 invitees)** | **8 vCPU / 16 GB RAM / 250 GB NVMe** — minimum viable; upgrade path to 24 GB before widening beta |
| **Growth tier (~500 users)** | **8 vCPU / 24 GB RAM / 400 GB NVMe** — repo recommended all-in-one profile |
| **Stress tier (~2,000 users)** | **12–16 vCPU / 32–48 GB RAM / 500 GB–1 TB NVMe** — same topology, larger host; run k6 capacity proof before inviting |
| **Best price/performance** | **Contabo Cloud VPS 30** (EU) for specs/€; **OVH VPS-3** as balanced alternative; **Hetzner CCX33** if dedicated CPU and 32 GB headroom justify ~10× cost |
| **DNS zone** | `beta.<your-domain>` with `app`, `api`, `media` (+ optional private `grafana`) |
| **TLS** | Let’s Encrypt via Caddy (automatic ACME, HSTS, HTTP→HTTPS) |
| **Public ports** | **22** (SSH, ideally IP-restricted), **80**, **443** only |
| **Backups** | Nightly `backup-hosted-beta.sh`; optional encrypted offsite via `BACKUP_MC_DEST` |
| **Monitoring** | In-stack Prometheus + Grafana + Loki + Tempo + Alertmanager (loopback / SSH tunnel) |
| **Estimated monthly opex (500-user profile)** | **€25–45** (budget VPS + domain + modest offsite) to **€150+** (premium dedicated CPU) |

**Capacity caveat:** User-count tiers below are **planning estimates**. Repo benchmarks (`docs/operations/performance-capacity.md`) are harness-ready but not yet capacity-proven on production hardware. Validate with k6 + Prometheus before each invite wave.

---

## 2. Infrastructure architecture

### 2.1 Logical view

```mermaid
flowchart TB
  subgraph Internet
    Users[Web & mobile clients]
  end

  subgraph VPS["Single VPS — Docker Compose"]
    subgraph Edge["Public edge (Caddy :443/:80)"]
      APP_HOST["app.beta.example.com"]
      API_HOST["api.beta.example.com"]
      MEDIA_HOST["media.beta.example.com"]
    end

    subgraph App["Application plane (private)"]
      GW[gateway-service]
      SVC[9 Spring Boot services]
    end

    subgraph Data["Data plane (private)"]
      PG[(9× Postgres)]
      KF[Kafka KRaft]
      RD[Redis]
      MN[MinIO]
      CV[ClamAV]
    end

    subgraph Obs["Observability (private / SSH tunnel)"]
      PR[Prometheus]
      GF[Grafana]
      LO[Loki]
      TE[Tempo]
      AM[Alertmanager]
    end

    Users --> APP_HOST
    Users --> API_HOST
    Users --> MEDIA_HOST
    APP_HOST --> WEB[web SPA]
    API_HOST --> GW
    MEDIA_HOST --> MN
    GW --> SVC
    SVC --> PG
    SVC --> KF
    SVC --> RD
    SVC --> MN
    PR --> SVC
    GF --> PR
    GF --> LO
    GF --> TE
    PR --> AM
  end

  subgraph External["External SaaS"]
    LE[Let's Encrypt ACME]
    RS[Resend email]
    EX[Expo push]
    SL[Slack webhook]
    OS[(Offsite backup S3)]
  end

  Edge --> LE
  SVC --> RS
  SVC --> EX
  AM --> SL
  VPS --> OS
```

### 2.2 Deployment diagram (physical)

```mermaid
flowchart LR
  subgraph DNS
    A1[A app → VPS IP]
    A2[A api → VPS IP]
    A3[A media → VPS IP]
  end

  subgraph VPS["Ubuntu 22.04/24.04 LTS"]
    UFW[ufw: 22,80,443]
    DK[Docker Engine 25+]
    subgraph Compose["docker compose overlays"]
      C1[docker-compose.yml]
      C2[docker-compose.apps.yml]
      C3[docker-compose.hosted-beta.yml]
    end
    CRON[cron: backup 03:30]
    VOL[(Docker volumes: PG, MinIO, Kafka, Caddy certs)]
  end

  DNS --> UFW
  UFW --> DK
  DK --> Compose
  CRON --> VOL
```

### 2.3 What stays private

Per `docker-compose.hosted-beta.yml`, **no** Postgres, Redis, Kafka, MinIO, Prometheus, or Grafana ports are published to the host. Only Caddy binds **80/443**. Operators reach observability via **SSH tunnel** (documented in `vps-hosted-beta-checklist.md`).

---

## 3. VPS sizing by user tier

Sizing is derived from [`runtime-sizing.md`](./runtime-sizing.md): **~15.8 GB** sum of container `mem_limit` ceilings, steady-state ~50% of ceilings at low traffic, plus OS + page cache headroom.

| Tier | Target users | vCPU | RAM | SSD | Rationale |
|------|--------------|------|-----|-----|-----------|
| **Invite / pilot** | ≤50 | **8** | **16 GB** | **250 GB** | Minimum all-in-one; tight on memory ceilings — acceptable for closed invite with low concurrency. Monitor `HostMemoryPressure`, JVM heap alerts. Plan upgrade before 100 users. |
| **Hosted beta (recommended)** | ~500 | **8** | **24 GB** | **400 GB** | Matches repo recommendation: ceilings ≈66% of RAM, headroom for ClamAV (~1.5 GB), Kafka page cache, observability on-box. |
| **High beta / pre-prod** | ~2,000 | **12–16** | **32–48 GB** | **500 GB–1 TB** | Sustained read/write, media growth, Postgres/MinIO disk. Prefer **dedicated vCPU** if CPU throttling appears. Still single-host — not public-production HA. |

### 3.1 Disk growth planning

| Consumer | Growth driver | Planning allowance (500 users / 12 mo) |
|----------|---------------|------------------------------------------|
| Postgres ×9 | Spots, users, notifications, analytics | 20–80 GB |
| MinIO | Spot photos | 50–200 GB |
| Kafka | 7-day retention cap | ≤10 GB |
| Prometheus/Loki/Tempo | Retention caps (15d / 7d / 48h) | 10–30 GB |
| Docker images + logs | Deploy cadence | 20–40 GB |
| Backups local (`BACKUP_DIR`) | 14-day retention | 50–150 GB |

**Rule:** Keep ≥20% free disk; alert on `HostDiskSpaceLow` / `HostDiskWillFillSoon` (already in `docker/prometheus/alerts.yml`).

### 3.2 Optional split (not required for launch)

| Profile | App VPS | Obs VPS | When |
|---------|---------|---------|------|
| All-in-one | 8 vCPU / 24 GB | — | Default; simplest ops |
| Split observability | 8 vCPU / 16 GB | 2 vCPU / 4 GB | Cost-optimize RAM on app host; tunnel Grafana to obs box |

Architecture unchanged — only host placement of observability containers.

---

## 4. Provider comparison

Compared plans closest to **hosted-beta recommended: 8 vCPU / 24 GB RAM / ≥200 GB NVMe**, EU region, **July 2026** list pricing (excl. VAT; verify before purchase).

| Provider | Closest plan | vCPU | RAM | Storage | Transfer | ~Monthly | Pros | Cons |
|----------|--------------|------|-----|---------|----------|----------|------|------|
| **Contabo** | Cloud VPS 30 | 8 shared | 24 GB | 200 GB NVMe | Unlimited* | **€14** | Best specs/€; 24 GB exact match | Shared CPU; support/variance reports; 600 Mbps port |
| **OVH** | VPS-3 (2026) / VPS-4 (2027) | 8 | 24 GB | 200 GB NVMe | Unlimited* | **€20–24** | Strong EU presence; daily backup option; predictable | Slightly higher than Contabo; plan naming in transition |
| **Hetzner** | CPX41 (16 GB) or CCX33 (32 GB) | 8 | 16 / 32 GB | 240 GB | 4–20 TB | **€47–139** | Excellent network; EU datacenters; DDoS | **No 24 GB SKU**; post–Jun 2026 cloud price increases; CPX41 tight on RAM |
| **DigitalOcean** | Premium AMD 16 GB / 8 vCPU | 8 | 16 GB | 320 GB | 6 TB | **$96** | Mature API; snapshots; docs | Expensive vs EU budget hosts; 16 GB below 24 GB target |
| **DigitalOcean** | Memory-Optimized 32 GB / 4 vCPU | 4 | 32 GB | 100 GB | 6 TB | **$168** | RAM-heavy | Fewer vCPUs than target |
| **AWS Lightsail** | 2Xlarge-32GB | 8 | 32 GB | 640 GB | 7 TB | **$164** | AWS ecosystem; simple bundles | Cost; 32 GB overkill for launch; egress economics at scale |

\*“Unlimited” / large transfer allowances — confirm fair-use and port speed per provider.

### 4.1 Hetzner note (June 2026 pricing)

Hetzner raised Cloud prices substantially in June 2026 (CPX/CCX roughly 2–2.7× in DE/FI). **CCX33** (8 dedicated vCPU, 32 GB) at ~**€138/mo** is the comfortable Hetzner match for the 24 GB+ profile; **CPX41** (8 vCPU, 16 GB) at ~**€47/mo** fits the ≤50-user minimum only.

---

## 5. Provider recommendation

### Primary: **Contabo Cloud VPS 30** (price/performance)

- Exact **8 vCPU / 24 GB / 200 GB** alignment with [`runtime-sizing.md`](./runtime-sizing.md) recommendation.
- ~**€14/mo** leaves budget for offsite backups, domain, and email/push overages.
- **Trade-off:** shared vCPU — acceptable for closed beta; run k6 before opening to 500+ users. If CPU steal time or p95 latency degrades, step up to OVH or Hetzner dedicated.

### Alternative: **OVH VPS-3 / VPS-4**

- ~**€20–24/mo** for the same shape with stronger operational reputation and EU compliance story.
- Choose when Contabo variance is unacceptable and Hetzner cost is too high.

### Premium: **Hetzner CCX33**

- When budget allows **~€138/mo** and you want **dedicated vCPU + 32 GB** for 2,000-user headroom without redesign.

### Not recommended for hosted beta (cost)

- **DigitalOcean** and **AWS Lightsail** at 8 vCPU / 24–32 GB tiers are **5–10×** Contabo/OVH for the same single-host Compose workload. Consider only if the team is already standardized on AWS/DO tooling.

---

## 6. DNS design

### 6.1 Recommended hostname convention

Use a dedicated beta zone, e.g. `beta.parkio.dev` (replace with your registered domain):

| Purpose | Env variable | Example FQDN | Record |
|---------|--------------|--------------|--------|
| SPA (web) | `PARKIO_WEB_DOMAIN` | `app.beta.parkio.dev` | A (+ AAAA if IPv6) → VPS public IP |
| API (gateway) | `PARKIO_DOMAIN` | `api.beta.parkio.dev` | A (+ AAAA) → VPS public IP |
| Media (presigned GETs) | `PARKIO_MEDIA_DOMAIN` | `media.beta.parkio.dev` | A (+ AAAA) → VPS public IP |
| Monitoring (optional) | — | `grafana.beta.parkio.dev` | **Do not publish publicly** by default; use SSH tunnel |

All three **production** hostnames must resolve to the **same VPS IP** — Caddy routes by SNI/Host header.

### 6.2 Related configuration (must match DNS)

| Setting | Must equal |
|---------|------------|
| `PARKIO_CORS_ALLOWED_ORIGINS` | `https://app.beta.parkio.dev` |
| `VITE_API_BASE_URL` (build-time) | `https://api.beta.parkio.dev/api/v1` |
| `PARKIO_MEDIA_STORAGE_PUBLIC_ENDPOINT` | `https://media.beta.parkio.dev` (exact host) |
| `PARKIO_ACME_EMAIL` | Valid mailbox for Let's Encrypt expiry notices |

### 6.3 TTL and cutover

- **Before first deploy:** TTL **300s** (5 min) on A/AAAA records for faster rollback.
- **After stable launch:** TTL **3600s** (1 h) is fine.
- **No CNAME** at zone apex if apex must point to VPS — use A/AAAA at apex or delegate only subdomains.

### 6.4 Optional monitoring DNS

If you later expose Grafana behind Caddy with IP allow-list or SSO:

- `grafana.beta.parkio.dev` → same VPS, Caddy route with `remote_ip` matcher or VPN-only.
- Default hosted-beta posture: **no public DNS** for Grafana; operators use `ssh -L 3000:127.0.0.1:3000`.

---

## 7. TLS / HTTPS design

Implemented by **Caddy** (`docker/caddy/Caddyfile`) — no change required at infrastructure planning layer.

| Aspect | Design |
|--------|--------|
| **Certificate authority** | Let's Encrypt (ACME HTTP-01 or TLS-ALPN via Caddy) |
| **Certificate storage** | Docker volume `caddy-data` (persist across redeploys) |
| **Renewal** | Automatic; monitor cert expiry externally (optional Uptime Kuma / Hetrix) |
| **HTTP** | Redirect to HTTPS |
| **HSTS** | `max-age=31536000; includeSubDomains` on app and API hosts |
| **Upload limit** | `PARKIO_MAX_UPLOAD_SIZE` (default 25 MB) at Caddy |
| **Staging test** | Uncomment ACME staging CA in Caddyfile for dry-runs |

**Pre-deploy gate:** ports **80** and **443** reachable from the internet; all three FQDNs resolve to the VPS; then Caddy obtains certs on first `up`.

---

## 8. Firewall rules

### 8.1 Host firewall (`ufw`)

```bash
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow OpenSSH    # restrict source IPs when possible
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw enable
```

| Direction | Port | Source | Action |
|-----------|------|--------|--------|
| Inbound | 22/tcp | Operator IPs / bastion | ALLOW |
| Inbound | 80/tcp | 0.0.0.0/0 | ALLOW |
| Inbound | 443/tcp | 0.0.0.0/0 | ALLOW |
| Inbound | * | * | **DENY** (default) |

### 8.2 Docker / application boundary

- **Published ports:** Caddy only (hosted-beta overlay).
- **Gateway auth:** direct service access returns `401 GATEWAY_AUTH_REQUIRED` (`security-boundaries.md`).
- **Kafka:** plaintext on private Docker network — acceptable for closed beta only; not zero-trust.

### 8.3 SSH hardening (operator)

- Key-based auth; disable password login.
- Optional: non-default SSH port (update `ufw` accordingly).
- `fail2ban` recommended.

---

## 9. Backup strategy

Per [`backup-runbook.md`](./backup-runbook.md).

| Item | Method | Schedule | Retention |
|------|--------|----------|-----------|
| Postgres (9 DBs) | `pg_dump` via `backup-databases.sh` | Daily 03:30 cron | `BACKUP_RETENTION_DAYS` (default 14) |
| MinIO media | `mc mirror` via `backup-minio.sh` | Same orchestrator | Same |
| Manifest | `backup-artifacts/backup-*.json` | Per run | Gitignored on host; copy offsite |
| Encryption | `BACKUP_ENCRYPT_PASSPHRASE` | Optional AES-256 | Operator-held passphrase |
| Offsite | `BACKUP_MC_DEST` (S3-compatible) | After local success | 30–90 days lifecycle policy |

**RPO:** ~24 h (nightly). **Not PITR** — documented beta limitation.

**Verification:** weekly CI `restore-drill.sh`; monthly manual `verify-backup.sh` on production dumps.

---

## 10. Monitoring stack

In-stack components (already in Compose):

| Component | Role | Operator access |
|-----------|------|-----------------|
| **Prometheus** | Metrics scrape 15s; 15-day TSDB | SSH tunnel `:9090` |
| **Grafana** | Dashboards (“Parkio — Hosted Beta Overview”) | SSH tunnel `:3000` |
| **Loki** + **Promtail** | Container logs, 168h retention | Via Grafana |
| **Tempo** | Traces, 48h retention | Via Grafana |
| **Alertmanager** | Route to Slack webhook | SSH tunnel `:9093` |
| **node-exporter** | Host CPU, memory, disk, inodes | Prometheus only |
| **kafka-exporter** | Broker / lag metrics | Prometheus only |

Custom application metrics catalogue: [`observability-metrics.md`](../architecture/observability-metrics.md).

---

## 11. Alerting design

| Layer | Mechanism |
|-------|-----------|
| **Rules** | `docker/prometheus/alerts.yml` (ServiceDown, GatewayHigh5xxRate, OutboxDeadlettered, BackupFailedOrStale, HostDiskSpaceLow, KafkaConsumerLagSustained, …) |
| **Routing** | Alertmanager → Slack via `PARKIO_ALERT_SLACK_WEBHOOK_URL` |
| **Silent mode** | `PARKIO_PREFLIGHT_ALLOW_NO_ALERT_WEBHOOK=1` only for initial bring-up (WARN in preflight) |
| **Response** | [`alert-response-runbook.md`](./alert-response-runbook.md) |

### 11.1 Recommended alert priorities for beta

| Priority | Alerts | Response |
|----------|--------|----------|
| P1 | GatewayDown, CoreServiceDown, BackupFailedOrStale, HostDiskSpaceCritical | Page operator; restore within 1–2 h |
| P2 | GatewayHigh5xxRate, OutboxDeadlettered, KafkaConsumerLagSustained, MinIODown | Investigate within 4 h |
| P3 | GatewayHighLatencyP95, HighJvmMemoryUsage, HostDiskWillFillSoon | Tune / plan capacity |

### 11.2 External synthetic checks (optional, ~€0)

- Hetrix / UptimeRobot: HTTPS GET `https://api.<domain>/actuator/health` every 5 min.
- Certificate expiry check on all three public hostnames.

---

## 12. Disaster recovery

Per [`disaster-recovery-runbook.md`](./disaster-recovery-runbook.md).

| Scenario | RTO target | Procedure |
|----------|------------|-----------|
| Bad deploy | 30–60 min | `rollback-hosted-beta.sh` |
| Single DB corruption | 1–2 h | `restore-database.sh` |
| Full VPS loss | 2–4 h | New VPS → restore `.env` from secrets manager → `restore-hosted-beta.sh` from offsite |
| Region/provider failure | 4–8 h | Provision new VPS in alternate region; restore backups; update DNS |

**RPO:** last successful nightly backup (~24 h). Kafka topics are not backed up, and nothing sends a published event again: what no consumer had read yet is lost with the broker's volume.

**Secrets:** `docker/.env` is **not** in backups — store in password manager / vault separately.

---

## 13. Monthly operating cost estimate

Assumptions: **500-user profile**, EU VPS, single host, modest media growth.

| Line item | Budget (Contabo) | Balanced (OVH) | Premium (Hetzner CCX33) |
|-----------|------------------|----------------|-------------------------|
| VPS (8 vCPU / 24 GB) | €14 | €20 | €138 |
| IPv4 (if extra) | €0–1 | €0 | €0.50 |
| Domain (`beta.*`) | €1–2 | €1–2 | €1–2 |
| Offsite backup (50–100 GB S3-compatible) | €3–8 | €3–8 | €3–8 |
| Resend email | €0–20 | €0–20 | €0–20 |
| Expo push | €0 | €0 | €0 |
| Slack | €0 | €0 | €0 |
| External uptime monitor | €0 | €0 | €0 |
| **Estimated total** | **€18–45 / mo** | **€24–50 / mo** | **€142–170 / mo** |

**One-time / amortized:** VPS setup (€0), operator time for first deploy (~4–8 h).

**Not included:** MapTiler API, Apple/Google developer fees, on-call compensation, or managed DB (not used in hosted beta).

### 13.1 Cost by user tier (VPS only)

| Users | Recommended VPS | Contabo plan | OVH plan | Hetzner plan |
|-------|-----------------|--------------|----------|--------------|
| 50 | 8 vCPU / 16 GB | VPS 20 ~€7 | VPS-2 ~€10 | CPX41 ~€47 |
| 500 | 8 vCPU / 24 GB | VPS 30 ~€14 | VPS-3 ~€20 | CCX33 ~€138 (32 GB) |
| 2,000 | 12–16 vCPU / 32–48 GB | VPS 40–50 ~€25–37 | VPS-6 / larger ~€73+ | CCX43+ ~€276+ |

---

## 14. Cost analysis summary

| Criterion | Winner |
|-----------|--------|
| Lowest €/GB RAM | Contabo |
| Best balance price + EU reputation | OVH |
| Best network + dedicated CPU | Hetzner CCX (at premium) |
| Best AWS integration | Lightsail (not cost-effective here) |
| Best developer UX / API | DigitalOcean (not cost-effective here) |

**Decision:** Start **Contabo VPS 30** or **OVH VPS-3** for first hosted beta; keep **Hetzner CCX33** as documented upgrade path when k6 or production metrics justify dedicated CPU and 32 GB.

---

## 15. VPS checklist

Use before and after provisioning.

- [ ] Ubuntu **22.04 or 24.04 LTS** selected
- [ ] **Static public IPv4** assigned (IPv6 optional)
- [ ] vCPU/RAM/SSD match selected tier (§3)
- [ ] Datacenter region: **EU** (latency to primary users; GDPR alignment)
- [ ] NTP enabled (`timedatectl`)
- [ ] Unattended security updates configured
- [ ] SSH key installed; password auth disabled
- [ ] `ufw` rules applied (§8)
- [ ] Docker Engine **25+** and Compose **v2.24.4+**
- [ ] `jq`, `git`, `curl` installed (deploy script dependencies)
- [ ] `/opt/parkio` clone at `v1.0.0-rc1` (or current release tag)
- [ ] `docker/.env` from `.env.hosted-beta.example`, `chmod 600`
- [ ] `PARKIO_ENVIRONMENT=hosted-beta` confirmed
- [ ] Preflight PASS: `./scripts/preflight-hosted-beta.sh`
- [ ] Deploy: `./scripts/deploy-hosted-beta.sh`
- [ ] Smoke PASS: `./scripts/smoke-hosted-beta.sh`
- [ ] Backup cron installed (§9)
- [ ] Slack webhook tested (fire drill alert)
- [ ] Document VPS provider, plan, IP, and SSH access in operator runbook (not in git)

---

## 16. DNS checklist

- [ ] Domain registered; DNS hosted (Cloudflare, registrar, or Route53)
- [ ] `app.beta.<domain>` A → VPS IP (AAAA if using IPv6)
- [ ] `api.beta.<domain>` A → VPS IP
- [ ] `media.beta.<domain>` A → VPS IP
- [ ] TTL lowered (300s) before first TLS bring-up
- [ ] `dig +short app/api/media` returns correct IP from public resolver
- [ ] `PARKIO_WEB_DOMAIN`, `PARKIO_DOMAIN`, `PARKIO_MEDIA_DOMAIN` match DNS exactly
- [ ] `PARKIO_CORS_ALLOWED_ORIGINS=https://app.beta.<domain>`
- [ ] `VITE_API_BASE_URL=https://api.beta.<domain>/api/v1`
- [ ] `PARKIO_MEDIA_STORAGE_PUBLIC_ENDPOINT=https://media.beta.<domain>`
- [ ] `PARKIO_ACME_EMAIL` set to monitored mailbox
- [ ] Optional: CAA records allowing Let's Encrypt (`issue "letsencrypt.org"`)
- [ ] **No** public DNS for Postgres, Redis, Kafka, Grafana

---

## 17. Security checklist

- [ ] All `CHANGE_ME` secrets replaced; preflight **0 FAIL**
- [ ] `PARKIO_OPENAPI_ENABLED=false` on hosted beta
- [ ] `PARKIO_JWT_PRIVATE_KEY_PEM` and `PARKIO_GATEWAY_INTERNAL_SECRET` from CSPRNG
- [ ] Nine distinct DB passwords + Redis + MinIO + Kafka cluster ID
- [ ] `.env` not committed; copy in secrets manager
- [ ] Caddy TLS active on all three public hosts; HSTS present
- [ ] Only ports 22/80/443 open on host firewall
- [ ] Direct service port probe from internet **fails**
- [ ] Gateway path traversal returns 400 (`verify-security-boundaries.sh`)
- [ ] Rate limiting active (Redis-backed at gateway)
- [ ] ClamAV scanning enabled for uploads
- [ ] Backup encryption passphrase stored separately from VPS
- [ ] Offsite backup bucket: private ACL, lifecycle policy, separate credentials
- [ ] Grafana admin password rotated from default
- [ ] Mobile/web builds use production API URLs (no localhost fallback)

---

## 18. Launch checklist

### 18.1 Pre-purchase (this document)

- [ ] User tier and VPS size selected (§3)
- [ ] Provider account created (§5)
- [ ] Domain and beta subdomain strategy agreed (§6)
- [ ] Offsite backup target chosen (S3-compatible)
- [ ] Resend + Expo credentials obtained
- [ ] Slack alert channel created

### 18.2 Provision & configure

- [ ] VPS provisioned; DNS propagated (§16)
- [ ] VPS checklist complete (§15)
- [ ] TLS certificates issued (Caddy healthy)
- [ ] `curl https://api.<domain>/actuator/health` → `UP`
- [ ] `curl https://api.<domain>/api/v1/auth/.well-known/jwks.json` → `keys` array
- [ ] Web SPA loads at `https://app.<domain>`
- [ ] Presigned media URL works on `https://media.<domain>`

### 18.3 Operational readiness

- [ ] First backup succeeded; manifest in `backup-artifacts/`
- [ ] `BackupFailedOrStale` alert **not** firing
- [ ] Test alert delivered to Slack
- [ ] Restore drill executed on staging or CI within last 7 days
- [ ] Rollback script dry-run documented
- [ ] Operator runbooks bookmarked: deploy, backup, DR, alerts
- [ ] k6 smoke/light benchmark recorded for baseline (optional but recommended)

### 18.4 Go / no-go

| Gate | Required |
|------|----------|
| Preflight 48/48 (or current count) PASS | Yes |
| Smoke script PASS | Yes |
| TLS on all public hosts | Yes |
| Backups scheduled + verified | Yes |
| Alerting to Slack | Yes (or documented waiver) |
| RC2 deployment report updated with evidence | Yes |

---

## 19. Post-launch operations

| Cadence | Action |
|---------|--------|
| Daily | Glance Slack alerts; check backup log |
| Weekly | Review Grafana hosted-beta dashboard; disk usage |
| Monthly | Restore drill; review `KNOWN-ISSUES`; capacity vs invite list |
| Per release | Preflight → deploy → smoke → update `deploy-artifacts` manifest |

**Upgrade triggers:** sustained p95 > SLO, `HostMemoryPressure`, disk <20% free, or invite list crossing next tier in §3.

---

## 20. References

| Document | Path |
|----------|------|
| Runtime sizing | `docs/operations/runtime-sizing.md` |
| VPS checklist | `docs/operations/vps-hosted-beta-checklist.md` |
| Deploy runbook | `docs/beta/deploy-runbook.md` |
| Env template | `docker/.env.hosted-beta.example` |
| Caddy TLS | `docker/caddy/Caddyfile` |
| Production readiness | `docs/architecture/production-readiness.md` |
| Certification | `docs/certification/FINAL-PRODUCTION-CERTIFICATION.md` |
| RC2 deployment report | `docs/releases/RC2-HOSTED-BETA-DEPLOYMENT-REPORT.md` |

---

## Document control

| Field | Value |
|-------|-------|
| Sprint | RC2A — Hosted Beta Infrastructure Planning |
| Version | 1.0 |
| Date | 2026-07-07 |
| Next review | After VPS provision + first successful deploy (RC2) |
