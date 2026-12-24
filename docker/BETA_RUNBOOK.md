# Parkio — Local Beta Tester Runbook

Run the full Parkio stack (backend + gateway + frontend) locally and exercise the
core beta loop. This is a **local development** setup — never reuse these values or
ports in production.

---

## 1. Prerequisites

- **Docker Desktop** (Engine 25+, Compose v2) — running before you start.
- **Node.js ≥ 24.15** and **pnpm** through `corepack enable` (the version is in `frontend/package.json`)
  for the frontend dev server.
- **Java is NOT required** for the Docker path — each service image builds itself
  via the Gradle wrapper inside Docker.
- Internet access on first run (Docker pulls base images; the map uses OpenStreetMap tiles).

---

## 2. Environment setup (one time)

From the repo root:

```powershell
cd docker
Copy-Item .env.example .env
```

### Generate the JWT signing key (required)

`auth-service` signs RS256 access tokens; without a private key it cannot mint
tokens and **login/register fail**. Generate a PKCS#8 RSA key and put it in `.env`
as a double-quoted value with `\n` escapes.

If you have OpenSSL:

```powershell
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 > jwt_key.pem
```

No OpenSSL? Use the Docker image instead:

```powershell
docker run --rm alpine/openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 > jwt_key.pem
```

Then fold it into `.env` (PowerShell):

```powershell
$pem = (Get-Content jwt_key.pem) -join "\n"
(Get-Content .env) | ForEach-Object {
  if ($_ -match '^PARKIO_JWT_PRIVATE_KEY_PEM=') { "PARKIO_JWT_PRIVATE_KEY_PEM=`"$pem`"" } else { $_ }
} | Set-Content .env -Encoding ascii
Remove-Item jwt_key.pem
```

### Other `.env` values (defaults are fine locally)

- `PARKIO_GATEWAY_INTERNAL_SECRET` — has a local-dev default.
- `PARKIO_CORS_ALLOWED_ORIGINS=http://localhost:5173` — matches the Vite dev server.
- `PARKIO_MEDIA_STORAGE_ENDPOINT=http://host.docker.internal:9000` — host embedded in
  signed photo URLs; must be reachable from your browser (see caveats).
- DB passwords / `MINIO_ROOT_PASSWORD` / `GRAFANA_ADMIN_PASSWORD` — local-dev defaults.

> The template already includes per-service Postgres settings, including
> `POSTGRES_AIVALIDATION_*` (port 5440). If you copied an **older** `.env`, re-copy it
> or add the `POSTGRES_AIVALIDATION_*` block or the stack will refuse to start.

---

## 3. Start the stack

```powershell
cd docker

# Infrastructure (databases, Redis, Kafka, MinIO, observability)
# node-exporter needs a Linux host: with Docker Desktop it stops the whole start, so leave it out
docker compose up -d --scale node-exporter=0
docker compose ps          # wait until all show "healthy"

# Application services + gateway (first build ~5-6 min — it compiles 10 services)
# Prefer --build so jars never lag git. For SHA-tagged deploy/rollback on a VPS, use
# ../scripts/deploy-hosted-beta.sh (see HOSTED-BETA-RUNBOOK.md).
docker compose -f docker-compose.yml -f docker-compose.apps.yml up -d --build --scale node-exporter=0
docker compose -f docker-compose.yml -f docker-compose.apps.yml ps
```

Give Spring ~30-60 s after the containers report "Up" before hitting the API. App
containers now carry an Actuator **readiness** healthcheck, so `docker compose ps` shows
`(healthy)` only once a service is actually accepting traffic — wait for that, not just
"Up". The gateway intentionally starts after auth/user become healthy.

> **Deploying to a real VPS (hosted beta)?** Add the third overlay last:
> `-f docker-compose.hosted-beta.yml`. It adds the Caddy TLS proxy, makes everything but
> Caddy private, and applies per-container memory/CPU/PID **ceilings**. Host sizing,
> the resource table, the JVM memory model and graceful-shutdown behaviour are in
> [`docs/operations/runtime-sizing.md`](../docs/operations/runtime-sizing.md) — budget
> **8 vCPU / 24 GB RAM** (16 GB minimum with observability off-box).

### Frontend (separate terminal)

```powershell
cd frontend
pnpm install
pnpm dev
```

Open <http://localhost:5173>.

---

## 4. Core beta smoke checklist (browser)

Registration is closed by default, also here (`REGISTRATION_CLOSED`). Create three accounts first with the seed
script in [section 6](#scripted-seed-full-test-accounts-user--moderator--admin): two times USER (run it again with
another `PARKIO_REAL_USER_EMAIL`) and one MODERATOR.

1. **Login** as the first user.
2. **Profile** loads (Impact Hub).
3. **Map** loads; allow geolocation or enter coordinates.
4. **Upload a photo + Create a spot** (use a real image; the same image twice is
   rejected as a duplicate).
5. **Approve it** within 30 minutes: in a private window sign in as the moderator, open `/admin/moderation` and
   approve the spot. No photo check runs by default (`PARKIO_AI_VISION_PROVIDER=heuristic`), so every spot waits for
   a person; after 30 minutes it ends as "Review failed".
6. **Spot detail** opens and the **photo renders** via a signed URL. The spot is on the map for 10 minutes.
7. **Second user**: login, then **Verify** and **Claim** the spot.
8. **Gamification** points update (owner earns points for upload/verify/claim).

### To try registering

Set `PARKIO_REGISTRATION_MODE=open` and `PARKIO_EMAIL_VERIFICATION_LOG_TOKEN=true` in `docker/.env`, then recreate
auth-service with one file more, because only that file passes the mode on:

```powershell
docker compose -f docker-compose.yml -f docker-compose.apps.yml -f docker-compose.auth-registration-env.yml up -d --no-deps auth-service
docker logs parkio-auth-service-1 --since 5m   # after registering: the link that the mail would hold
```

Nobody sends a mail on a local stack: open the link from the log, wait 1-5 seconds (the profile is made over Kafka),
then log in.

---

## 5. Smart Return controlled-beta gate

Smart Return V1 is hidden and disabled unless all release gates are enabled:

- backend API: `PARKIO_SMART_RETURN_ENABLED=true`
- notification scheduler: `PARKIO_SMART_RETURN_SCHEDULER_ENABLED=true`
- web UI build: `VITE_SMART_RETURN_ENABLED=true`

For hosted beta these are present in `docker/.env.hosted-beta.example`; keep them off
for general local beta unless explicitly validating Smart Return.

### Real-stack Smart Return smoke

Prerequisites:

1. Full app stack is healthy.
2. `PARKIO_SMART_RETURN_ENABLED=true` and
   `PARKIO_SMART_RETURN_SCHEDULER_ENABLED=true` are set before starting
   `user-service` and `notification-service`.
3. The frontend was built with `VITE_SMART_RETURN_ENABLED=true`.
4. A real, normal parking spot exists near the chosen home coordinates. Do not fake
   availability for this smoke.
5. You have a bearer token and auth user id for an ACTIVE test user.

Run:

```bash
export SMART_RETURN_SMOKE_TOKEN='eyJ...'
export SMART_RETURN_SMOKE_USER_ID='00000000-0000-0000-0000-000000000000'
export SMART_RETURN_HOME_LAT=38.4237
export SMART_RETURN_HOME_LNG=27.1428
export SMART_RETURN_HOME_LABEL='Smart Return smoke area'
PARKIO_ENV_FILE=docker/.env ./scripts/smart-return-smoke.sh
```

The script verifies:

- Smart Return API is reachable through the gateway.
- Existing real nearby parking availability is returned.
- Smart Return can be enabled with a saved home area.
- `left-by-car` stores a due return time.
- notification-service scheduler creates exactly one `SMART_RETURN_AVAILABLE`
  notification row.
- no duplicate notification appears after another scheduler interval.
- service logs do not contain the exact home latitude and longitude.

If the script fails because no nearby spots exist, create a real test spot through the
normal upload/create flow first, then rerun the smoke.

---

## 6. Grant a MODERATOR / ADMIN role

An administrator gives MODERATOR on the user's page under `/admin/users`; the first administrator needs SQL. The
account has to exist already (emails are stored **lowercased**):

```powershell
docker exec parkio-postgres-auth psql -U parkio_auth -d parkio_auth -c "INSERT INTO auth_user_roles (user_id, role_id) SELECT u.id, r.id FROM auth_users u, roles r WHERE u.email='you@example.com' AND r.name='MODERATOR' ON CONFLICT DO NOTHING;"
```

Use `ADMIN` instead of `MODERATOR` for admin. **Log out and back in** to get a token
carrying the new role, then `/moderation` and `/analytics` open.

### Scripted: seed full test accounts (USER / MODERATOR / ADMIN)

For real-stack E2E (or just to get pre-verified elevated accounts), use the idempotent
seed script instead of the manual SQL above. It creates ACTIVE, email-verified accounts
with the exact role set, hashing the password in-DB (pgcrypto BCrypt) so it is never
printed or passed on a command line:

```bash
export PARKIO_REAL_USER_EMAIL=user@real-e2e.parkio.local      PARKIO_REAL_USER_PASSWORD='<unique-password-from-your-secret-store>'
export PARKIO_REAL_MODERATOR_EMAIL=moderator@real-e2e.parkio.local PARKIO_REAL_MODERATOR_PASSWORD='<unique-password-from-your-secret-store>'
export PARKIO_REAL_ADMIN_EMAIL=admin@real-e2e.parkio.local    PARKIO_REAL_ADMIN_PASSWORD='<unique-password-from-your-secret-store>'
PARKIO_ENV_FILE=docker/.env ./scripts/seed-real-e2e.sh   # Git Bash, from the repo root
```

Re-run any time (idempotent); add `--update-passwords` to reset a password. Tidy up the
data a run creates with `./scripts/cleanup-real-e2e.sh` (`--accounts` also drops the
users). Both refuse `--target production` unless `PARKIO_CONFIRM_PRODUCTION=I_UNDERSTAND`.
See `frontend/README.md` §"Real-stack E2E" for details.

---

## 7. Known caveats

- **Provisioning delay:** immediately after register, `/auth/me` and other calls may
  return `ACCOUNT_NOT_ACTIVE`/404 for 1-5 s until the `UserRegistered` event is
  consumed. Wait/refresh — it self-resolves.
- **Lowercased emails:** `Foo@Example.com` is stored as `foo@example.com`; use the
  lowercase form in SQL.
- **`host.docker.internal` signed URLs:** photo URLs embed `host.docker.internal:9000`.
  This resolves in the **browser** on Docker Desktop (Windows/Mac). On Linux hosts (or
  some locked-down Windows networks) it may not resolve — add a hosts entry or override
  `PARKIO_MEDIA_STORAGE_ENDPOINT`.
- **First build is slow** (~5-6 min) because all 10 Java services compile in Docker.
- **OpenStreetMap tiles** need internet; offline = blank map (the rest still works).
- **Empty map on a fresh DB:** there are no seeded spots — create one first.
- **ai-validation-service** checks every photo of a spot. With a real provider it publishes a photo of a
  parking place, refuses by itself one that is clearly no parking scene or unusable (confidence of at
  least 0.95) and sends the rest to a person. The local default (`PARKIO_AI_VISION_PROVIDER=heuristic`) calls no provider.

---

## 7. Cleanup

```powershell
cd docker
docker compose -f docker-compose.yml -f docker-compose.apps.yml down    # stop, keep data
docker compose -f docker-compose.yml -f docker-compose.apps.yml down -v # stop + delete all volumes (fresh start)
```

---

## 8. Troubleshooting

**Gateway health**

```powershell
curl http://localhost:8080/actuator/health        # expect {"status":"UP",...}
```

**JWKS through the gateway** (confirms gateway↔auth + that the JWT key loaded)

```powershell
curl http://localhost:8080/api/v1/auth/.well-known/jwks.json   # expect a "keys" array
```

**Service logs** (substitute the service name)

```powershell
docker compose -f docker-compose.yml -f docker-compose.apps.yml logs gateway-service --tail 80
docker compose -f docker-compose.yml -f docker-compose.apps.yml logs auth-service --tail 80
docker compose -f docker-compose.yml -f docker-compose.apps.yml ps
```

**MinIO check** (bucket should exist and be private)

```powershell
curl http://localhost:9000/minio/health/live      # expect HTTP 200
docker logs parkio-minio-setup                     # "MinIO bucket 'parkio-media' ready."
```
MinIO console: <http://localhost:9001> (`MINIO_ROOT_USER` / `MINIO_ROOT_PASSWORD`).

**Kafka / profile-provisioning wait**

If `/users/me` 404s right after register, the `UserRegistered` event hasn't been
consumed yet. Wait a few seconds and retry. To inspect:

```powershell
docker compose -f docker-compose.yml -f docker-compose.apps.yml logs user-service --tail 50
docker compose -f docker-compose.yml -f docker-compose.apps.yml logs kafka --tail 30
```

**Login/register failing with token errors** — almost always a missing/invalid
`PARKIO_JWT_PRIVATE_KEY_PEM`. Re-check section 2, then recreate auth-service:

```powershell
docker compose -f docker-compose.yml -f docker-compose.apps.yml up -d auth-service
```

**A service restart-loops** — check its log tail for `Connection refused` (its
database/dependency isn't ready or isn't wired). Confirm the matching
`postgres-*` container is healthy.
