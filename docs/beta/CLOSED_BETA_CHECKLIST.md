# Parkio Closed Beta — Checklist

> **History: the plan of June 2026 for 5–10 testers who each run the stack on their own machine.** Parkio runs at
> https://app.parkio.dev today, with registration closed. For a local stack use
> [`docker/BETA_RUNBOOK.md`](../../docker/BETA_RUNBOOK.md); this page is only the short list to it.

---

## 1. Maintainer preflight

Do this once before inviting testers, on a clean checkout:

- [ ] Docker Desktop running; `docker info` succeeds.
- [ ] `docker/.env` created from `.env.example` and `PARKIO_JWT_PRIVATE_KEY_PEM` set
      (see runbook §2). `.env` is git-ignored — never commit it.
- [ ] `.env` contains the `POSTGRES_AIVALIDATION_*` block (older copies predate it).
- [ ] Infra and apps boot healthy with the commands of runbook §3 (Docker Desktop needs
      `--scale node-exporter=0`); no container stuck `Restarting`.
- [ ] The test accounts exist (runbook §6): registration is closed by default.
- [ ] Gateway health: `curl http://localhost:8080/actuator/health` → `{"status":"UP"}`.
- [ ] JWKS via gateway: `curl http://localhost:8080/api/v1/auth/.well-known/jwks.json`
      returns a `keys` array.
- [ ] MinIO bucket ready: `docker logs parkio-minio-setup` shows `bucket 'parkio-media' ready`.
- [ ] Frontend runs: `cd frontend && pnpm install && pnpm dev` → <http://localhost:5173>.
- [ ] Manual happy-path passes once (login → upload → create → approve → photo → verify/claim).
- [ ] (Optional) `pnpm test`, `pnpm e2e`, `pnpm build` all green.
- [ ] Decide how testers connect: each runs locally, or you share one host (note the
      `host.docker.internal` photo caveat below if remote).

## 2. Tester setup

- [ ] Install Docker Desktop and Node.js ≥ 24.15 (+ `corepack enable`).
- [ ] Clone the repo (or receive the shared bundle).
- [ ] Follow `docker/BETA_RUNBOOK.md` §2–§3 (env + start the stack).
- [ ] Start the frontend (`pnpm dev`) and open <http://localhost:5173>.
- [ ] Keep the feedback template ([`TESTER_FEEDBACK_TEMPLATE.md`](TESTER_FEEDBACK_TEMPLATE.md)) handy.

## 3. Env checklist (the things that actually break startup)

- [ ] `PARKIO_JWT_PRIVATE_KEY_PEM` — **set** (empty → login/register fail).
- [ ] `PARKIO_CORS_ALLOWED_ORIGINS=http://localhost:5173`.
- [ ] `PARKIO_MEDIA_STORAGE_ENDPOINT=http://host.docker.internal:9000`.
- [ ] `PARKIO_GATEWAY_INTERNAL_SECRET` — present (template default is fine locally).
- [ ] `POSTGRES_AIVALIDATION_*` present (port 5440).
- [ ] Frontend `VITE_API_BASE_URL` — default `http://localhost:8080/api/v1` (only override if needed).

## 4. Smoke checklist (each tester, ~20–30 min)

The steps are in the runbook, §4: sign in, look at profile and map, create a spot, approve it as the moderator,
see its photo, then verify and claim it with a second account.

## 5. Known caveats (expected — not bugs)

- **Provisioning delay:** brief `ACCOUNT_NOT_ACTIVE`/404 for 1–5 s right after register.
- **Lowercased emails:** stored lowercase; use lowercase in SQL.
- **`host.docker.internal` photos:** signed photo URLs resolve in-browser on Docker
  Desktop (Win/Mac); on Linux or some locked-down networks they may not.
- **First build slow:** ~5–6 min (10 Java services compile in Docker).
- **OpenStreetMap tiles** need internet.
- **Fresh DB = empty map:** create a spot first.

## 6. Rollback / cleanup

```powershell
cd docker
docker compose -f docker-compose.yml -f docker-compose.apps.yml down     # stop, keep data
docker compose -f docker-compose.yml -f docker-compose.apps.yml down -v   # wipe all volumes (fresh start)
```

To reset just the data (fresh accounts/spots) use `down -v`, then start again.

## 7. What to report

Use [`TESTER_FEEDBACK_TEMPLATE.md`](TESTER_FEEDBACK_TEMPLATE.md). For every issue include:

- **What you did** (step) and **what happened** vs. expected.
- **Severity** (Blocker / Major / Minor / Cosmetic).
- **traceId** from any on-screen error message (the UI shows it).
- **Screenshot** of the UI state.
- **Logs** if a service misbehaved:
  `docker compose -f docker-compose.yml -f docker-compose.apps.yml logs <service> --tail 80`.
- Your **environment** (OS, Docker Desktop version, browser).

Do **not** report the items in §5 (known caveats) as bugs.
