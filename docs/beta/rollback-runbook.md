# Hosted-beta rollback runbook (R5.1)

> **Production:** with `PARKIO_DEPLOYMENT_PROFILE=azure-hosted-beta`, this script is a
> deprecated production path (owner decision B7, 2026-10-03). It still runs unchanged, and
> prints a warning. The supported production path is `scripts/parkio-prod-compose.sh` with
> `docker/compose.production.files`. See `docs/azure/AZURE-DEPLOYMENT-PROFILE.md`.
>
> **U13:** the production list pins every app service, so a live hosted-beta or azure-hosted-beta
> rollback with this script is refused (exit 3: nothing to re-point). Recover from a bad release with a forward fix, a deploy of
> corrected pins ([steps](../../HOSTED-BETA-RUNBOOK.md#rollback-checklist)). Committed migrations are forward-fix only (see "Every app service pinned" below).

Restore a previous hosted-beta deployment using an immutable `sha-<gitSha>` image
set recorded in a deploy manifest.

## Prerequisites

- The previous images still exist **locally** on the host (or have been pulled
  from GHCR if you publish images).
- A manifest file from a prior deploy, e.g.:
  - `deploy-artifacts/current.json` (before the bad deploy overwrote it — copy it first), or
  - `deploy-artifacts/deploy-<sha>-<timestamp>.json`

**Tip:** Before every deploy, copy `deploy-artifacts/current.json` to
`deploy-artifacts/previous.json` if you want a stable pointer (the deploy script
also embeds `previousManifest` when `current.json` exists).

## Rollback

```bash
PARKIO_ENV_FILE=docker/.env \
PARKIO_GATEWAY_URL=https://<PARKIO_DOMAIN> \
PARKIO_SMOKE_EXPECT_DIRECT_BLOCKED=1 \
./scripts/rollback-hosted-beta.sh \
  --manifest deploy-artifacts/deploy-<previous-sha>-<time>.json
```

Flags:

| Flag | Purpose |
|------|---------|
| `--dry-run` | Write rollback manifest only |
| `--skip-smoke` | Skip smoke after rollback |
| `--no-hosted-beta-overlay` | Local-dev only: roll back a deploy made with this flag (the three base compose files). Refused, exit 3, for an invite-production manifest and by `rollback-invite-production.sh` (F-INV-2) |

What the script does:

1. Reads `imageTag` / `gitSha` / `images` from the manifest
2. Verifies each `parkio/<service>:<imageTag>` exists locally
3. Sets `PARKIO_IMAGE_TAG` and runs `docker compose up -d` **without** `--build`
4. Waits for healthchecks
5. Runs smoke checks
6. Writes `deploy-artifacts/rollback-to-<sha>-<time>.json` and updates `current.json`

With the default hosted-beta profile (CL-F12), the model is `docker/compose.production.files`, rendered from this checkout. Steps 2 and 3 differ:

- **Built services.** For each service the list builds, the target manifest must record `parkio/<service>:<imageTag>`, and that image must be present. Otherwise the rollback refuses (exit 2) before it changes anything. The script then points the model's name for the service (`parkio-<service>`) at that image.
- **Pinned services.** The digest-pinned services keep this checkout's pins; a missing pin is pulled. A live rollback refuses (exit 3) before it changes anything when those pins differ from the deployed release's recorded `pinnedImages`, or when the record has none: a pinned image's migrations are recorded nowhere. To move a pin back, revert its pin file (for example `docker/docker-compose.web-release-pin.yml`) and deploy; committed migrations are forward-fix only, so that deploy is not an accepted rollback unless schema compatibility with the live databases is proven first. After a pin change merges, deploy before you roll back.
- **Every app service pinned (U13).** `docker/docker-compose.app-release-pins.yml` pins the six services the list used to build, so the list pins all eleven app services. A deploy then records no built image, and a rollback to it has nothing to re-point: the schema gate refuses it (exit 3, "the target manifest records no images") before it changes anything. A rollback from such a checkout to a deploy made before U13 is refused too (exit 3, "image plan builds no service"): it would re-point nothing and only rewrite the deployed release's record. Moving these pins is a forward deploy, under the forward-fix rule above.
- **Start.** `up -d --no-build`.
- **Older manifests.** A manifest written before CL-F12 recorded every app service. Its images for the pinned services are not used; since U13 that is every app service, so such a rollback is refused (exit 3).
- **A different file set.** When the target deploy rendered other compose files, the script prints a NOTE with both lists. That holds for the hosted-beta profile only.
  - With the invite-production profile, the rollback refuses a target whose `composeFiles` differs from its own list (F-INV-2), before it writes or starts anything.
  - See "Compose file list" in `docs/operations/invite-production-rollback-runbook.md`.
- **Schema gate (F-INV-3, owner decision 2026-10-05).**
  - **Live runs only.** Before it re-points or starts anything, a live rollback compares the deployed release's recorded `migrationVersions` with the target's, per re-pointed service and by script name. It refuses with exit 3 when the live schema has a script the target lacks ("the live schema is ahead of the rollback target"). Image rollback is not a database restore.
  - **The deployed release's record** is written by every deploy and rollback before it starts a release, outside the checkout, in one directory per host (`/var/lib/parkio/hosted-beta/deployed-manifest.json`; see the DR runbook). `deploy-artifacts/current.json` is not used.
  - **Record order.** The rollback records its target, with the pins that run, before it re-points or starts anything. If a later step fails before the start, the previous record is restored.
  - **Fail-closed.** The rollback is refused when that record is missing, unreadable or malformed, or its directory is not writable, so the first rollback after this change needs a deploy that recorded it.
  - **Dry runs** do not exercise the gate, and say so.
- **Web image.** The rollback runs the current web pin, so it is refused like the deploy until that pin moves to an image built from #198 or later (next section).

## Web images built before #198

From #261 on, the compose files give web a read-only root and an empty tmpfs at
`/etc/nginx/conf.d`. Images built from #198 on render their server config there at start. Older
images ship it in that directory, so the tmpfs would hide it and Caddy would answer 502. The conf.d
check (`scripts/lib/web_conf_d_guard.py`) therefore refuses such an image before anything starts
(`web conf.d check failed; nothing was started`):

- `scripts/parkio-prod-compose.sh` and `scripts/rollback-hosted-beta.sh` read the compose files of
  the checkout they run from. From a checkout that includes #261, a rollback of web to an image
  built before #198 is refused. That includes the "Rollback for this corrected pin" digest in
  `docker/docker-compose.web-release-pin.yml` while it predates #198.
- `scripts/rollback-invite-production.sh` renders the compose files staged in the target commit's
  runtime release. A release staged before #261 has no tmpfs there, so the check does not apply.

Supported paths:

- **Forward:** move web to an image built from #198 or later (the pin in
  `docker/docker-compose.web-release-pin.yml`, a release and pin action) and deploy it.
- **Back:** run the rollback from a checkout of the older release, before #261. Its compose files
  have no tmpfs at `/etc/nginx/conf.d`, so the older image starts with the config it ships.

The map guard's break-glass `PARKIO_SKIP_WEB_MAP_GUARD` does not skip this check: without a binding,
the check inspects the image the model names. The check has its own break-glass,
`PARKIO_SKIP_WEB_CONF_D_CHECK=I_ACCEPT_UNCHECKED_WEB_CONF_D`, off by default. Do not use it for this,
because it starts web without a server config.

## Web images built for another API (H2)

The rollback, the deploy and `scripts/parkio-prod-compose.sh` refuse a web image whose baked `VITE_API_BASE_URL` is not the one the env intends: web's `VITE_API_BASE_URL` build argument, on `PARKIO_DOMAIN` or on the web host's `/api/v1` ("web API endpoint check failed; nothing was started").
- **Not refused.** An image built for the other of these two addresses of the same environment. The web app moved from the API host to the web host (D-F4), and a rollback to an earlier image needs no env change: `docs/operations/web-same-origin-api.md`.
- **Why.** A web image built for another environment would send this deploy's users to that environment's API. That includes the production pin on a hosted-beta host.
- **No break-glass.** The check has none, and the map and conf.d break-glasses do not skip it.
- **The fix.** Start a web image built for this env's API, or correct the env's `VITE_API_BASE_URL` and `PARKIO_DOMAIN` if they are wrong.

## Production configuration on the hosted-beta profile

The rollback, like the deploy, refuses a configuration whose rendered model gives the edge a production hostname (`api.parkio.dev`, `app.parkio.dev` or `media.parkio.dev`).
- **Where it looks.** Caddy's `PARKIO_DOMAIN`, `PARKIO_WEB_DOMAIN` and `PARKIO_MEDIA_DOMAIN`, and web's CSP hosts, as Compose resolves them from the env file.
- **When it stops.** After the read-only `docker compose config` render, before anything changes ("…is a production hostname; the hosted-beta profile refuses production configuration").
- **Production.** Production runs through `scripts/parkio-prod-compose.sh`, which this check does not affect.
- **No override.** There is none (owner decision 2026-10-05).

## If images are missing

```bash
# If you publish to GHCR (vars.PUBLISH_IMAGES=true):
docker pull ghcr.io/<org>/parkio/gateway-service:sha-<fullsha>
# ...repeat per service, retag to parkio/<service>:sha-<fullsha>
```

Or re-checkout the old commit and run `./scripts/deploy-hosted-beta.sh` (that is a
**forward** deploy of old code, not a tag-only rollback).

## Verify

```bash
jq -r .gitSha deploy-artifacts/current.json
docker inspect parkio-gateway-service-1 \
  --format '{{ index .Config.Labels "org.opencontainers.image.revision" }}'
PARKIO_GATEWAY_URL=https://<PARKIO_DOMAIN> PARKIO_SMOKE_EXPECT_DIRECT_BLOCKED=1 \
  PARKIO_REAL_USER_PASSWORD='<from the secret store>' ./scripts/smoke-hosted-beta.sh
```

In production, after a forward fix: `PARKIO_DEPLOYMENT_PROFILE=azure-hosted-beta ./scripts/smoke-hosted-beta.sh --no-account`,
then sign in once in the app.

## Related

- [Hosted Beta Runbook](../../HOSTED-BETA-RUNBOOK.md)
- [Deploy runbook](./deploy-runbook.md)
