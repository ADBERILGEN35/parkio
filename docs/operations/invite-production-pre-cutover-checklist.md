# Invite-production canonical pre-cutover checklist

> Kept as history: the installation on Azure of August 2026. Parkio left Azure in November 2026; production today: [HOSTED-BETA-RUNBOOK.md](../../HOSTED-BETA-RUNBOOK.md).

This is the only `PROD-DEPLOY-01A` cutover checklist. A checked item requires
current evidence from the exact candidate SHA. Completing it does not authorize
DNS switching, data migration, traffic, or invitations.

## Candidate and CI

- [ ] Candidate SHA is recorded and equals `origin/api`.
- [ ] Backend CI: SUCCESS.
- [ ] Backend Integration: SUCCESS.
- [ ] Security CI: SUCCESS; secret, dependency, and container scans have no
  current unwaived HIGH/CRITICAL.
- [ ] Backup Restore Drill: SUCCESS.
- [ ] Observability Validation: SUCCESS.
- [ ] Frontend CI: SUCCESS, including `MapPage.test.tsx`.
- [ ] Staging verification: SUCCESS; no `gradlew` permission failure.
- [ ] Chaos/runtime/performance gates triggered by the candidate are green.

## Managed data plane

- [x] PostgreSQL 16 Flexible Server is `Ready`, private-only, FQDN-based, and
  uses a delegated subnet/private DNS.
- [x] PITR retention is 30 days; HA is explicitly deferred for invite only.
- [x] Ten empty logical DBs, ten runtime roles, and ten separate migration roles
  exist without cross-database grants.
- [x] `verify-full` negotiated TLS 1.3 from the application VM.
- [x] PostGIS 3.6.1, SRID 4326, GiST, and `ST_DWithin` synthetic proof passed.
- [ ] Exact Flyway latest versions for all ten services are recorded with no drift.
- [ ] All DB-backed Spring services boot healthy; at minimum auth, user,
  parking, and gateway show Flyway/Hikari success without local Postgres.
- [ ] Managed connection count stays inside the 60-connection invite budget.

## Secrets and privacy

- [x] Key Vault and VM managed identity are provisioned; generated first-party
  secrets are present without committed values.
- [ ] Operator supplies ACME contact, MapTiler, Resend, and Slack values;
  env renderer passes without printing values.
- [ ] Web-only invite push policy is explicit: delivery disabled, provider
  `noop`, and no Expo token required or provisioned.
- [ ] Rotation procedure is operator-reviewed.
- [ ] Account-erasure flag is ON, all eight handlers/topic/coordinator/tombstone/
  backup-ledger/replay/`AccountErasureStuck` paths are present.
- [ ] A disposable synthetic account passes create -> data -> erase -> login
  blocked -> data gone/anonymized.

## Runtime and edge

- [x] Host is 4 vCPU / 32 GiB with 256 GiB data disk; Docker/Compose are healthy.
- [ ] Prometheus, Alertmanager, Grafana, node/service/provider/backup metrics,
  and Azure PostgreSQL metrics are live.
- [ ] Safe Alertmanager acceptance delivered one FIRING and one RESOLVED to the
  real operator Slack receiver; human visually confirms both.
- [ ] External probes allow only 443 and reject service, DB, monitoring, Kafka,
  Redis, and MinIO internal/admin ports.
- [ ] CORS is exactly `https://app.parkio.dev`; forwarded scheme/host and trusted
  proxy semantics pass; no credentialed wildcard.
- [ ] Controlled Level-B registration is explicitly `PARKIO_REGISTRATION_MODE=closed`
  in auth-service (Compose fail-closed; not application-default alone).
- [ ] Public actuator info is explicitly
  `PARKIO_GATEWAY_PUBLIC_ACTUATOR_INFO_ENABLED=false` on gateway-service;
  loopback identity smoke on `127.0.0.1:8080/actuator/info` remains internal-only;
  public edge must not expose diagnostic actuator info. Pre-reviewer guards:
  `validate-invite-production-edge.sh` and `assert-invite-production-public-surface.sh`.
- [ ] DNS remains unchanged in 01A; certificate/renewal configuration is ready
  for the separately authorized 01B DNS window.
- [ ] `docker/docker-compose.invite-dark.yml` is dropped from the compose set
  before public DNS cutover. It is a dark-acceptance affordance: it publishes the
  gateway on loopback and sets `PARKIO_GIT_SHA`, which `/actuator/info` serves as
  `deployment.gitSha` for loopback peers. Removing the overlay closes the
  loopback endpoint. Public-surface flag remains `false` for Level-B.
- [ ] Immutable web build contains the production API URL, no hosted-beta URL or
  debug flag, and is tied to the candidate SHA/digest.

## Backup, providers, and policy

- [ ] The backup payload is installed at
  `/opt/parkio/invite-production-backup/` and its
  `MANIFEST.sha256` verifies against the deployed SHA recorded in `VERSION`.
- [ ] The application runtime root `/opt/parkio/invite-production` still owns
  `current/`, `releases/`, and `acceptance/`; it was never used as the scheduler
  installer destination.
- [ ] No persistent production `.env` exists on the VM (the scheduler renders one
  per run into `/dev/shm` and shreds it).
- [ ] `parkio-invite-backup.timer` is enabled as the only scheduler.
- [ ] One real production-mode synthetic/empty backup proves managed TLS, ten
  encrypted DB artifacts, MinIO copy, manifest/checksum, offsite OAuth upload,
  success metric, and healthy paging.
- [ ] IZUM and ISPARK safe GET/provider probes pass from the production VM.
- [ ] ANPARK, KONYA, KAYSERI, OSM import, shadow, evaluation, rollup, learned
  ranking, and AI ranking authority are OFF.
- [ ] Ranking is exactly `DETERMINISTIC_V1`; recommendations and intended invite
  features are ON.

## Deployment and window

- [ ] Repository-native deploy workflow accepts exact SHA, builds SHA-tagged
  images, records image IDs, injects Key Vault secrets, excludes local Postgres,
  runs health/smoke, and stores a secret-free manifest.
- [ ] Manifest records SHA, tag/IDs, environment, time, DB identity, Flyway
  versions, feature flags, rollback reference, and workflow/operator identity.
- [ ] Rollback reference is recorded and both rollback boundaries are reviewed.
- [ ] Disposable smoke account exists; no personal/operator account is used.
- [ ] Maintenance/cutover window is separately approved.
- [ ] Operator explicitly authorizes PROD-DEPLOY-01B. Do not infer this from all
  other boxes being checked.
