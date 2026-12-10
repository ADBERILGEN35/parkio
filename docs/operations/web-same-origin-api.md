# Same-origin API on the web host

Owner decision D-F4 (2026-12-10). The web app moves from calling the API on the API host
(`https://<PARKIO_DOMAIN>/api/v1`) to calling it on its own host
(`https://<PARKIO_WEB_DOMAIN>/api/v1`). Same origin means no CORS preflight for the browser and
a refresh cookie that the web host's pages can use.

## Release 1: the edge route (this change)

`docker/caddy/Caddyfile` serves `https://<web host>/api/*` through the snippet
`parkio_gateway_api`, the same one the API host imports: compression, the body caps (25MB
upload, 1MB elsewhere), the API security headers, the blocked actuator paths, and the proxy to
`gateway-service:8080` with `X-Parkio-Edge-Relay: 1` and without client `Forwarded`/
`X-Forwarded-Prefix`/`-Port`/`-Ssl`. The SPA's page headers (CSP, Permissions-Policy) are not
sent on API responses. Every other path of the web host is unchanged. The Compose validator
(`scripts/validate-hosted-beta-compose.sh`) refuses a Caddyfile where the two hosts do not
share the snippet.

What changes for a client after release 1:

- a browser or script can call any gateway route on the web host as well; the gateway answers
  exactly as on the API host (authentication, rate limits keyed by the same client address,
  CORS from the same allow-list, the same 404 for paths it does not route);
- a password login made on the web host sets the refresh cookie as a host-only cookie of the
  web host; the published web app does not use that route yet, so no cookie appears there until
  release 2;
- `/api` paths in any letter case (`/API/v1/...`) now reach the gateway and get its JSON 404
  instead of the SPA page.

What does not change: the API host, the media host, the bundle the web image serves
(`VITE_API_BASE_URL` stays on the API host), the gateway, auth and their configuration. The
path matcher sees the cleaned path, so `/api/../actuator/info`, `//api/...` and encoded dot
segments that leave `/api/` go to the SPA, not to the gateway.

The preflight accepts both `VITE_API_BASE_URL` forms from release 1 on: on the API host
(`PARKIO_DOMAIN`), or exactly `https://<PARKIO_WEB_DOMAIN>/api/v1`.

### Applying release 1 on the host

The deploy's `docker compose up -d` does **not** apply a Caddyfile-only change: Caddy gets the
file as a single read-only bind mount, runs without `--watch`, and its service model does not
change, so Compose leaves the running container alone. A `caddy reload` inside the container is
not enough either: when git rewrites the file, a single-file bind mount can keep the old inode.
After the deploy tree is updated:

1. Restart Caddy (a few seconds without HTTPS on all three hosts):

   ```bash
   docker restart parkio-caddy
   ```

2. Check that Caddy runs the checked-out file (from the deploy tree, `/opt/parkio`):

   ```bash
   cd /opt/parkio
   sha256sum docker/caddy/Caddyfile | cut -c1-64
   docker exec parkio-caddy sha256sum /etc/caddy/Caddyfile | cut -c1-64   # must be equal
   ```

3. Check both hosts. An unrouted API path gets the gateway's JSON answer with the same status on
   both; the SPA would answer `200 text/html`:

   ```bash
   for host in <api host> <web host>; do
     curl -sS -o /dev/null -w "$host %{http_code} %{content_type}\n" "https://$host/api/v1/edge-check"
     curl -sS -o /dev/null -w "$host actuator %{http_code}\n" "https://$host/actuator/info"
   done
   ```

   The two `edge-check` lines must match (same status, `application/json`). `actuator` is 404
   on the API host and `200 text/html` on the web host: `/actuator` is outside `/api`, so the web
   host answers it with the SPA page, as before. That is expected, not a failure. The web host's
   `/` still answers the SPA with its CSP header.

## Release 2: the web build switch (later, after release 1 is live)

1. Confirm release 1 on the running host: `curl -sS https://<web host>/api/v1/...` of a public
   route answers like the API host, and `https://<web host>/api/actuator/info` is 404.
2. Change `VITE_API_BASE_URL` in the bake env to `https://<web host>/api/v1`. The release
   tooling must accept it first (`guard-hosted-beta-web-bake.sh`, `web-candidate-evidence.sh`,
   the release workflow); that is a separate change.
3. Build and publish the web image as usual.

Order matters: release 2 before release 1 sends every web request to the SPA, which answers
HTML, and the web app stops working.

**Each web user signs in once more after release 2.** The refresh cookie was set on the API
host; the web host cannot send it, so the first refresh after the switch fails and the user
sees the sign-in page. Nothing else is lost. Mobile apps keep using the API host and are not
affected.

## Rollback

- Release 2: rebuild or redeploy the previous web image (API host address). Users who signed in
  on the web host sign in once more.
- Release 1: only after release 2 is rolled back. Check out the previous Caddyfile in the deploy
  tree, then run the three steps of "Applying release 1 on the host": `docker restart
  parkio-caddy`, compare the two checksums, and curl both hosts. After the rollback the web
  host's `edge-check` line is `200 text/html` (the SPA) and the API host's is unchanged.
