# Invite-production foundation

> Kept as history: the installation on Azure of August 2026. Parkio left Azure in November 2026; production today: [HOSTED-BETA-RUNBOOK.md](../../HOSTED-BETA-RUNBOOK.md).

This is the dedicated controlled-invite target created by `PROD-DEPLOY-01A`.
It is not hosted-beta, is not public production traffic, and must remain dark
until separately authorized `PROD-DEPLOY-01B`.

## Environment and domains

- environment: `invite-production`
- resource group / region: `rg-parkio-invite-production-we` / West Europe
- web: `app.parkio.dev`
- API: `api.parkio.dev`
- media: `media.parkio.dev`
- current traffic policy: no DNS changes and no app/API/media cutover in 01A

Option A consequences:

- DNS: the existing three names eventually switch to the invite edge during
  01B; 01A creates no public DNS record.
- CORS: the sole credentialed browser origin is `https://app.parkio.dev`; no
  wildcard is permitted.
- certificates: Caddy is the renewal mechanism, but public certificate issuance
  cannot be accepted until DNS authorization/routing is performed in 01B. The
  01A dark runtime therefore does **not** start Caddy at all: its automatic
  HTTPS would open production Let's Encrypt orders for api/app/media.parkio.dev
  while those names still resolve to hosted-beta, which cannot validate and
  burns the failed-validation budget 01B needs. See "Dark runtime and Caddy".
- web build: `VITE_API_BASE_URL=https://api.parkio.dev/api/v1` is immutable in
  the candidate image.
- auth callbacks and transactional links: `https://app.parkio.dev`; provider
  callback consoles must be reviewed in the cutover window.
- mobile: no mobile production release or callback scheme is added by 01A. The
  native client remains outside this invite boundary unless separately approved.

## Network topology

The diagram below is the **01B** (post-cutover) topology. During 01A the stack
runs dark: Caddy is not started, nothing binds beyond loopback, and the only
acceptance endpoint is `http://127.0.0.1:8080`.

```text
Internet
  -> Azure Standard public IP
  -> app-subnet NSG: TCP 443 only
  -> Caddy TLS edge                     (01B only; not started in 01A dark mode)
       -> web
       -> gateway-service
            -> internal Docker services only

VM app subnet 10.42.1.0/24
  -> private DNS
  -> delegated PostgreSQL subnet 10.42.2.0/24
       -> PostgreSQL private address 10.42.2.4:5432
```

There is no public SSH rule. Ports 8081-8089, 5432, 6379, 9092, 9000/9001,
9090/9093, and 3000 have no Azure public allow rule. The database has
`publicNetworkAccess=Disabled`; internal clients use its FQDN, never an IP.

App-subnet NSG `nsg-parkio-invite-app` (IaC in `main.bicep`) allows Internet
inbound TCP **443** (`Allow-Https-From-Internet`, priority 100) and TCP **80**
(`Allow-Http-From-Internet`, priority 110). Port 80 exists only for a later
public-edge package (ACME HTTP-01 + HTTP→HTTPS redirect). NSG allow does not
mean a listener exists, Caddy is running, ACME is authorized, or DNS has moved.
Those remain separately gated; public edge stays dark until those gates pass.

### Scoped NSG deployment (PROD-DEPLOY-01B-03C2)

Canonical NSG rules are defined once in `infra/azure/invite-production/modules/app-nsg.bicep`
and consumed by both `main.bicep` (full foundation) and `nsg-only.bicep` (scoped).
Operator path: `scripts/azure/provision-invite-production-nsg.sh` (`--validate`,
`--what-if`, future `--apply --confirm PROD-DEPLOY-01B-03C3`). Full-foundation
what-if may show unrelated deferred drift; scoped what-if targets only
`nsg-parkio-invite-app`.

**Deferred (not remediated in 03C2):** `INVITE-PRODUCTION FOUNDATION DRIFT
RECONCILIATION` — role assignments, subnet `privateEndpointNetworkPolicies` /
service endpoints, VM disk metadata, PostgreSQL property payloads, NIC/public-IP
payload differences, storage/blob property differences.

## Provisioned resources

The reproducible definition is `infra/azure/invite-production/main.bicep`.
The 2026-08-17 deployment created:

- VM `vm-parkio-invite-prod`, `Standard_E4bds_v5` (4 vCPU / 32 GiB), Ubuntu
  24.04, Trusted Launch, 128 GiB OS plus 256 GiB Premium SSD data disk;
- VNet `vnet-parkio-invite-prod`, app subnet, PostgreSQL delegated subnet,
  private DNS zone `invite.parkio.postgres.database.azure.com`;
- PostgreSQL `pg-parkio-invite-jcvgwc`, version 16, General Purpose
  `Standard_D2ds_v5`, 128 GiB auto-grow, 30-day PITR, HA disabled;
- Key Vault `kvparkioinvjcvgwc`, RBAC, purge protection, 90-day soft delete,
  subnet firewall default-deny;
- GRS backup storage `stparkioinvjcvgwc`, OAuth-only, TLS 1.2 minimum,
  versioning and 30-day delete retention, container
  `invite-production-backups`, subnet firewall default-deny.

No resource is shared with the hosted-beta VM or its data. The older
`rg-parkio-backups/stparkiobakwesteu` account is not used by this foundation.

## Managed PostgreSQL acceptance

The application VM proved the following on 2026-08-17:

- FQDN resolution to private `10.42.2.4`;
- libpq `sslmode=verify-full` using
  `/opt/parkio/certs/azure-postgres-root.crt`;
- TLS 1.3 / `TLS_AES_256_GCM_SHA384`;
- ten logical databases;
- ten runtime roles with no superuser, database-create, or role-create rights;
- ten separate migration roles that own only their service database/schema;
- PostGIS 3.6.1 pre-provisioned in `parkio_parking`;
- transactional SRID 4326 + GiST + `ST_DWithin` synthetic proof.

Spring uses the runtime role through Hikari and the migrator through
`SPRING_FLYWAY_USER/PASSWORD`. The managed overlay fixes Hikari at four maximum
and one minimum idle connection per service.

Connection budget:

- Hikari: 10 x 4 = 40
- Flyway startup reserve: 10
- backup/operator/monitoring reserve: 10
- invite budget: 60

Services must be started in controlled batches to avoid all ten Flyway pools
opening at once.

## Secrets and injection

Generated first-party credentials are in Key Vault and never in Git, images, or
workflow artifacts. This includes JWT signing material, gateway/waitlist
secrets, runtime/migration database passwords, Redis, Kafka, MinIO, Grafana, and
backup encryption material. The VM uses a system-assigned identity with Key
Vault Secrets User and Storage Blob Data Contributor.

`scripts/azure/render-invite-production-env.py` writes the ignored runtime env
atomically with mode 0600 and suppresses values. Rotation is: create a new Key
Vault version, rematerialize env, restart only dependent services, verify, then
disable the old version after the overlap window.

Operator-provided values remain mandatory: ACME contact email, MapTiler public
key, Resend API key, and the real Slack webhook. Mobile is outside the invite
boundary, so push delivery is explicitly disabled with the noop provider and no
Expo token is required. The renderer fails closed and writes no env file when
any required operator value is absent.

## Runtime, observability, and backup policy

The invite profile runs application services, Kafka, Redis, MinIO, ClamAV,
Prometheus, Alertmanager, Grafana, node-exporter, blackbox-exporter, and
kafka-exporter. The observability interfaces bind internally/loopback; only the
TLS edge is public. PostgreSQL provider metrics are available through Azure
Monitor and the VM identity has read-only resource discovery.

`BACKUP_PRODUCTION_MODE=1` requires encryption and offsite upload. The only
orchestrator is `parkio-invite-backup.timer`:

- daily at 02:30 UTC, persistent, randomized by up to ten minutes;
- local encrypted staging under `/var/backups/parkio`;
- all ten managed databases plus MinIO objects;
- OAuth upload to `invite-production-backups`;
- 14-day artifact retention plus 30-day blob delete protection/versioning;
- Prometheus textfile success/failure metrics; operations owner is Parkio on-call.

The scheduler runs from a versioned operational payload at
`/opt/parkio/invite-production-backup/`, installed by
`scripts/azure/install-invite-production-backup-scheduler.sh`. That payload is
the backup execution closure and nothing else — it is not a repository checkout —
and it records the revision it came from in `VERSION` plus checksums in
`MANIFEST.sha256`.

The three storage boundaries are deliberately disjoint:

- `/opt/parkio/invite-production` is the application runtime root and owns
  `current/`, `releases/`, and `acceptance/`;
- `/opt/parkio/invite-production-backup` is scheduler code only;
- `/var/backups/parkio` contains successful local backup data, while
  `invite-production-backups` is the production offsite container.

Never pass the application runtime root (or one of its children) as the backup
installer destination. The installer rejects runtime markers, symlink/traversal
paths, protected parents, transient paths, and the backup-data root before it
stages or removes anything.

There is deliberately **no persistent production `.env` on the VM**. Each
scheduled run calls `scripts/azure/invite-production-backup-run.sh`, which
authenticates with the VM managed identity, renders the env from Key Vault into
`/dev/shm` at mode 0600, runs the canonical backup, and shreds the env on every
exit path (success, failure, or signal). The run fails closed if Key Vault is
unreachable, a secret is missing, or the rendered env has the wrong mode.

Installing the payload never enables the timer. Enablement is an explicit
backup-acceptance step:

```bash
sudo scripts/azure/install-invite-production-backup-scheduler.sh          # install/upgrade
sudo scripts/azure/install-invite-production-backup-scheduler.sh --enable # enable at acceptance
sudo scripts/azure/install-invite-production-backup-scheduler.sh --disable # rollback
```

## Feature policy

ON: core auth, municipal discovery, IZUM, ISPARK, recommendations, Saved Places,
Favourites, Recents, account erasure, and deterministic ranking.

OFF: ANPARK, KONYA, KAYSERI, OSM import until an operator import is approved,
ranking shadow/evaluation/rollup, learned ranking, AI ranking authority, and
unfinished provider experiments.

The exact strategy is `DETERMINISTIC_V1`; defaults are not relied on.

## Dark runtime and Caddy

PROD-DEPLOY-01A deploys a **dark** runtime: the stack runs on
`vm-parkio-invite-prod` while `api.parkio.dev`, `app.parkio.dev` and
`media.parkio.dev` still resolve to the hosted-beta VM.

`docker/caddy/Caddyfile` enables Caddy's automatic HTTPS against production
Let's Encrypt for exactly those three names. Starting Caddy in dark mode would
therefore emit public ACME orders the runtime cannot validate — an externally
visible side effect of a supposedly dark deploy, and one that consumes the
Let's Encrypt failed-validation budget the 01B cutover depends on.

Caddy is consequently **excluded from the invite-production runtime and
required-healthy lists** and declared in `PARKIO_DISABLED_SERVICES`, so the
omission is explicit and lands in the deploy manifest. Nothing in dark
acceptance needs it: no service declares `depends_on: caddy`, smoke never
contacts it, and the dark endpoint is `gateway-service` on `127.0.0.1:8080`.
Omitting it makes the no-ACME property structural rather than configurational —
the ACME client is never started, so no config edit or overlay-ordering change
can re-enable issuance.

`docker/caddy/Caddyfile` itself is unchanged: automatic HTTPS for all three
hostnames remains intact, and 01B starts Caddy normally by deploying without the
dark runtime-set restriction.

`scripts/assert-invite-dark-acme-isolation.sh` enforces both halves and runs
from `scripts/deploy-invite-production.sh` before anything starts, so the deploy
fails closed rather than issuing a certificate request. It is source/config
inspection only — it never resolves DNS, opens a socket, or contacts an ACME
directory. Regression coverage lives in
`scripts/test-invite-dark-acme-isolation.sh`.

## HA and retained risk

HA is **deferred with accepted risk** for the tiny invite and is not closed.
Loss of the single VM or single Flexible Server can cause an outage until Azure
repair/operator recovery. Zone-redundant HA is mandatory before broad public
access.

## Cost and retention decision

Current monthly estimate: VM EUR 255.00, PostgreSQL compute EUR 135.78, and
EUR 30-60 for disks, database storage, GRS backup, public IP, and monitoring;
total EUR 421-451. The DSv5 VM family had zero subscription quota, so the
quota-available EBDSv5 SKU was selected.

These are intended production-foundation resources and are retained awaiting
cutover authorization. They are not disposable acceptance resources. Any future
destroy operation requires an explicit plan covering backup retention and Key
Vault purge protection.

## Canonical gates

The single authoritative readiness checklist is
[`invite-production-pre-cutover-checklist.md`](invite-production-pre-cutover-checklist.md).
The prepared, unexecuted cutover and rollback procedures are
[`invite-production-cutover-runbook.md`](invite-production-cutover-runbook.md)
and [`invite-production-rollback-runbook.md`](invite-production-rollback-runbook.md).

## PROD-DEPLOY-01B-01 public edge source foundation

`PROD-DEPLOY-01B-01` adds source-only contracts for Level B (public-edge
controlled invite). Nothing in this package starts Caddy, issues ACME
certificates, opens NSG ports, or mutates production.

### Edge mode (`PARKIO_INVITE_EDGE_MODE`)

| Mode | Default | Caddy | Gateway publish | ACME |
|------|---------|-------|-----------------|------|
| `dark` | yes (legacy) | absent / disabled | `127.0.0.1:8080` | not authorized |
| `public` | no (01B-02+) | staged / disabled until ACME gate | loopback until cutover | requires `PARKIO_INVITE_ACME_AUTHORIZED=true` |

Unknown values fail closed. Validation:
`./scripts/validate-invite-production-edge.sh`.

### Registration (`PARKIO_REGISTRATION_MODE`)

| Mode | invite-production default | Behaviour |
|------|-------------------------|-----------|
| `closed` | yes (explicit) | registration denied |
| `invite` | future cohort | opaque single-use hashed invite required |
| `open` | never by default; only with an explicit `PARKIO_REGISTRATION_MODE=open` (hosted-beta) | canonical open registration |

Invite-production edge overlays (`invite-dark`, `invite-public`, inherited by
`invite-public-staged`) map `PARKIO_REGISTRATION_MODE` with Compose
fail-closed `${…:?}` interpolation. Level-B requires the resolved value
`closed`. Missing the env key fails Compose resolution before the human
reviewer; the application default alone is not sufficient for public cutover
(PROD-DEPLOY-01B-03B). Pre-reviewer guards:
`./scripts/validate-invite-production-edge.sh` and
`./scripts/assert-invite-production-public-surface.sh`.

Invite tokens: Flyway `V22__create_registration_invites.sql`, SHA-256 hash at
rest, atomic consume in the same transaction as user creation. Operator
creation: `./scripts/create-registration-invite.sh` with required
`PARKIO_INVITE_UI_LANG=tr|en` so `REGISTER_URL` includes `lang=` (internal route
only; disabled unless `PARKIO_REGISTRATION_INVITE_CREATION_ENABLED=true`). It
asks from inside the auth-service container (`PARKIO_AUTH_CONTAINER`, default
`parkio-auth-service-1`), because no service port is published. Do not
rely on persisted browser language for invite cohort registration.

PRIV-001 synthetic harness: `PARKIO_REGISTRATION_PRIV001A_SYNTHETIC_BYPASS`
allows `priv001a-*@priv001a.parkio.invalid` only when explicitly enabled.

With `PARKIO_REGISTRATION_INVITE_CREATION_ENABLED=true`, auth-service refuses to
start unless `PARKIO_REGISTRATION_INVITE_OPERATOR_TOKEN` is a real secret.
- **Refused:** an empty token, an example-env placeholder (the examples' value, or
  any `REPLACE_ME_…` value), or one shorter than 32 characters
  (`InviteOperatorTokenStartupCheck`, #287 review I3).
- **The message** names the setting and the reason, never the value.

All three invite-production models (dark, public-staged, public) include
`docker/docker-compose.auth-registration-env.yml` after the managed-DB overlay
and before the edge overlay (F-INV-1, owner decision 2026-10-05). It passes
auth-service the invite settings, each off by default:
- `PARKIO_REGISTRATION_INVITE_CREATION_ENABLED` (`false`);
- `PARKIO_REGISTRATION_INVITE_OPERATOR_TOKEN` (empty);
- `PARKIO_REGISTRATION_INVITE_TTL` (`P7D`).
The invite edge overlays pass `PARKIO_REGISTRATION_PRIV001A_SYNTHETIC_BYPASS`
(`false`); the canonical models do not pass it. An explicit value in the env
file reaches auth-service; before this, these four never did and auth always
used its defaults. The edge overlay's `:?` mapping still makes
`PARKIO_REGISTRATION_MODE` required. `scripts/test_registration_default_closed.py` renders
every model, with the defaults and with an explicit opt-in. The staged release
must carry the overlay (`scripts/stage-invite-production-release.sh`).

### Trusted proxy and HSTS

- `PARKIO_TRUSTED_PROXIES`: empty in dark mode; Docker/proxy CIDRs when Caddy
  fronts the gateway in public mode.
- `PARKIO_HSTS_HEADER_VALUE`: initial public cutover uses `max-age=86400` (no
  preload / includeSubDomains by default).
- `PARKIO_GATEWAY_PUBLIC_ACTUATOR_INFO_ENABLED`: Level-B invite-production sets
  `false` explicitly on gateway-service (fail-closed Compose `${…:?}`). That
  blocks unauthenticated `/actuator/info` on the public (non-loopback) surface.
  Loopback identity smoke on `127.0.0.1:8080` remains allowed via
  `PublicEndpoints` when the peer is loopback. Hosted-beta is unchanged.

### Runtime identity (`/actuator/info`)

Gateway surfaces non-secret deployment identity at `/actuator/info`:

| Field | Env | Required value |
|-------|-----|----------------|
| `deployment.environment` | `PARKIO_ENVIRONMENT` | `invite-production` |
| `deployment.gitSha` | `PARKIO_GIT_SHA` | exact deploy SHA |

All invite-production edge overlays that start `gateway-service` must map both
variables into the container:

- `docker-compose.invite-dark.yml`
- `docker-compose.invite-public.yml` (inherited by `invite-public-staged`)

Dark loopback smoke (`scripts/smoke-hosted-beta.sh`) and public-staged
acceptance read identity on `http://127.0.0.1:8080/actuator/info`. Public edge
cutover keeps `/actuator/info` off the internet-facing surface via
`PARKIO_GATEWAY_PUBLIC_ACTUATOR_INFO_ENABLED=false` — identity wiring does not
make that endpoint public to Caddy/Internet peers.

Regression guards:
`./scripts/assert-invite-production-runtime-identity.sh` and
`./scripts/assert-invite-production-public-surface.sh`.

### Resource budgets

| Profile | Continuous MiB | Caddy |
|---------|----------------|-------|
| `invite-production` (dark) | 15488 | absent |
| `invite-production-public` | 15744 continuous / 15872 configured | present |

Ceiling remains 16384 MiB. ClamAV >= 3072 MiB, Tempo >= 1024 MiB.

Resolved-compose certification:
`./scripts/assert-invite-production-edge-resource-budget.sh` produces
`invite-edge-resource-budget.json` with dark, public-candidate, and
public-staged profiles.

## PROD-DEPLOY-01B-02 dark-stage deploy

Production template default edge mode is `public` with
`PARKIO_INVITE_ACME_AUTHORIZED=false`. The `invite-public-staged` overlay keeps
loopback gateway acceptance while Caddy remains disabled. Live continuous memory
stays at 15488 MiB (23 services); the 15744 MiB public candidate applies only
after ACME authorization at cutover.

Deploy workflow inputs must be:
`invite_edge_mode=public`, `invite_acme_authorized=false`,
`registration_mode=closed`. Human approval on the `invite-production`
environment is required before any deploy mutation.

## PROD-DEPLOY-01B-03E public cutover deploy path

Three certified invite-production edge profiles exist:

| Profile | `PARKIO_INVITE_EDGE_MODE` | `PARKIO_INVITE_ACME_AUTHORIZED` | Caddy | Services | Memory |
|---------|---------------------------|----------------------------------|-------|----------|--------|
| dark | `dark` | `false` | disabled | 23 | 15488 MiB |
| public-staged | `public` | `false` | disabled | 23 | 15488 MiB |
| public-cutover | `public` | `true` | enabled | 24 | 15744 MiB |

`invite_acme_authorized=true` is never sufficient alone. Workflow dispatch
also requires:

- `registration_mode=closed`
- `cutover_authorization=PROD-DEPLOY-01B-03E-B`
- GitHub `invite-production` environment reviewer approval
- Authoritative DNS for `app/api/media.parkio.dev` resolving to the
  invite-production public IP (`pip-parkio-invite-prod`) before Caddy may start

Guards:

- `scripts/assert-invite-production-edge-guard.sh` — mode-aware dispatcher
- `scripts/assert-invite-public-cutover-deploy.sh` — public+Caddy contract
- `scripts/assert-invite-cutover-dns-authoritative.sh` — DNS precondition
- `scripts/attest-invite-production-deploy-dispatch.sh` — workflow dispatch
- `scripts/public-invite-smoke.sh` — post-cutover acceptance (opt-in)

Cutover operator sequence (human gates, not automated in source):

1. **Gate 1:** Hostinger DNS A records → invite-production public IP
2. Authoritative DNS verification (`dig @hermes.dns-parking.com`)
3. **Gate 2:** Workflow dispatch with `acme=true`, closed registration, and
   `cutover_authorization=PROD-DEPLOY-01B-03E-B`
4. Environment reviewer approval
5. Caddy starts, ACME issues certificates
6. `PARKIO_PUBLIC_SMOKE_CONFIRM=1 ./scripts/public-invite-smoke.sh`
7. Observation window — no invite until separate gate

Rollback `acme=false` restores public-staged profile (Caddy removed, staged
overlay restored) without DB rollback.
