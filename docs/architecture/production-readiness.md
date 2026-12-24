# Parkio — Production Deployment Readiness Plan

> Kept as history: the plan of August 2026. Today: [HOSTED-BETA-RUNBOOK.md](../../HOSTED-BETA-RUNBOOK.md),
> [backup-restore-readiness.md](../operations/backup-restore-readiness.md) and [security-boundaries.md](../operations/security-boundaries.md).
> Two parts still describe the running system: [Auth token storage](#auth-token-storage) up to
> [Auth password reset](#auth-password-reset), and [Smart Return](#116-smart-return-privacy-note).

> **Status:** planning document. Describes what is required to move Parkio from
> local Docker beta to a hosted deployment. No cloud resources are provisioned by
> this document — it is a proposal. It does not change application business logic
> or public APIs.

> **PROD-READINESS-03 (2026-08-17):** CONTROLLED FIRST PRODUCTION INVITE =
> **CONDITIONAL GO**. BROAD PUBLIC PRODUCTION = **NO-GO**. Parkio is **not** safe
> to invite real users today. Full matrix and P0 list:
> `deploy-artifacts/prod-readiness-03/FINAL-GO-NO-GO.md` (gitignored). Do **not**
> treat hosted-beta as production proof. `PROD-DEPLOY-01A` was separately
> authorized on 2026-08-17 and provisioned the dark invite foundation; it did
> not authorize DNS switching, data migration, user traffic, or invitations.

## Executive verdict

| Question | Answer |
|----------|--------|
| **GO / NO-GO for hosted (closed/invite) beta** | **GO — conditional** on the *hosted-beta blockers* below. Hosted-beta is **not** first production invite. |
| **GO / NO-GO for controlled first production invite** | **CONDITIONAL GO** (PROD-READINESS-03). Close invite P0s (managed DB, secrets, Alertmanager runtime, backup cron, deploy/cutover path, erasure ON, gateway exposure proof) before PROD-DEPLOY-01. |
| **GO / NO-GO for public production** | **NO-GO** until the *public-production blockers* are closed (zone-redundant HA, Kafka RF≥3, secrets manager + rotation, CD with rollback, alerting always-on, load/security testing, private networking proven). |
| **Recommended deployment path** | **Phase 1 (hosted beta):** Docker Compose on a single right-sized VPS, gateway behind a TLS reverse proxy. **Phase 2 (invite production):** managed Postgres (PITR + PostGIS; HA deferred with accepted risk) + production secrets + Alertmanager Slack + backup cron — only after PROD-DEPLOY-01 entry criteria. **Phase 3 (public prod):** managed container platform + **ZR HA Postgres** + **managed Kafka/Redpanda (RF≥3)** + **managed S3-compatible storage**. **Defer Kubernetes** until team/scale justify it (see §2). |

### What is already strong (do not redo)

The codebase is unusually deployment-aware for its stage:

- **Externalized config + fail-closed secrets.** No production defaults for the JWT
  private key or the gateway internal secret — services refuse to start without them
  (`PARKIO_JWT_PRIVATE_KEY_PEM`, `PARKIO_GATEWAY_INTERNAL_SECRET`).
- **Database-per-service**, schema owned by **Flyway**, Hibernate `ddl-auto: validate`,
  `open-in-view: false`.
- **Kafka reliability**: `acks=all`, idempotent producer, manual ack, `ErrorHandlingDeserializer`,
  per-service **DLT topics**, transactional **outbox/inbox** with **DLQ / poison-row dead-lettering**,
  and **replication factor externalized** (`parkio.kafka.replication-factor`, default 1).
- **Edge security**: gateway-only ingress, Redis-backed per-tier **rate limiting**, **CORS allow-list**
  (empty default = deny), **RS256 + JWKS** validation, live **account-status** check (fail-closed 503),
  **session-epoch access-token revocation** (fail-closed 503), `X-Gateway-Auth` internal secret backstop.
- **Frontend hosted-beta safety**: browser config is validated centrally, production-like
  builds do not fall back to localhost, the SPA has a global React error boundary with
  one-shot lazy chunk reload recovery, and client-side error reporting is provider-agnostic
  with sensitive token/password/API-key redaction. The hosted web app now also has an
  installable PWA manifest, a minimal app-shell service worker, an accessible offline
  banner, and a real 404 page; the service worker is explicitly network-only for
  API/auth/token-bearing requests and does not cache map tiles or authenticated data.
- **Actuator locked down** to `health,info,prometheus` only; Prometheus + Grafana provisioned;
  documented metric catalogue (`observability-metrics.md`).
- **Shared infrastructure extracted without shared domain.** `platform/parkio-platform`
  centralizes service-agnostic transport/error/tracing helpers (`EventEnvelope`, `ApiError`,
  header/MDC constants, Kafka trace helpers) so compatibility annotations and wire names do not
  drift. Domain event payloads, service DTOs, repositories, entities, authorization rules, and
  business use cases remain service-owned.

### The deployment-layer gap in one sentence

> The **app** is production-shaped; **invite production** now has its isolated
> managed-DB/Key Vault/host landing zone, but still requires operator-owned
> third-party secrets, full Spring/Alertmanager/backup runtime acceptance, exact-SHA
> CI, and external exposure proof. Hosted-beta remains single-host
> Compose (container Postgres, Kafka RF=1). Public production additionally requires
> ZR HA, Kafka RF≥3, secrets manager + rotation, and CD with rollback.

---

## 1. Environment model

Three environments. Keep them **identical in topology** and different only in scale,
data, and secrets ("dev/prod parity").

| Aspect | `local` | `staging` | `production` |
|--------|---------|-----------|--------------|
| **Purpose** | Dev loop, IDE + Docker infra | Pre-prod verification, integration/smoke target, demos | Real users |
| **Infrastructure** | `docker-compose.yml` (+apps overlay) on a laptop | Same shape as prod, smaller (1 small VPS or small managed tier) | Managed data services + managed compute (see §2) |
| **Data persistence** | Named Docker volumes; disposable | Managed (or VPS volumes) with **daily backups**; restorable, non-sensitive seed data | Managed Postgres **PITR**, Kafka **RF≥3**, S3 versioned; tested restores |
| **Secrets** | git-ignored `.env`, local-dev values | Secrets manager (staging scope), unique values | Secrets manager (prod scope), unique values, **rotation** |
| **Observability** | Prometheus + Grafana + Loki containers | Same + **Alertmanager** + Loki/Promtail (test alerts/log search) | Same + alerts wired to on-call + log aggregation + tracing |
| **Deployment** | `docker compose up` | CD auto-deploy on merge to `main` | CD with **manual approval** + rollback |
| **TLS** | none (HTTP localhost) | real cert (staging subdomain) | real cert, HSTS |
| **Ingress** | all ports exposed for convenience | gateway-only public; rest private | gateway-only public; rest private |

**Config mechanism.** Add Spring profiles `staging` and `prod` (config via env vars only,
per existing pattern). Create `infra/environments/{staging,prod}.env.example` listing every
required variable (no values). Production must set, at minimum: `PARKIO_JWT_PRIVATE_KEY_PEM`,
`PARKIO_JWT_KEY_ID`, `PARKIO_JWT_ISSUER`, `PARKIO_JWT_AUDIENCE`, `PARKIO_GATEWAY_INTERNAL_SECRET`,
`PARKIO_CORS_ALLOWED_ORIGINS`, `PARKIO_KAFKA_REPLICATION_FACTOR=3`, all `SPRING_DATASOURCE_*`,
`SPRING_KAFKA_BOOTSTRAP_SERVERS`, `PARKIO_MEDIA_STORAGE_*`, and `PARKIO_*_SERVICE_URI`.

---

## 2. Compute / deployment architecture

**Footprint reality:** 10 Spring Boot JVMs + gateway + 9 Postgres + Kafka + Redis + MinIO +
Prometheus + Grafana. Each JVM is ~0.3–0.5 GB. This is a *heavy* topology for an early product —
the dominant decision driver.

> **Runtime hardening (P1.5 — done).** The single-host runtime is now resource-governed and
> operationally safe: per-container `mem_limit`/`cpus`/`pids_limit` ceilings, JVM heap pinned
> to 65 % of each container limit (media-service 50 %) with `ExitOnOutOfMemoryError`, Actuator-readiness
> healthchecks with startup ordering, Spring graceful shutdown + `stop_grace_period`, and
> bounded container-log rotation. Full sizing math, the resource table, the health model and
> the remaining runtime risks live in **[`docs/operations/runtime-sizing.md`](../operations/runtime-sizing.md)**.
> Recommended host: **8 vCPU / 24 GB** (minimum 16 GB with observability off-box).

| Option | Pros | Cons | Verdict for Parkio now |
|--------|------|------|------------------------|
| **A. Docker Compose on a VPS** | Cheapest; you already have the compose files; one box to reason about; fast to ship | Single point of failure; manual scaling; you operate Kafka/Postgres/MinIO yourself; restarts = downtime | **Best for hosted beta.** Lowest cost & complexity. |
| **B. Managed container platform** (ECS Fargate, Fly.io, Render, Hetzner+Nomad) | No node ops; rolling deploys; per-service scaling; integrates with managed data | More $ than a VPS; some lock-in; 10 services = non-trivial config | **Best for public production.** Right amount of power without k8s overhead. |
| **C. Kubernetes (EKS/GKE/k3s)** | Most flexible; self-healing; HPA; standard | High ops burden; needs a dedicated operator; overkill at this scale/team | **Defer.** Not justified yet — revisit at 90 days if scaling/multi-region/team>1 ops. |

**Recommended path:**

1. **Hosted beta → Option A.** One VPS (start ~8 GB RAM for infra + a subset of services; ~16 GB to run all 10 comfortably; e.g. Hetzner CCX/CPX, Hetzner is cost-leading). Put **Caddy or Traefik** in front of the gateway for automatic TLS (Let's Encrypt). Only 443 (and 80→443 redirect) is public.
2. **Public production → Option B**, and **move stateful components off the box to managed services** (§3–§5). Compute runs the 11 stateless app containers; data lives in managed Postgres/Kafka/S3. This is where reliability is bought.
3. **Kubernetes only later** — keep `infra/kubernetes/` as a future overlay; do not build it now.

---

## 3. Database strategy (production)

PostGIS is required by `parking-service`; everything else is plain Postgres 16.

- **Topology — cost-aware compromise.** The architectural invariant is *no shared schema, no
  cross-service table access, separate credentials* — **not necessarily separate servers**. For
  production:
  - **Decision (PP-01A):** provider and topology are frozen in
    [`adr/ADR-PP-01A-managed-postgresql.md`](adr/ADR-PP-01A-managed-postgresql.md)
    (**ACCEPTED WITH CONDITIONS**). Primary: **Azure Database for PostgreSQL Flexible Server**;
    approved alternate: **AWS RDS for PostgreSQL**. Default: **2** managed clusters (core +
    parking/PostGIS) hosting **10 logical databases** with **10 distinct roles**, each role
    granted only its own database. One shared cluster remains a controlled exception only.
    PP-01A closes the **architecture decision** only — **PP-01 implementation remains open**;
    next work is **PP-01B** (IaC offline authoring under `infra/terraform/` via
    **PP-01B-IAC-01**; contract [`pp-01b-iac-contract.md`](pp-01b-iac-contract.md);
    Azure Mode B remains HOLD; PP-01B is not complete; no apply authorized).
    ([`pp-01b-spike-registry.md`](pp-01b-spike-registry.md)). PP-01A does **not** close public
    production NO-GO and does **not** authorize municipal production enablement.
  - **Recommended (historical cost-aware framing):** 1–2 **managed Postgres clusters** hosting
    **10 logical databases** with **10 distinct roles**, each role granted only its own database.
    This preserves database-per-service isolation (separate DB + separate creds, no cross-DB
    grants) at a fraction of the cost of 10 managed instances.
  - **parking** must run on a cluster whose provider supports the **`postgis` extension** (AWS RDS,
    Aiven, Supabase, Crunchy, Neon all do; Azure Flexible Server subject to extension validation).
    If the chosen managed provider can't enable PostGIS on a shared cluster, isolate **parking on
    its own PostGIS-capable instance** and co-locate the rest (frozen default in ADR-PP-01A).
  - Keep separate instances only where load profiles diverge sharply (e.g. analytics write-heavy).
- **Backups + PITR.** Enable provider automated backups with **Point-In-Time Recovery** (WAL
  archiving), retention ≥ 7 days (beta) / ≥ 30 days (prod).
  - **VPS beta interim — implemented; restore drill automated.** `scripts/backup-databases.sh`
    (nightly cron) dumps all ten service DBs (timestamped gzip; optional AES-256 + offsite via `mc`),
    `scripts/restore-database.sh` performs a guarded single-DB restore, and
    `scripts/verify-backup.sh` proves a dump is restorable by restoring into a **disposable temp
    database** (no live-data risk). The end-to-end **restore drill is now a single script**
    (`scripts/restore-drill.sh`) **and runs in CI** (`.github/workflows/backup-restore-drill.yml`,
    weekly + on PRs touching the backup scripts / compose / parking migrations + on demand): it
    seeds a canary row into every service DB, runs the real backup, restores each dump into a
    disposable `*_drill_*` DB, and **asserts the canary survives** — and for `parking` asserts the
    real PostGIS objects restore (the `postgis` extension, the `idx_parking_spots_location_live`
    GiST index, the `trg_parking_spots_sync_location` trigger) and that a live spatial query still works
    (applying the real `V*.sql` migrations first when the schema is absent). This proves
    restorability on real postgres/postgis images on every run. **Still recommended before relying
    on it in production:** run the drill once **on the actual VPS host** against the live data path,
    and verify a dump pulled back from the **offsite** copy (Azure Blob / `BACKUP_MC_DEST`), not just the local
    file. Isolated offsite protocol: `scripts/restore-drill-offsite.sh`. Runbook in `docs/operations/backup-runbook.md`.
  - **RPO/RTO (beta, after PROD-BACKUP-OFFSITE-01):** RPO remains **cadence-bound** (nightly ≈ 24h;
    no PITR / WAL archive). Offsite Azure Blob does **not** create PITR. Isolated restore-drill RTO
    is minutes for 10 logical DBs + MinIO object checksum; live hosted-beta restore RTO is unproven
    (emergency procedure documented, not executed against live). **Managed PITR is proven** on a
    disposable Azure Flexible Server (PP-01; new-server restore, ~8 min on a tiny dataset — not a
    production RTO guarantee). **Zone-redundant HA is DEFERRED** for first invite rollout and
    remains required before broad public GO ([ADR-PP-01A](adr/ADR-PP-01A-managed-postgresql.md)).
  - **PROD-READINESS-02 alerting / paging (PROD-ALERTING-01) — CLOSED.** Operator Slack
    `#parkio-alert` received exactly one FIRING and one RESOLVED for
    `ParkioAlertingAcceptanceTest` on `5b48b0c78ce7ec8256677a2b326a9b0ef6a609ae`
    (human-confirmed; resolved copy is status-aware). Secret remains GitHub Actions
    `PARKIO_ALERT_SLACK_WEBHOOK_URL` (never committed). Azure hosted-beta Alertmanager is still
    disabled (`azure-disabled-observability`); paging proof used the isolated operator stack.
    Parkio is **not** production-ready: other blockers remain.
  - **PROD-READINESS-02 USER-DATA ERASURE (PRIV-001) — CLOSED** for the
    implemented coordinator + participant + restore-replay design on `api`.
    Implementation SHA `233a168fe6be759df6c9daf3fc48857643df17f3` had exact-SHA
    green: Backend CI, Backend integration, Security CI, Backup Restore Drill
    (pre-erasure dump + post-erasure ledger replay; restored user not ACTIVE),
    Observability Validation. Runtime flag remains **off**
    (`PARKIO_ACCOUNT_ERASURE_ENABLED=false`). Hosted-beta public deletion was
    not enabled.     See `docs/architecture/priv-001-account-data-erasure.md`.
    Parkio is **not** overall production-ready.
  - **PROD-READINESS-02 managed PostgreSQL + PITR (PP-01) — PITR CLOSED; HA DEFERRED WITH ACCEPTED RISK; REMOTELY CERTIFIED.**
    Disposable Flexible Server empty-schema Flyway + real PITR restore + PRIV-001 tombstone
    replay after restore: [pp-01-managed-postgresql-pitr-ha.md](pp-01-managed-postgresql-pitr-ha.md).
    Azure PITR evidence SHA `69c5a70`; exact-SHA blocking CI green on
    `34ac678` (CI-TRUST-SHADOW-01 trust-shadow concurrency fix; pre-existing,
    outside PP-01 DB diff). Hosted-beta was **not** migrated. Public production remains **NO-GO**.
  - **PROD-READINESS-02 backup blockers (PROD-BACKUP-OFFSITE-01):**
    - **B. OFFSITE — PARTIALLY CLOSED** (state of that package; the copies go to Google Cloud Storage today,
      see [backup-runbook.md](../operations/backup-runbook.md#google-cloud-storage-offsite-gcs)). Encrypted stamp uploads to Azure Blob (`rg-parkio-backups`,
      westeurope, separate from francecentral VM). CI protocol uses ephemeral MinIO (same GHA VM —
      not a failure-domain proof). Real Azure acceptance is `workflow_dispatch` `azure_offsite`.
      Hosted-beta cron is **not** yet running `BACKUP_PRODUCTION_MODE=1` on the VM (no production
      deploy in this package).
    - **C. ENCRYPTION — CLOSED** for production-intended mode: `BACKUP_PRODUCTION_MODE=1` fail-closes
      if the passphrase is absent (no silent plaintext). Dev/CI remain optional. MinIO mirror is
      **not** client-side encrypted; Azure SSE + TLS apply.
    - **D. MINIO RESTORE — PARTIALLY CLOSED.** Isolated MinIO object restore from offsite-retrieved
      stamp is proven in CI. Live hosted-beta MinIO restore is **not** executed; `restore-hosted-beta.sh`
      refuses a production MinIO restore (`parkio_restore_refuse_unsupported_production_scope`),
      and no flag enables it.
  - **Test the restore** (and the *offsite* copy, not just the local file) before relying on it.
- **Migrations.** Already Flyway-owned, `validate` at runtime. Run migrations as a **pre-deploy
  step** (init container / deploy job) — never let two app replicas race migrations on boot. Gate
  deploys on migration success.
- **Connection pooling.** HikariCP is in use (Spring default). Set explicit per-service
  `spring.datasource.hikari.maximum-pool-size` (small, e.g. 5–10) sized to the DB's connection
  budget; with many services on one cluster, total connections matter — consider **PgBouncer**
  (transaction pooling) in front of shared managed clusters.
- **HA / failover.** Use the managed provider's **standby/replica with automatic failover**
  (Multi-AZ). Not needed for beta; **required** for public production.
- **PostGIS** continuity: verify the extension version, GiST index, and the location trigger
  migrate cleanly on the managed instance (the existing `ParkingPostgisIntegrationTest` validates
  this against `postgis/postgis:16-3.7` — keep the managed version aligned).

---

## 4. Kafka strategy (production)

Current local: **single combined broker (KRaft), RF=1, `min.insync.replicas=1`, auto-create off**.
This is the single biggest data-durability gap for events.

- **Managed first.** Self-hosting an HA Kafka/Redpanda cluster is real ops work. Recommend a
  **managed broker**: **Redpanda Cloud** (Kafka-compatible, lean) or **Aiven for Kafka** (cost-friendly,
  good for small teams), with **AWS MSK / Confluent Cloud** as larger-scale alternatives. Redpanda/Aiven
  are the pragmatic, cost-aware picks for an early product.
- **Durability settings (production):**
  - **`replication.factor = 3`** — set `PARKIO_KAFKA_REPLICATION_FACTOR=3` (already externalized; topic
    provisioning will honor it). It is not mapped in Compose, whose single broker needs 1: map it together
    with the move to a cluster.
  - **`min.insync.replicas = 2`** (broker/topic level) so a single broker loss doesn't stall producers
    while still tolerating one failure. Producers already use `acks=all` + idempotence — together this
    gives no-data-loss-on-single-broker-failure semantics.
- **Topic provisioning.** Each service creates its own `NewTopic` beans (`KafkaTopicsConfig`,
  partitions=3, retention set, RF externalized). Keep `auto.create.topics.enable=false`. On managed
  brokers where apps lack admin rights, **pre-create topics** via the provider/Terraform and set
  `parkio.kafka.provision-topics=false`.
- **DLT topics.** Already present per consumer (`parkio.dlt.<service>`) via
  `DeadLetterPublishingRecoverer`. Ensure they are created with the same RF and **never auto-purged**
  before inspection — set a generous retention.
- **Retention.** Per-topic retention is configured in code; review event-topic retention (default in
  `KafkaTopicsConfig`) vs. consumer recovery needs. DLT retention should be longer than the on-call
  response window.
- **Consumer lag + DLT depth monitoring.** Apps deliberately do **not** export lag; monitor at the
  broker: managed providers expose lag/partition metrics, or run a **Kafka exporter** / `kafka-lag-exporter`
  scraped by Prometheus. Alert on lag and on **DLT message count > 0** (see §8).

---

## 5. Object storage (media)

Current local: **single-node MinIO**, private bucket (`mc anonymous set none`), split
endpoint/public-endpoint for SigV4-signed GET URLs.

- **Production: use managed S3-compatible storage**, not single-node MinIO. Cost-aware picks:
  **Cloudflare R2** (no egress fees — attractive for image serving) or **Backblaze B2**; **AWS S3**
  if already on AWS. The `media-service` already speaks S3/SigV4, so this is a config change
  (`PARKIO_MEDIA_STORAGE_ENDPOINT`, `_PUBLIC_ENDPOINT`, `_ACCESS_KEY`, `_SECRET_KEY`, `_BUCKET`),
  not a code change. (Keep MinIO only if you must self-host; then run it **distributed/HA**, not single-node.)
- **Private bucket + signed URLs.** Keep the bucket private; serve media exclusively via
  **presigned GET URLs**. Critical: SigV4 signs the `Host` header, so `PARKIO_MEDIA_STORAGE_PUBLIC_ENDPOINT`
  **must be the exact host the browser uses** (e.g. `https://media.parkio.app` or the R2/S3 public host).
  Get this wrong → broken images (this is already called out in the runbook/`.env.example`).
  Spot photo access must remain parking-mediated: owners and staff may see their
  own/hidden spots, but unrelated users receive signed URLs only for currently
  public spots. Hidden/expired/rejected resources should return not-found semantics
  rather than revealing existence.
- **CORS** on the bucket: allow only the production web origin(s) for `GET` (and the upload method/path
  the client uses), not `*`.
- **Lifecycle cleanup.** Add a lifecycle rule to expire orphaned/temp uploads and abort incomplete
  multipart uploads; align with any media-retention policy in the domain.
- **Backup/retention + versioning.** Enable **object versioning** (protects against accidental
  delete/overwrite) and, for prod, cross-region or provider backup per RPO. Restrict the access key to
  the single bucket (least privilege).
- **Malware scan before serving (implemented).** Uploads are scanned by **ClamAV** (`clamd` over TCP)
  *before* they are stored; media is `READY`/servable only after a clean scan, and the scan is
  **fail-closed** (a scan that cannot complete → `503`, nothing stored; infected → `422`). Signed URLs
  are issued only for `READY` media and `parking-service` refuses to attach non-`READY` media to a spot.
  The hosted-beta compose adds a private `clamav` service; `media-service` depends on it being healthy.
- **Image normalization before storage (implemented).** After a clean malware scan, uploads are decoded,
  checked against configured width/height/pixel limits, and re-encoded to server-generated JPEG bytes.
  The stored checksum, content type, object extension, and signed URL metadata all describe the
  normalized bytes; original upload bytes and EXIF/GPS/device metadata are not stored. Only JPEG and
  PNG are accepted: the runtime has no ImageIO WebP reader, so WebP is refused up front
  (`415 UNSUPPORTED_MEDIA_TYPE`, before the scan) and the clients do not offer it.
  **Known limitation:** this is malware scanning, **not** illegal/abusive-content (CSAM) detection —
  for public production add a **managed AV / content-safety provider** and/or human moderation.
- **AI validation findings.** Treat advisory validation output as moderation data:
  read endpoints are `MODERATOR`/`ADMIN` only. Do not expose another user's media or
  parking validation findings to arbitrary authenticated users.
- **RBAC — separation of duties (`MODERATOR` ≠ `ADMIN`).** Moderators handle *content*
  (review spots/media, read AI findings, work the case queue, resolve cases with
  content outcomes). Account-level and destructive actions are **`ADMIN`-only**:
  suspend/restore accounts, trust/point overrides (`SUSPEND_USER`/`RESTORE_USER`/
  `REDUCE_TRUST`/`DEDUCT_POINTS` on `resolveCase`), appeal resolution, platform
  analytics, and role management. Enforced fail-closed at three layers (edge gateway →
  controller → application service). Account effects have **no HTTP admin surface** —
  they flow from moderation `resolveCase` actions over Kafka, so the action-level ADMIN
  gate in moderation-service is the single chokepoint. Full matrix and boundaries:
  `docs/ai-context/07-security-guidelines.md`. **Caveat:** role assignment is currently
  DB-seeded (no admin role-management API yet — see `scripts/seed-real-e2e.sh` for the
  idempotent DB seeding path); build an `ADMIN`-only management API when needed.

---

## 6. Secrets and config

Today: secrets live only in git-ignored `.env`. Good hygiene, but not a production secret system.

| Secret | Storage (prod) | Rotation |
|--------|----------------|----------|
| **JWT RSA private key** (`PARKIO_JWT_PRIVATE_KEY_PEM`) | Secrets manager (e.g. AWS Secrets Manager / GCP Secret Manager / Doppler / SOPS-encrypted) | **Implemented — key-id rollover.** auth signs with the active `PARKIO_JWT_KEY_ID`; previous public keys go in `PARKIO_JWT_ADDITIONAL_PUBLIC_KEYS_JSON` so the JWKS (and auth's own verifier) accept old tokens until they expire. Gateway picks up the new `kid` via JWKS cache TTL. Runbook in `docker/README.md`. |
| **Gateway internal secret** (`PARKIO_GATEWAY_INTERNAL_SECRET`) | Secrets manager | **Implemented — dual-accept window** via `PARKIO_GATEWAY_INTERNAL_ACCEPTED_SECRETS` (see §7). |
| **DB credentials** (per-service roles) | Secrets manager; injected as `SPRING_DATASOURCE_*` | First in the database, then in the env file, then recreate the service: [secret-expiration.md](../operations/runbooks/secret-expiration.md#database-password). |
| **S3/MinIO credentials** | Secrets manager | Rotate access keys; scope to one bucket. |
| **Grafana admin / Redis (if AUTH) / broker SASL creds** | Secrets manager | Periodic. |

- **Policy:** secrets are **environment variables injected at runtime from a secrets manager** —
  never baked into images, never committed. The codebase already enforces *no production defaults*
  for the two most sensitive secrets; keep that discipline.
- **Add a startup config-validation check** (or document a deploy preflight) that asserts all required
  prod env vars are present and non-default before traffic is accepted.
- **Redis** currently has no password and no TLS — in production require **AUTH + TLS** (managed Redis)
  since it backs rate-limiting and idempotency.

---

## 7. Network / security

- **TLS at ingress.** Terminate TLS at the reverse proxy/ingress (Caddy/Traefik for the VPS beta;
  the platform's managed LB for prod). Redirect 80→443, enable HSTS. Backend stays HTTP on the
  private network.
- **Gateway-only public exposure.** Only `gateway-service:8080` is reachable publicly. **Remove the
  per-service host port mappings** (`8081–8089`) from any hosted compose — they exist only for local
  dev. Backends, Postgres, Kafka, Redis, MinIO stay on the private network with **no public ingress**
  (k8s: `ClusterIP`). This is the foundation that makes the injected `X-User-*` identity headers
  trustworthy.
- **CORS.** Set `PARKIO_CORS_ALLOWED_ORIGINS` to the exact production web origin(s); never `*`
  (default is empty = deny, which is safe).
- **Rate limiting behind a proxy / `X-Forwarded-For` trust.** *(Implemented.)* The gateway rate-limits
  by userId else **client IP**. Behind a TLS proxy the socket IP is the proxy, so the client IP is
  derived from `X-Forwarded-For` — **but only from a trusted proxy**, via `ClientIpResolver`:
  - `SERVER_FORWARD_HEADERS_STRATEGY=framework` enables Spring's forwarded-headers handling for
    scheme/host;
  - `parkio.gateway.trusted-proxies` (`PARKIO_TRUSTED_PROXIES`) lists the proxy CIDRs/IPs whose
    `X-Forwarded-For` may be trusted; empty = trust nothing (key on the socket peer);
  - the client is the **right-most non-proxy** hop, so a forged left-most value is never selected
    (spoofing-resistant even if the proxy appends); malformed input fails closed to the socket peer.
  - With `SERVER_FORWARD_HEADERS_STRATEGY=framework` (hosted-beta) the trusted-proxy walk above does
    not run: Spring's transformer has already set the peer to the **first** `X-Forwarded-For` entry
    and removed the header. That is safe only because Caddy replaces `X-Forwarded-For` for untrusted
    clients and the gateway publishes no port; the gateway's transformer also ignores a
    client-supplied `Forwarded` header, which Spring would otherwise prefer and Caddy passes through
    (CL-F15; `docs/architecture/login-throttling.md`).
  - A managed LB in front of Caddy: adding its egress range to `PARKIO_TRUSTED_PROXIES` has no effect
    under the framework strategy (the walk does not run), and configuring Caddy `trusted_proxies`
    would let the client-controlled first entry through. Revisit the forwarding design before
    adding such a hop (see docker/README.md, "Forwarded headers & proxy-aware rate limiting").
- **Internal gateway-secret rotation.** *(Implemented.)* Rotate `PARKIO_GATEWAY_INTERNAL_SECRET`
  without downtime via a **dual-accept** window: set `PARKIO_GATEWAY_INTERNAL_ACCEPTED_SECRETS`
  (comma-separated previous secrets) on the downstream services first so they accept old *or* new,
  flip the gateway to emit the new secret, then clear the accepted list. Comparisons are
  constant-time; a blank current secret still fails closed. Step-by-step runbook in `docker/README.md`.
- **Headers.** Hosted beta Caddy now sets SPA security headers including HSTS,
  `Content-Security-Policy`, `X-Content-Type-Options`, `Referrer-Policy`, and a
  conservative `Permissions-Policy`. Keep `connect-src` aligned with the API,
  media and geocoding origins configured for the environment.
  The web image sends its own CSP as well. Caddy's SPA header block deletes `Server`, which
  defers the whole block to response time. Caddy's CSP and its other security headers therefore
  replace the image's on the edge, and the image's policy applies only where no edge replaces it.

  Since B9 the image's `connect-src` is rendered at container start from the same inputs as
  Caddy's: `PARKIO_DOMAIN`, `PARKIO_MEDIA_DOMAIN` and `PARKIO_MAP_CONNECT_SRC`. The production
  Compose model passes the finished source list as one `PARKIO_WEB_CSP_CONNECT_SRC` (#200),
  which keeps bare production host names out of web's environment for the dark ACME guard; a
  plain `docker run` can pass the three inputs instead. Every other directive is equal to
  Caddy's or stricter: `worker-src 'self'` without `blob:`. So the SPA reaches the same origins
  whichever policy is enforced, alone or both together. The image refuses to start without its
  origins, or with a value that is not one line of CSP sources.

  Since CL-F39.2 the image's `img-src` no longer allows every `https:` host. It allows `'self'`,
  `data:`, `blob:` and the `connect-src` origins: the API, presigned media URLs and the map. The
  image derives it from its `connect-src` at start, so the Compose model passes nothing new, and
  a `PARKIO_WEB_CSP_IMG_SRC` in the environment is replaced rather than used. Auth pages draw
  their artwork inline since #203. Caddy's SPA policy lists the same `img-src` sources from its
  own inputs, so both policies allow the same images.
  - **Deploy order.** Web images built before #203 (`55d661dc`) load the auth-page photo from
    `images.unsplash.com`. The narrowed Caddy policy blocks it. Only the photo is lost; the page
    works.
  - **What to do.** Move the web pin to an image built from #203 or later before deploying this
    Caddyfile, or accept a missing auth-page photo until the pin moves.

  `src/cspEdgeCombination.test.ts` checks the policies, and Runtime validation checks the live
  headers: the image's upstream, and Caddy's at the edge.

## Auth token storage

Sprint 1 hardening moves refresh tokens out of browser storage. auth-service
sets the rotated refresh token as an HttpOnly `Secure` `SameSite=Strict` cookie
scoped to the refresh/logout auth paths; the SPA stores only the short-lived
access token in memory. Login/refresh JSON responses no longer expose the raw
refresh token; registration for pending email verification does not issue a
session. Refresh/logout additionally validate `Origin`/`Referer` against the
trusted frontend origin allow-list before using the ambient cookie.

Refresh-token families are bounded by **two** limits: a *sliding* per-token TTL
(`refresh-token-ttl`, default 30 days, reset on each rotation) and an *absolute*
session lifetime cap (`refresh-absolute-ttl`, default 90 days) anchored at
`family_started_at` and preserved across rotations. Once a family passes the absolute
cap, refresh is rejected with the generic `INVALID_REFRESH_TOKEN` and the family is
revoked (`EXPIRED_CLEANUP`) — so an active session cannot be rotated indefinitely and
every login is forced to re-authenticate after the maximum session age. **Operational
impact:** users are signed out and must log in again at most `refresh-absolute-ttl`
after they first logged in, regardless of activity; tune the env var
`PARKIO_JWT_REFRESH_ABSOLUTE_TTL` per environment (must be ≥ the sliding TTL).

Stateless access tokens (RS256 JWTs, 15-minute TTL) are revoked early via a per-user
**session epoch**. Every access token carries a `session_epoch` claim; after JWT
validation the gateway compares it against the user's current epoch (read from an
internal auth-service endpoint, cached ~30 s) and rejects a stale token with `401`
(`TOKEN_REVOKED`), **failing closed** with `503` (`SESSION_EPOCH_UNAVAILABLE`) if the
epoch can't be confirmed — consistent with the live account-status check. auth-service
bumps the epoch on refresh-token reuse detection, `logout-all`
(`POST /api/v1/auth/logout-all`), suspension, password reset and change-password. **Operational
impact:** the **access-token revocation window** drops from the 15-minute token TTL to the
epoch cache TTL (`PARKIO_SESSION_EPOCH_CACHE_TTL`, default `PT30S`); the gateway makes one
extra cached internal call to auth-service per protected request, and if auth-service is
unreachable protected requests fail closed (`503`) until it recovers. A missing claim
(token issued before the feature shipped) is treated as epoch 0, so no users are forced
out on deploy.

## Auth brute-force and password hardening

Sprint 2 added auth-service brute-force protection on top of the gateway's Redis
token-bucket limits; CL-F15 (2026-10-07) replaced its e-mail-only hard lock with
client-keyed throttling, see [login-throttling.md](login-throttling.md); its Redis
keys carry HMAC-SHA256 digests under `PARKIO_LOGIN_THROTTLE_HMAC_KEY`, a required,
separately managed secret (rotation through `PARKIO_LOGIN_THROTTLE_HMAC_KEY_PREVIOUS`,
14-day overlap; the hosted preflight enforces both). Failed
login attempts are tracked in Redis per (normalized email, client) so protection
works across auth-service instances and so that an attacker who knows an e-mail
cannot lock its owner out: 5 failures from one client delay that client 30 seconds,
10 failures 5 minutes, 20 failures 1 hour, while other clients of the same account
are unaffected. Once 50 failures from any clients accumulate within an hour, the
account's clients that are not known for it wait 10 seconds per further failure,
60 seconds from 100 failures and 5 minutes from 200; known clients are not delayed
(policy v2). A client stays known for the account for 14 days (`KNOWN_CLIENT_TTL`)
after its most recent successful authentication of any of four kinds, each of which
restarts the 14 days: a successful login, a change-password with the right current
password, a completed password reset (for the client that reset) and a successful
refresh-token rotation. Admission and failures never make a client known. The
client is the gateway-resolved IP (`X-Parkio-Client-Ip`, IPv6 by /64), trusted only
on gateway-authenticated requests. A successful login or change-password clears that
client's counter; a completed reset clears every client's counter. A wrong password and
an unknown email get the same generic `401 INVALID_CREDENTIALS`; a throttled attempt gets
`429 RATE_LIMITED` with `Retry-After`, for a registered and an unknown address alike
(`login-throttling.md`). The `login_lockouts` counter counts throttled attempts.

Registration now enforces a 12-character minimum with at least one lowercase
letter, one uppercase letter and one digit, plus a maintainable deny-list for
obvious weak passwords such as `password123`, `qwerty123` and `admin123`.
Symbols are allowed but not required. The frontend mirrors the same guidance
with live validation feedback.

## Auth email verification

Sprint 3 changes public registration from immediate full activation to a
verified-email lifecycle. auth-service creates new public accounts as
`PENDING_VERIFICATION`, stores only a hash of the email verification token, and
does not issue access/refresh tokens or a refresh cookie until the user verifies
the email address. Login for pending accounts returns `403 ACCOUNT_NOT_VERIFIED`
without minting a session. Verified accounts become `ACTIVE`; suspended accounts
remain a separate moderation state and are not conflated with verification.

Verification tokens expire after 24 hours by default. Resend is Redis-throttled,
rotates the stored token hash for pending users, and returns the same accepted
response for unknown, already verified, throttled and pending accounts so the
endpoint cannot be used for account enumeration.

Transactional auth email now has provider wiring. Local/dev defaults to the
logging adapter, which logs only email hashes unless raw-token logging is
explicitly enabled for local testing. Hosted beta and production should use
Resend:

```dotenv
PARKIO_EMAIL_PROVIDER=resend
PARKIO_RESEND_API_KEY=...
PARKIO_EMAIL_FROM="Parkio <verify@example.com>"
PARKIO_EMAIL_REPLY_TO=support@example.com
```

When Resend is selected, missing API key or from address fails startup. With the
`prod` profile active, selecting the logging provider or enabling raw-token email
logging also fails startup. Delivery is observable through
`email_sent_total`, `email_failed_total`, and `email_verification_sent_total`.

auth-service limits its mails of all kinds together to 5 in 24 hours per address
(`PARKIO_AUTH_MAIL_DAILY_LIMIT_PER_ADDRESS`) and to 60 an hour over all addresses
(`PARKIO_AUTH_MAIL_HOURLY_LIMIT`), and registrations to 20 an hour per client address
(`PARKIO_AUTH_REGISTRATION_CLIENT_HOURLY_LIMIT`). Of the hour, registrations may use two
thirds (40) and mails for unverified addresses five sixths (50), so that a flood of sign-ups
leaves password resets their mails; the parts follow the limit. `email_withheld_total` (tag
`limit`: `address`, `registrations`, `unverified` or `all`) and
`registration_client_limited_total` count what they refuse.

The hourly limit must fit the plan of the mail provider: 60 an hour is more than a plan with
100 mails a day allows, so it slows a flood down but does not keep such a plan from
running out. An address that has used up its five keeps a link that works
(`services/auth-service/README.md`, "Limits of mails and registrations").

## Auth password reset

Password reset is implemented as an enumeration-safe credential-rotation flow.
`POST /api/v1/auth/forgot-password` returns `200 OK` whatever the account (`503`, also for
every address, while Redis cannot answer the request cooldown). A reset link (one hour, or
until the next mail can go out when it is the last one the address gets for now) goes
to an active account, to one whose address is not verified yet, and to a verified
suspended one, which stays suspended: its owner needs the password for the appeal. All
other states get the same client response. Reset tokens are generated from 256 bits of randomness, stored only as
SHA-256 hashes, invalidated when superseded, and single-use. `POST
/api/v1/auth/reset-password` enforces the same password policy as registration,
marks the reset token consumed, revokes every active refresh-token family, and
bumps `session_epoch` so already-issued access tokens are rejected by the gateway.
The frontend redirects to login after reset and never auto-logs the user in.

---

## 8. Observability

Today: Prometheus scrapes `/actuator/prometheus`; alert rules route through Alertmanager;
Promtail ships Docker container logs to Loki; distributed tracing exports to Tempo; node-exporter
provides host metrics; Grafana datasource + dashboard provider are provisioned; rich custom
metric catalogue exists. **Missing: async/Kafka trace propagation and fully structured JSON
application logs.**

- **Prometheus + Alertmanager**: Prometheus evaluates `docker/prometheus/alerts.yml` and sends
  alerts to `alertmanager:9093`. Local/dev uses a no-op receiver. Hosted beta / production-intended
  paging requires `PARKIO_ALERT_SLACK_WEBHOOK_URL` or `PARKIO_ALERT_WEBHOOK_URL` (never committed).
  Isolated catcher delivery is proven in CI (`scripts/alerting-acceptance.sh`). Operator Slack
  paging is proven on `5b48b0c` (`scripts/alerting-operator-acceptance.sh`; human FIRING/RESOLVED).
  Prometheus, Alertmanager, and Grafana are
  loopback-only in the hosted-beta overlay; access through an SSH tunnel, not the public proxy.
  See `docs/operations/alerting.md`.
- **Kafka exporter**: `parkio-kafka-exporter` scrapes the private broker at `kafka:9092`.
  Prometheus alerts on exporter health, visible broker count, service consumer lag, sustained
  lag, and retained `parkio.dlt.*` offset depth. DLT depth is broker-side retained offset depth,
  not an application business counter.
- **Node exporter (host metrics)**: `parkio-node-exporter` collects VPS disk/inode/memory/CPU
  metrics (read-only host mounts, loopback-only bind, scraped in-network as `node-exporter:9100`).
  Because the beta is a single box, host exhaustion is a production risk; Prometheus alerts on
  disk free (<20% warn / <10% critical), inodes (<20/<10%), memory (>85/>95%), CPU (>85/>95%),
  read-only filesystems, a 24h disk-fill projection, and exporter health. See the **disk-cleanup
  runbook** and **VPS sizing** table in `docker/README.md`.
- **Grafana dashboards**: the hosted-beta overview dashboard is committed for service health,
  outbox DLQ/age, gateway 5xx + rate-limit rejections, auth failures, media failures, DB
  connections, and JVM. Add more dashboards as traffic patterns mature.
- **Logs**: Promtail collects only Parkio Docker container stdout/stderr and sends it to Loki,
  labeling streams by `service`, `container`, `compose_project`, and `environment`. Hosted
  beta retention defaults to 7 days (`PARKIO_LOKI_RETENTION_PERIOD=168h`). Most services
  include `traceId` in the text pattern; full JSON logging and field extraction remain a
  follow-up.
- **Tracing / OpenTelemetry** (implemented for beta): every service exports spans via Micrometer
  Tracing → `micrometer-tracing-bridge-otel` → `opentelemetry-exporter-otlp` to **Tempo** over
  OTLP/HTTP. Context propagates as W3C `traceparent` through auto-configured HTTP clients and
  Spring Kafka observation (`traceparent`, `tracestate`, `baggage` headers), so one trace can span
  the gateway, downstream services, outbox relay sends and Kafka consumers. Grafana provisions the
  Tempo datasource (trace search, latency waterfall, service-dependency graph via Tempo's
  metrics-generator → Prometheus, and trace↔log correlation with Loki). Production hardening /
  follow-ups:
  - **Sampling**: beta runs 100% (`PARKIO_TRACING_SAMPLING_PROBABILITY=1.0`). At production volume
    drop to `0.05`–`0.20` to bound Tempo storage and exporter overhead; consider tail-based
    sampling (via an OTel Collector) if you must keep all error/slow traces.
  - **Tempo storage**: beta uses single-binary Tempo with a local block volume and `48h` retention
    (`PARKIO_TEMPO_RETENTION`). For production move trace blocks to object storage (S3/GCS) and
    size retention to need; the OTLP receivers must stay private (never publicly exposed).
  - **Async / Kafka propagation**: Spring Kafka observation creates producer/consumer spans. Outbox
    appenders store the current W3C carrier in the existing nullable outbox trace slot, and relays
    publish it as Kafka headers while preserving the event envelope's legacy support-facing
    `traceId`/correlation id.
  - **JDBC spans**: `datasource-micrometer` (per-query DB spans) was intentionally omitted to keep
    the beta minimal — add it if DB latency needs span-level attribution.
- **Alerting — key alerts (wire to on-call for prod):**

  | Alert | Signal | Why |
  |-------|--------|-----|
  | **Outbox dead-lettered > 0** | `parkio.outbox.deadlettered.count` (per service) | A poison event is stuck — needs human redrive (newly added DLQ metric). |
  | **Outbox backlog / age rising** | `parkio.outbox.unpublished.count`, `...oldest.unpublished.age.seconds` | Relay or broker is failing to publish. |
  | **Consumer lag high** | broker/exporter lag | Consumers falling behind; user-visible staleness. |
  | **DLT depth > 0** | `parkio.dlt.<service>` message count | Poison messages on the consumer side. |
  | **5xx rate** | gateway HTTP 5xx ratio | User-facing breakage. |
  | **Auth failures spike** | auth login-failure counter | Credential stuffing / outage. |
  | **Media upload failures** | media upload counter | Storage/SigV4/bucket misconfig. |
  | **DB connections near pool max** | Hikari active/max | Pool exhaustion / leak. |
  | **Kafka broker health / under-replicated partitions** | broker metrics | Cluster degradation (esp. with RF≥3). |
  | **Service down / probe failing** | `up == 0`, health | Liveness. |
  | **Host disk/inode/memory/CPU** | node-exporter (`Host*` alerts) | Single-VPS saturation stalls every service at once. |

---

## 9. CI/CD

Today: GitHub Actions covers the fast backend unit-test gate (`backend-ci.yml`), frontend gate
(`frontend-ci.yml`), Docker-backed Testcontainers integration tests (`backend-integration.yml`),
backup/restore drills (`backup-restore-drill.yml`), and security scanning (`security-ci.yml`).
Security CI runs on PRs, pushes to `master`, weekly, and on demand:

- **Secret scanning:** gitleaks with `.gitleaks.toml`, blocking all detected secrets except exact
  documented local-dev placeholders and test-only fake values. `scripts/ci/secret-scan.sh` scans a pull
  request's own commits, a push's new commits, or the full history on a dispatch (audit), and fails
  closed: any scanner or git error, or a scanned-commit count outside the range's bounds, fails the check
  (until 2026-10-08 the step hit git's "dubious ownership" refusal and passed with 0 commits scanned).
  `scripts/ci/test-secret-scan.sh` runs first and proves that seeded disposable secrets fail, that each
  event scans its intended range, and that the scanned tree cannot weaken its own scan (gitleaks sees only
  the read-only git directory; inline `gitleaks:allow` comments are ignored; attributes come from the
  empty tree; a pull request uses its base's config). Historical findings proven synthetic and
  non-production are excepted one by one in `.gitleaksignore` (fingerprint `commit:file:rule:line`;
  never a path or rule exclusion), read from the same revision as the config: a pull request cannot
  exempt its own commits (its own `.gitleaksignore` is format-checked but never applied), and the full-history audit (a manual dispatch, or the master scheduler's
  daily dispatch onto api) keeps failing on every
  finding that is uncertain or real until it is rotated or removed.
- **SAST:** CodeQL for Java/Kotlin and JavaScript/TypeScript, uploading SARIF to GitHub code scanning
  (gated behind the `CODEQL_ENABLED` repository variable — see below). A pull request that changes no Java,
  Kotlin or Gradle file has the JavaScript analysis only; GitHub's own *CodeQL* check then says that one
  configuration was not found. Every push to `api` and every scheduled run has both.
- **Dependency scanning:** Trivy filesystem scan over dependency manifests, blocking HIGH/CRITICAL
  library vulnerabilities.
- **Container scanning:** every runtime service image with a Dockerfile is built and scanned with
  Trivy. HIGH findings are reported; CRITICAL image vulnerabilities block CI.

> **Supply-chain & release integrity (P1.6 — done).** SBOMs (CycloneDX, per service + frontend +
> images), a portable provenance manifest, gated keyless attestations, OCI-labelled reproducible
> images, Gradle wrapper validation, reproducible bootJars, and a tag-driven **draft** release
> workflow with optional Cosign signing. The release never auto-publishes (manual approval gate).
> Details: **[`docs/operations/supply-chain-security.md`](../operations/supply-chain-security.md)**.

All scan reports are uploaded as workflow artifacts on every run. Trivy steps authenticate to
`ghcr.io` with the workflow `GITHUB_TOKEN`, run the official Trivy Docker image pinned by digest in
`.github/actions/trivy-image/Dockerfile` (`TRIVY_IMAGE`), and cache `.cache/trivy` with
`actions/cache` to avoid anonymous vulnerability-DB rate limits (`TOOMANYREQUESTS`) and
scanner-version drift. Trivy is not installed on the GitHub runner. Dependabot updates it in that
Dockerfile, for every workflow at once ([`workflow-security.md`](../operations/workflow-security.md)).
Dependency artifacts are uploaded as `trivy-dependencies-reports`; image artifacts
are uploaded per service as `trivy-image-<service>-reports`. A final `summary` job prints the
policy and per-gate result (including whether CodeQL ran or was skipped) to the run summary.

Dependabot monitors Gradle, the pnpm frontend workspace, GitHub Actions, service Dockerfiles and
the Docker stack directory. GitHub Actions currently remain on mutable major tags (`@v4`, `@v3`)
as a hosted-beta tradeoff; Dependabot raises weekly action updates. Full commit-SHA pinning is a
production hardening follow-up and should be done with verified upstream SHAs rather than a blind
mass rewrite.

**CodeQL gating — personal repo today, org/GHAS later.** Code Scanning (and, on private repos,
GitHub Advanced Security) is required for CodeQL and Trivy SARIF upload. This is currently
unavailable, so those parts are gated behind the repository variable `CODEQL_ENABLED`:

- **Personal-repo mode (today):** `CODEQL_ENABLED` unset/not `"true"` → the CodeQL job is skipped
  cleanly and SARIF-upload steps are bypassed. Security CI passes; reports remain available as
  artifacts.
- **Organization / GHAS mode (later):** to enable CodeQL with no workflow edits —
  1. Move the repo to an organization or enable GitHub Advanced Security on it.
  2. Enable **Settings → Code security and analysis → Code scanning**.
  3. Add repository variable **`CODEQL_ENABLED=true`** (**Settings → Secrets and variables →
     Actions → Variables**).
  4. Re-run Security CI.

The workflow permissions are already least-privilege for this path: `contents: read`,
`security-events: write` (consumed only by the gated SARIF uploads), and `actions: read`.

False positives must be handled narrowly. Prove the value is fake, then add the smallest exact
allowlist/config entry. If a real secret is committed, rotate/revoke it and remove it from deployment
environments; do not allowlist it. Local equivalents:

```bash
bash scripts/ci/secret-scan.sh --repo <full clone> --full HEAD   # what CI runs on a dispatch; --range A..B for a range (not a linked worktree)
trivy fs --scanners vuln --vuln-type library --severity HIGH,CRITICAL --ignore-unfixed .
docker build -f services/media-service/Dockerfile -t parkio/media-service:local-scan .
trivy image --severity HIGH,CRITICAL --ignore-unfixed parkio/media-service:local-scan
cd frontend && pnpm audit --audit-level high
```

Still missing for a full CD pipeline: publishing immutable images, staging deploys, smoke tests,
protected-environment approvals, and production deploy/rollback automation.

Proposed pipeline (no secrets in CI beyond a deploy token in protected environments):

1. **Build images.** On merge to `main`, build each service image (multi-stage Dockerfiles already
   exist) and push to a registry (GHCR is free for the repo).
2. **Tag strategy.** Tag with **immutable** `git-sha` (e.g. `:sha-<short>`) + a moving `:staging` /
   `:prod` channel tag. Never deploy `:latest`. Frontend built and deployed similarly (static host/CDN).
3. **Deploy to staging.** Auto-deploy `:sha` to staging on merge. Run **migrations as a gated step**
   first.
4. **Run integration + smoke tests against staging.** Reuse `./gradlew integrationTest` (already
   CI-wired, Docker-required guard added) for component ITs; run the frontend real-stack
   Playwright suite (`frontend/apps/web/playwright.real.config.ts`, project `real-e2e`)
   against the deployed frontend + gateway. This suite is manual-gated by
   `.github/workflows/frontend-real-e2e.yml` (`workflow_dispatch`) and only runs when
   `PARKIO_REAL_E2E=true`; normal PR CI intentionally keeps using mocked/unit checks.
   It validates health/JWKS, protected-route redirects, register/check-email,
   login + HttpOnly refresh-cookie bootstrap, logout/logout-all stale-session behavior,
   real media upload (`READY` after malware scan), spot creation, map nearby search,
   marker selection, spot detail, USER denial from moderator views, and optional
   MODERATOR/ADMIN seeded-account access. Full coverage (auth/upload/map + role-gated
   moderator/admin scenarios) requires ACTIVE, email-verified seeded accounts; these are
   provisioned idempotently and without a public seed endpoint by
   `scripts/seed-real-e2e.sh` (DB-only, `docker exec psql`, in-DB BCrypt). The workflow's
   `local` mode boots the stack and runs that seed step; `hosted` mode expects the
   accounts to already exist on the target. Generated data can be removed afterwards with
   `scripts/cleanup-real-e2e.sh`. Both scripts refuse production unless explicitly
   confirmed.
5. **Manual approval → production.** Use a GitHub **Environment** with required reviewers; promote the
   *same* `:sha` image that passed staging (no rebuild).
6. **Rollback.** Because images are immutable per sha and DBs are migrated forward-only, rollback =
   redeploy the previous known-good `:sha`. Keep migrations **backward-compatible** (expand/contract)
   so a redeploy of the prior image still runs against the new schema. Document a DB restore/PITR
   path for the rare destructive case.

Keep least-privilege permissions and protected environments; no long-lived cloud creds in CI — use
OIDC federation to the cloud provider where possible.

---

## 10. Cost-aware recommendation (early product)

**Do not overengineer; do not compromise data/security reliability.**

- **Hosted beta (cheapest credible):** one VPS running the existing compose, Caddy/Traefik TLS, only
  443 public. Accept single-broker Kafka (RF=1) and single Postgres nodes **only because** you add
  **automated, tested backups** and document the failure modes. Monthly cost: a single mid VPS +
  domain + cheap object storage. **Spend nothing on k8s.**
- **Public production (buy reliability where it matters):** move **data** to managed services
  (Postgres PITR + Multi-AZ; Kafka/Redpanda RF≥3; S3-compatible like R2). Run **compute** on a
  managed container platform. This is the line where "real users' data" justifies spend; everything
  else stays lean.
- **Deliberately deferred:** Kubernetes, multi-region, service mesh, autoscaling beyond fixed
  replicas, self-hosted HA Kafka. Revisit at the 90-day mark.

---

## 11. Deliverables

### 11.1 Production-readiness gap table

| Area | Current | Required for hosted beta | Required for public prod | Severity |
|------|---------|--------------------------|--------------------------|----------|
| IaC | `infra/` is placeholder READMEs | Hosted compose + env templates (no secrets) | Reproducible IaC (compose or platform config; Terraform for managed resources) | High |
| TLS | none (HTTP) | TLS at proxy in front of gateway | TLS + HSTS + security headers | **Blocker** |
| Public exposure | all service ports mapped | gateway-only; drop `8081–8089` | gateway-only; backends private | **Blocker** |
| Secrets | git-ignored `.env` | unique strong values, off-repo | secrets manager + **rotation** *(zero-downtime rotation now implemented for JWT keys + gateway secret)* | High |
| JWT/issuer/aud/CORS | dev defaults | set real values per env | set + verified; **key rotation runbook (done — `docker/README.md`)** | **Blocker** |
| Postgres durability | single node, volume only | **automated backups + CI-proven restore drill** *(`scripts/backup-databases.sh` + `restore-database.sh` + `verify-backup.sh` + `restore-drill.sh`, the drill asserting data + parking PostGIS survive a real restore in `backup-restore-drill.yml`; run once on the VPS + verify the offsite copy before relying on it)* | managed PITR **proven on disposable Flexible Server** (PP-01); Multi-AZ HA **deferred** | **PITR closed / HA deferred** |
| Kafka durability | 1 broker, RF=1, ISR=1 | documented risk; backups of source-of-truth (outbox in DB) | managed RF≥3, `min.insync.replicas=2` | High (beta) / **Blocker** (prod) |
| Object storage | single MinIO | private bucket + signed URLs (already) + backup | managed S3-compatible, versioning, lifecycle, CORS | High |
| Redis | no auth/TLS | acceptable on private net | managed Redis + AUTH + TLS | Medium |
| Migrations in deploy | run on app boot | gated pre-deploy step | gated, backward-compatible (expand/contract) | High |
| Observability: alerts | rules + Alertmanager + operator Slack FIRING/RESOLVED proven (`5b48b0c`; Azure AM still disabled) | alert on dead-letter + service-down + 5xx + backup/offsite | full alert set + on-call destination proven | High |
| Tracing | OTel spans → Tempo (HTTP path, 100% sampling) | same + tuned sampling | + async/Kafka propagation, tail sampling, object-storage Tempo | Medium |
| Log aggregation | Loki/Promtail in local compose | Loki/Promtail with 7-day retention | centralized logs + structured JSON + managed/provider retention | High (prod) |
| CD pipeline | none (CI only) | manual deploy ok | build→stage→smoke→approve→prod + rollback | High (prod) |
| `X-Forwarded-For` trust | not configured for proxy | configure forwarded-headers + trusted proxy | same, verified | **Blocker** (with proxy) |
| Resource limits | none in compose | set memory limits per container | requests/limits + sized replicas | Medium |
| Load/security test | none | basic smoke | load test + dependency/secret scan + pen-test pass | High (prod) |

### 11.2 Recommended architecture (text diagram)

**Phase 1 — Hosted beta (single VPS):**

```
                Internet (HTTPS :443)
                        │
                        ▼
            ┌───────────────────────┐
            │  Caddy / Traefik      │  TLS termination, 80→443, security headers
            │  (reverse proxy)      │  trusted X-Forwarded-For
            └───────────┬───────────┘
                        ▼
            ┌───────────────────────┐
            │  gateway-service:8080 │  authN, rate limit (Redis), CORS,
            │  (only public app)    │  JWKS validate, X-User-* injection
            └───────────┬───────────┘
        ┌───── private docker network (parkio-backend) ─────┐
        ▼          ▼          ▼            ▼           ▼
   auth  user  parking  media  gamification  notification  moderation
   ai-validation  analytics      (no public ports)
        │            │             │            │
        ▼            ▼             ▼            ▼
   Postgres ×9   Kafka(1)      Redis        MinIO (private bucket)
   (volumes + automated pg_dump → object storage; tested restore)
        └──── parkio-observability: Prometheus + Grafana + Alertmanager ────┘
   Frontend SPA → static host / CDN, calls https://api.parkio… (gateway)
```

**Phase 2 — Public production (managed data + managed compute):**

```
              Internet (HTTPS)              Browser ── media GET ──► Managed S3-compatible
                    │                                              (R2/B2/S3, private + presigned)
                    ▼
            Managed Load Balancer (TLS, WAF optional)
                    │
                    ▼
            gateway-service (N replicas)  ── private network ──►  backend services (N replicas each)
                    │                                                   │
                    │                                                   ▼
                    │                                   Managed Postgres (PITR, Multi-AZ)
                    │                                     • shared cluster(s), 9 DBs + 9 roles
                    │                                     • parking on PostGIS-capable instance
                    │                                                   │
                    └──► Managed Redis (AUTH+TLS)        Managed Kafka / Redpanda (RF≥3, ISR=2)
                                                          • DLT topics, lag exporter
        Observability: Prometheus/Grafana (or Grafana Cloud) + Loki logs + Tempo/Jaeger traces + Alertmanager → on-call
        CD: GitHub Actions → GHCR images (:sha) → staging → smoke → manual approve → prod (rollback = redeploy prior :sha)
```

### 11.3 30 / 60 / 90-day infra roadmap

**Days 0–30 — Ship a safe hosted beta (Option A).**
- Add a hosted compose overlay that **removes backend host ports** and adds **memory limits**.
- Put Caddy/Traefik in front of the gateway (TLS); configure forwarded-headers + trusted proxy.
- Generate prod-grade secrets; set CORS/issuer/audience; store secrets off-repo.
- Automated nightly `pg_dump` per database → encrypted object storage; **perform a test restore**.
- Minimal alerting: service-down, **outbox dead-lettered > 0**, gateway 5xx.
- Provision a registry + a build-and-push workflow (manual deploy acceptable this phase).

**Days 31–60 — De-risk data + automate delivery.**
- Stand up **staging**; CD: build → deploy staging → run integration + smoke → manual approve.
- Migrate Kafka to **managed RF≥3 / ISR=2** (`PARKIO_KAFKA_REPLICATION_FACTOR=3`), pre-create topics.
- Move media to **managed S3-compatible** (R2/B2) with versioning + lifecycle + bucket CORS.
- ~~Centralized logs (Loki) + Grafana datasource committed.~~ **Done** for hosted beta.
- ~~Consumer-lag + DLT-depth exporter.~~ **Done** for hosted beta. Follow-up: structured JSON logging.
- Gate migrations as a pre-deploy step (backward-compatible/expand-contract policy).

**Days 61–90 — Production hardening.**
- Migrate to **managed Postgres** (PITR + Multi-AZ; PostGIS for parking; PgBouncer if needed).
- Adopt **managed container platform** (Option B) with fixed replicas per service.
- Full alert set → on-call; OpenTelemetry tracing → Tempo/Jaeger.
- Secrets **rotation** runbooks (JWT key-id rollover, gateway-secret dual-accept) — **done** (see
  `docker/README.md`); wire them to the secrets manager once adopted.
- **Load test** + dependency/secret scanning + a security review; document RPO/RTO and DR restore.
- **Then** make the public-production GO decision.

### 11.4 Immediate next tasks (this week)

> **Phase 1 delivered (hosted-beta Compose hardening).** Items 2–5 below are now shipped:
> - `docker/docker-compose.hosted-beta.yml` — overlay that drops all backend/data host ports
>   (gateway, services, DBs, Redis, Kafka, MinIO) and binds Prometheus/Grafana to loopback only.
> - `docker/caddy/Caddyfile` + a `caddy` service — TLS reverse proxy (ACME, HTTP→HTTPS, forwarded
>   headers, HTTP/3) as the only public entrypoint; private MinIO served via a media subdomain with
>   SigV4 presigned GET URLs (bucket stays private).
> - Gateway forwarded-headers via `SERVER_FORWARD_HEADERS_STRATEGY=framework` (config-only), plus a
>   **trusted-proxy-aware client-IP resolver** (`ClientIpResolver` + `PARKIO_TRUSTED_PROXIES`) so
>   anonymous (login/register) rate limiting keys on the real client IP behind Caddy — only when the
>   socket peer is a configured trusted proxy, and spoofing-resistant (right-most non-proxy hop).
> - `docker/.env.hosted-beta.example` — complete env template (domains, TLS, CORS, public media endpoint).
> - `.github/workflows/runtime-validation.yml` — on-demand/weekly CI runtime validation
>   for the hosted-beta Compose stack on a Docker-capable GitHub Linux runner. See
>   `docs/operations/runtime-validation.md`.
> - `.github/workflows/chaos-validation.yml` + `scripts/chaos-compose-validation.sh` —
>   guarded Docker Compose recovery drill for Kafka, Redis, representative Postgres,
>   MinIO, gateway and low-risk app restarts. See `docs/operations/reliability-guide.md`.
> - `scripts/backup-databases.sh` — nightly per-DB `pg_dump` with optional encryption + off-box upload,
>   retention pruning, plus `restore-database.sh` (guarded single-DB restore) and `verify-backup.sh`
>   (restore into a disposable temp DB). Plumbing validated; **still TODO: run the live restore drill
>   on the VPS** (real Docker + Postgres, incl. the PostGIS `parking` DB).

1. Create `infra/environments/{staging,prod}.env.example` (every var, **no values**).
2. ~~Add a hosted Compose overlay: no backend host ports, restart policy.~~ **Done** (`docker-compose.hosted-beta.yml`). Follow-up: add memory limits per service.
3. ~~Add a TLS reverse proxy config for the gateway.~~ **Done** (`caddy/Caddyfile`).
4. ~~Configure gateway forwarded-headers + trusted-proxy (config-only).~~ **Done** (framework strategy; see rate-limit caveat).
5. Write the **DB backup + restore** scripts and **restore drill** — **Done** (`backup-databases.sh` + `restore-database.sh` + `verify-backup.sh` + `restore-drill.sh`); the drill is **automated in CI** (`backup-restore-drill.yml`) and asserts data + parking PostGIS survive a real restore. Follow-up: run it once **on the VPS** and verify the **offsite** copy.
5b. **Harden the Docker build context** — **Done** (`.dockerignore` at the repo root): every backend image builds from the repo root with `COPY . .`, so the ignore excludes `**/.env*`, `backups/`, `.git`, `node_modules`, `frontend/`, build output and docs — preventing secrets being baked into image layers and shrinking the context.
5c. **Frontend CI gate** — **Done** (`frontend-ci.yml`): typecheck + lint + unit tests + production build for the pnpm workspace, path-filtered to `frontend/**`.
6. Add a GitHub Actions **build-and-push** job (GHCR, `:sha` tags).
7. ~~Add Prometheus alert rules and Alertmanager notifications for the beta alerts.~~ **Done**
   (`docker/prometheus/alerts.yml` + `docker/alertmanager/`; Slack receiver via
   `PARKIO_ALERT_SLACK_WEBHOOK_URL`, hosted-beta Grafana dashboard bundled).
7b. ~~Add centralized hosted-beta logs.~~ **Done** (`docker/loki/` + `docker/promtail/`):
   Promtail collects Parkio Docker container logs into Loki, Grafana provisions a Loki
   datasource, and hosted-beta retention defaults to 7 days. Follow-up: structured JSON logs
   and distributed tracing.
7c. ~~Add Kafka lag and DLT-depth observability.~~ **Done** (`parkio-kafka-exporter` +
   Prometheus job `kafka-exporter`): service consumer lag and `parkio.dlt.*` retained offset
   depth now alert through Alertmanager. Follow-up: managed Kafka broker metrics.
7d. ~~Add host-level observability for the single VPS.~~ **Done** (`parkio-node-exporter` +
   Prometheus job `node-exporter`): host disk/inode/memory/CPU alerts (`Host*`,
   `NodeExporterDown`), a Grafana **Host (node-exporter)** dashboard row, and a disk-cleanup
   runbook + VPS sizing table in `docker/README.md`. Exporter is loopback-only, host mounts
   read-only.
8. Decide and sign off the managed providers for Phase 2 (Postgres, Kafka, object storage).

### 11.5 Risks and tradeoffs

- **Single-broker Kafka in beta (RF=1).** A broker-disk loss loses un-consumed events. A hard stop of the
  host does not: the broker writes each batch to the disk before it answers
  (`KAFKA_LOG_FLUSH_INTERVAL_MESSAGES=1` in the hosted-beta overlay). *Mitigation:*
  the source of truth for produced events is the **transactional outbox in Postgres** (the relay sends rows
  that are not published yet; published rows stay for 7 days, but nothing sends them again by itself),
  and consumers are idempotent — so DB backups substantially bound the blast radius. Still, treat
  RF≥3 as a **public-prod blocker**.
- **Shared managed Postgres cluster for 10 logical DBs.** Saves cost but is a shared failure domain and
  shared connection budget. *Mitigation:* ADR-PP-01A defaults to **two** clusters (parking/PostGIS
  isolated); separate roles/DBs (isolation preserved), PgBouncer, and split out hot DBs
  (parking/analytics) if load demands. One-cluster use requires the ADR exception contract.
- **10 JVMs are memory-hungry.** Beta on one VPS may be RAM-bound. *Mitigated (P1.5):* per-container
  `mem_limit` ceilings are now set with heap pinned to 65 % of each limit (media-service 50 %) and `ExitOnOutOfMemoryError`;
  total ceilings ≈ 15.8 GB → 24 GB host recommended (16 GB minimum). See
  [`runtime-sizing.md`](../operations/runtime-sizing.md). Scale the box or move to Option B if load grows.
- **`X-Forwarded-For` spoofing** if the proxy hop isn't locked down → bypassed rate limits / poisoned
  logs. *Mitigation:* explicit trusted-proxy config (a blocker, listed above).
- **MinIO single-node** has no redundancy. *Mitigation:* move to managed S3-compatible before public prod.
- **Operational complexity is real.** Even the beta requires someone to own backups, TLS renewal
  (automated via ACME), and alert response. Be honest: there is no zero-ops path for a 10-service
  event-driven system — the plan minimizes, not eliminates, that burden.

### 11.6 Smart Return privacy note

Smart Return V1 is opt-in only. `user-service` owns the saved home area and current-day
return plan; `notification-service` only claims due checks and does not persist home
coordinates. V1 does not perform continuous GPS tracking, background location collection,
or ML/routine inference. Home coordinates are sensitive personal data: do not log them,
do not send them to analytics, and do not expose them in notification copy.

Smart Return is release-gated. Public user APIs and internal scheduler claim/complete
APIs return `SMART_RETURN_DISABLED` (404) unless `PARKIO_SMART_RETURN_ENABLED=true`.
The scheduler also requires `PARKIO_SMART_RETURN_SCHEDULER_ENABLED=true`, and the SPA
does not render the profile UI unless it is built with `VITE_SMART_RETURN_ENABLED=true`.

Return checks use a retryable claim model: due work moves to
`RETURN_CHECK_IN_PROGRESS` with `today_return_check_claimed_at` and
`today_return_check_claim_expires_at`. The scheduler completes the check only after the
parking-search/notification decision is persisted. Expired in-progress claims can be
retried, while completed checks and sent notifications remain single-day idempotency
guards.

A check is handed out until the end of the return's day, so after an outage it can have its turn
hours after the planned return. When that is more than `PARKIO_SMART_RETURN_RETURN_CHECK_MAX_LATE`
(60m) ago, the check ends without a search and without a notice: the user is home. It counts in
`parkio_smart_return_return_checks_too_late_total`. The plan is completed as after a check that
found nothing, so the apps tell the two apart by the time: `todayReturnCheckCompletedAt` is then
more than 60 minutes after `todayExpectedReturnAt`.

A completion applies only to its own claim (#787). Each claimed check carries its claim's
instant (`claimedAt`, as stored, to the microsecond), and the scheduler sends it back with
the completion. user-service applies the completion only while that claim is still the
plan's current claim. Otherwise it ignores the completion and changes nothing:
- After an edit or a new answer, the changed plan gets its own check when it is due.
- After a newer claim, a completion for the older claim is ignored, and the plan keeps the
  newer claim's check.

A superseded check may already have sent its notification: only its completion is ignored.
An expired claim stays current until the plan is claimed again, so a slow check's completion
still applies. A completion without `claimedAt`, from an older notification-service, applies
as before.

The V1 scheduler uses the configured `PARKIO_SMART_RETURN_SCHEDULER_ZONE` (default:
`Europe/Istanbul`) for the morning prompt. user-service reads the same variable to date
each answer and plan, so set it to the same value for both services:
- `smart_return_today_date` is the day of a plan's return, or the day of another answer. A
  plan's return check runs only on or before that day.
- `smart_return_answered_date` is the day an answer was given (#770). Moving the return time
  of a plan still on its way back keeps it; any other return time is a new answer (#780). A
  row without it counts for `smart_return_today_date`.
- Whether a user has answered for a day follows `UserPreference.answersFor`, in both the
  morning-prompt claim and the "today" state the apps read. See "Once a day" below.

A "left by car" return may be at most 7 days ahead (#780). The apps also compare
`todayDate` with the device's local day. Per-user timezone support is intentionally a
future enhancement. Production follow-up: add field-level encryption for exact home
coordinates before broad public launch if the deployment does not already provide
equivalent database encryption controls.

#### Smart Return morning prompt (#732)

notification-service's `SmartReturnScheduler` sends each Smart Return user one morning prompt a
day. It runs every 5 minutes from 08:00 to 10:55 in `PARKIO_SMART_RETURN_SCHEDULER_ZONE`:
- **Batches.** Each run claims due users from user-service in batches until a batch comes back
  short. A claim names the last user of the batch before (`after`), and user-service goes on behind
  them instead of passing over everyone it handed out already (DB-14). A run's first claim names no
  one: a user who became due since the last run can stand anywhere. The run claims no more after
  `PARKIO_SMART_RETURN_MORNING_PROMPT_MAX_BATCHES` batches (1,000
  users with the defaults), or once it has run for `PARKIO_SMART_RETURN_MORNING_PROMPT_RUN_BUDGET`
  (60s). The next run goes on with the rest. The bounds exist because a run holds the one thread of
  the Smart Return scheduler, which the return checks share.
- **The batch in progress.** A run always finishes the batch it claimed, so a run can last up to
  the budget plus one batch. A slow user-service stretches a batch: each prompt's locale lookup can
  wait out its 2s read timeout, so a batch of 100 can take about 200s.
- **Once a day.** user-service marks each user it hands out for the day, in the claim's
  transaction, so a later run, a retried one or a second replica never prompts a user twice on a
  day. It also skips a user who has already answered for that day (#757, #770), so the push does
  not ask what is already answered. That is either an answer given that day in the app or on web
  ("left by car", "not by car" or a cancel), whatever the return time, or a plan still on its way
  back that returns that day or later. Moving the return time of a plan still on its way back is
  not a new answer (#780). A plan's return day opens once its return check completes, so a trip
  back after midnight is asked about again that morning. The apps' in-app prompt follows the same
  rule through the "today" state that user-service returns. A tap on the return notification
  opens mobile's map on the return outcome, parking near home, before that prompt. The outcome
  ends when the visitor closes it or leaves the map, when the app goes to the background, or when
  the local day changes (#780).
- **Late users.** A user who becomes eligible during the window is prompted at the next run.
- **Lost prompts.** user-service commits the day mark before it answers, so these users get no
  prompt that day, and none of them gets a duplicate:
  - a user whose prompt fails. It counts in `parkio_smart_return_scheduler_failures_total`; the
    run prompts the rest of the batch, then claims no more, and the next run goes on;
  - the rest of the batch in progress when notification-service stops during a run, for example
    on a restart or a deploy between 08:00 and 10:55;
  - a whole batch whose claim response is lost after user-service committed it.

  While notification-service's database is down, each run marks one batch whose prompts all fail.

| Property | Env var | Default | Meaning |
|----------|---------|---------|---------|
| `parkio.smart-return.scheduler.morning-prompt-cron` | `PARKIO_SMART_RETURN_MORNING_PROMPT_CRON` | `0 */5 8-10 * * *` | When the morning prompt runs |
| `parkio.smart-return.scheduler.batch-size` | `PARKIO_SMART_RETURN_SCHEDULER_BATCH_SIZE` | `100` | Users per claim, for the prompt and the return checks; 1 to 500 |
| `parkio.smart-return.scheduler.morning-prompt-max-batches` | `PARKIO_SMART_RETURN_MORNING_PROMPT_MAX_BATCHES` | `10` | Claims per morning run; 1 to 100 |
| `parkio.smart-return.scheduler.morning-prompt-run-budget` | `PARKIO_SMART_RETURN_MORNING_PROMPT_RUN_BUDGET` | `60s` | Time after which a run claims no more; above 0 and at most 5m |
| `parkio.smart-return.scheduler.return-check-max-late` | `PARKIO_SMART_RETURN_RETURN_CHECK_MAX_LATE` | `60m` | How long after the planned return a return check still looks for spots; above 0. Both apps say that a check "could not be made in time" by a fixed 60 minutes of their own (`SmartReturnCard.tsx`, `todayCheck.ts`): change those with it |

notification-service refuses to start with a value out of these bounds. `docker/docker-compose.apps.yml`
maps these variables from the host `.env` into the container, with the same defaults;
`scripts/slack_biz/deploy/civo/validate-compose-integration.sh` fails if the two drift apart.

`parkio_smart_return_morning_prompt_runs_capped_total` counts the runs that stopped with users
possibly left, by `reason`: `batches` at the batch bound, `time` at the time budget. A capped run
that the schedule follows the same day logs at INFO, since the next run goes on with the rest. A run
with no run left that day logs a WARN when it stops before a batch comes back short, at a bound
(#756) or on a failure (#769): the users it leaves get no prompt today. That run also counts in
`parkio_smart_return_morning_prompt_last_runs_stopped_early_total`, by `reason` (`batches`, `time`
or `failure`), and the `SmartReturnMorningPromptUsersLeft` alert fires for the next 24 hours. After
a bound, raise the batch size or the bound, or set a longer budget; after a failure, fix its cause.
A last run whose first claim fails saw no user (#779). It counts as `failure` only if users that an
earlier run left due that day are still due, as far as notification-service knows: that run stopped
with a full batch, and no later batch came back short. Otherwise it counts as `first_claim`, which
the alert leaves out: possibly no one was due. notification-service keeps this in memory, and each
replica knows only its own runs. So after a restart, for example a redeploy at 10:52 after a capped
10:50 run, a failed first claim at 10:55 counts as `first_claim`, and neither alert fires.
`parkio_smart_return_morning_prompt_runs_failed_total` counts the runs with a failure, once per run,
and `SmartReturnMorningPromptFailuresRepeated` fires when two runs fail within 2 days. Neither alert
fires for a capped run earlier in the window; the [alert response
runbook](../operations/alert-response-runbook.md#smartreturnmorningpromptusersleft) covers both. A
run also stops, and counts a failure, when a claim hands out a user it has already seen; it never
prompts that user twice.

#### Smart Return real-stack smoke procedure

Run this before enabling Smart Return for a hosted-beta cohort:

1. Start the full Docker stack and confirm gateway, user-service, parking-service,
   notification-service, PostgreSQL, Redis, Kafka, and Prometheus are healthy.
2. Create a test user through the gateway and authenticate normally.
3. Enable Smart Return through `/api/v1/users/me/smart-return/settings` with a saved
   home area and notifications enabled.
4. Answer the same-day prompt with `left-by-car` and an expected return time near enough
   that `expected_return_at - reminder_lead_minutes` is due.
5. Trigger or wait for the notification-service return-check scheduler.
6. Verify `parking-service` is called for real nearby availability; do not seed fake
   availability unless the test environment explicitly creates real test spots through
   the normal parking APIs.
7. Verify exactly one Smart Return notification row/event is created when spots exist,
   no notification is created when no reliable spots exist, and expired
   `RETURN_CHECK_IN_PROGRESS` claims retry only after `today_return_check_claim_expires_at`.
8. Restart notification-service during an in-progress claim and verify the expired claim
   retries and then completes without duplicates.
9. Inspect service logs and metrics: trace/correlation ids should be present, exact home
   coordinates must not appear in logs, metrics, analytics, or notification payloads.

The scripted version is `scripts/smart-return-smoke.sh`. It uses normal gateway APIs,
requires an existing real nearby spot, waits for the scheduler, verifies exactly one
`SMART_RETURN_AVAILABLE` notification row, checks for duplicate notification rows, and
greps service logs for the exact smoke coordinates.

<!-- WP-06.2B.1 -->
WP-06.2B restored-stack verification is TECHNICALLY_VERIFIED_SIGNOFF_REQUIRED on LOCAL_REPRESENTATIVE evidence (wp062b-20260728211226). Human sign-off remains NOT_REVIEWED; WP-06.3 is NOT_ELIGIBLE; production readiness is not claimed. See docs/operations/wp-06-02b-1-evidence-finalization-signoff-preparation.md.

<!-- WP-06.2B.2 -->
WP-06.2B restored-stack verification final-state evidence: TECHNICALLY_VERIFIED_SIGNOFF_REQUIRED on LOCAL_REPRESENTATIVE run `wp062b2-20260729073440` (historical `wp062b-20260728211226` preserved). Human sign-off remains NOT_REVIEWED; WP-06.3 is NOT_ELIGIBLE; production readiness is not claimed. See docs/operations/wp-06-02b-2-final-state-reexecution-signoff-gate.md.
