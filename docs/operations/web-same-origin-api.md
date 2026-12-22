# Same-origin API on the web host

Owner decision D-F4 (2026-12-10). The web app moves from calling the API on the API host
(`https://<PARKIO_DOMAIN>/api/v1`) to calling it on its own host
(`https://<PARKIO_WEB_DOMAIN>/api/v1`). Same origin means no CORS preflight for the browser and
a refresh cookie that the web host's pages can use.

## Release 1: the edge route (live since the 2026-12-12 release)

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
  web host; the web image of release 1 does not use that route yet, so no cookie appears there
  until release 2;
- `/api` paths in any letter case (`/API/v1/...`) now reach the gateway and get its JSON 404
  instead of the SPA page.

What release 1 does not change: the API host, the media host, the bundle the web image serves
(`VITE_API_BASE_URL` stays on the API host until release 2), the gateway, auth and their configuration. The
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

## Release 2: the web build calls the API on the web host

The bake file (`docker/web-hosted-beta.release-bake.env`) names `https://app.parkio.dev/api/v1`, so the
next web image that is built and deployed makes the switch. No service, database, Caddy or host env
change belongs to it.

What changes for users:

- **Each web user signs in once more.** The refresh cookie (`parkio_refresh`, host-only) was set on the
  API host, and the web host cannot send it. On the first page load with the new image the session
  restore gets 401 and a page that needs a session shows the sign-in page
  (`/login?return=<the page>`); after signing in, the user is back on that page. Pages that work
  without a session (Explore) stay open. The browser asks once: the failed restore is remembered, so
  there is no retry loop, also when the old cookie still exists on the API host.
- No CORS preflight: the API is on the page's own origin.
- Mobile apps, the marketing site's waitlist form and web pages that are already open keep using the API
  host. It stays as it is, with its CORS allow-list and its place in the pages' CSP.
- A page that is still open from the old image keeps working until it reloads. If the same browser opens
  the new image in another tab, the failed restore there also signs the old tab out, and a sign-in made
  in the old tab is asked for once more after its reload.
- **Signing out in the new image does not end the session from before the switch.** Its cookie belongs to the
  API host and is not sent to the web host, so that session stays valid on the server until it expires (30
  days without use). The new image cannot use it; an old open page and a rolled-back image can. "Sign out
  everywhere" ends it.

The pages send only their origin as the referrer (`<meta name="referrer" content="strict-origin">` in both
HTML entries). A same-origin request would otherwise carry the full page URL, with the one-time token of a
reset or verification link, to the edge and the gateway.

### Which address is accepted where

| Check | Accepts |
| --- | --- |
| Release and candidate builds (`release.yml`, `web-candidate-evidence.yml`, `scripts/ci/candidate-web-build-args.sh`, `scripts/web-candidate-evidence.sh`), `scripts/guard-hosted-beta-web-bake.sh` | only `https://app.parkio.dev/api/v1` in the bake file |
| Deploy guard (`scripts/lib/web_api_endpoint_guard.py`) | an image baked for either address of this environment, `https://<PARKIO_DOMAIN>/api/v1` or `https://<PARKIO_WEB_DOMAIN>/api/v1`, with either one in the env file; nothing else |
| Preflight | the same two forms in the env file |
| `pnpm release:flags` | mobile on the API host, web on the web host |

So the scripts can reach the host before the image, and the previous image still starts. To rebuild a
commit from before the switch, dispatch the candidate workflow from that commit's own ref: the current
build scripts refuse its bake file.

### Deploying release 2

1. Before the deploy, confirm release 1 on the running host with step 3 of "Applying release 1 on the host".
2. Deploy as usual: build and publish the web image from a commit that has the new bake file, pin it, update
   the deploy tree to the pin commit, then recreate `web` through `scripts/parkio-prod-compose.sh`. The deploy
   tree has to come first: the deploy guard of an earlier tree refuses the new image.
3. **Leave `VITE_API_BASE_URL` in the host env file as it is**, on the API host like
   `docker/.env.azure-hosted-beta.example`. It only feeds a build on the host and the
   deploy guard. The guard prints that the image uses the environment's other address, and starts it. An
   earlier deploy tree refuses an env file that names the web host, so a changed env file would block a
   rollback of the tree.

Order matters: a web image of release 2 on an edge without release 1 sends every API call to the SPA, which
answers HTML, and the web app stops working.

### Acceptance after the deploy

Read-only, from any machine:

```bash
web=https://app.parkio.dev; api=https://api.parkio.dev
# 1. The served bundle bakes the web host's address, once.
curl -fsS "$web/" | grep -o 'src="/assets/[^"]*\.js"' | cut -d'"' -f2 | while read -r entry; do
  for file in "$entry" $(curl -fsS "$web$entry" | grep -oE '[A-Za-z0-9_-]+-[A-Za-z0-9_-]+\.js' | sort -u | sed 's|^|/assets/|'); do
    curl -fsS "$web$file" 2>/dev/null | grep -oE 'VITE_API_BASE_URL:"[^"]*"'
  done
done | sort -u                    # exactly VITE_API_BASE_URL:"https://app.parkio.dev/api/v1"
# 2. Both hosts answer the API alike.
for host in "$web" "$api"; do
  curl -sS -o /dev/null -w "$host %{http_code} %{content_type}\n" "$host/api/v1/auth/.well-known/jwks.json"
  curl -sS -o /dev/null -w "$host %{http_code} %{content_type}\n" "$host/api/v1/edge-check"
done
```

In a browser that was signed in before the deploy, with the network panel open:

1. Reload a page that needs a session, for example `/my-spots`: the sign-in page appears once, and after
   signing in the browser is on that page again.
2. API calls go to `https://app.parkio.dev/api/v1/...`, there is no `OPTIONS` request, and none goes to
   `api.parkio.dev`.
3. Reload: still signed in. The `parkio_refresh` cookie of `app.parkio.dev` is `HttpOnly`, `Secure` and
   `SameSite=Strict`.
4. Upload a photo, open the map, sign out, and sign in again.
5. The mobile app still loads and refreshes its session (API host).

Watch the gateway's 401, 403 and 429 rates for an hour. One failed refresh and one sign-in per returning web
user is expected; a rate that keeps rising is not.

### What only a deploy can prove

- That returning browsers with a real API-host cookie land on the sign-in page and back.
- That the production edge passes the real client address for the web host (the per-address limits), and a
  photo upload of real size.

## Rollback

- **Release 2:** pin and start the previous web image (API host address). The deploy guard accepts it with the
  env file as it is; nothing else has to change. Browsers go back to the refresh cookie of the API host:
  - A browser that is signed in on the web host, or never opened the new image, goes back to the session from
    before release 2 while its API-host cookie is valid, **also when another account signed in on the web host
    in between**. On a shared computer, "sign out everywhere" of the earlier account ends that session.
  - A browser that opened the new image and is signed out there signs in once more.
  - The web host's cookie stays unused until it expires.
- **Release 1:** only after release 2 is rolled back. Check out the previous Caddyfile in the deploy
  tree, then run the three steps of "Applying release 1 on the host": `docker restart
  parkio-caddy`, compare the two checksums, and curl both hosts. After the rollback the web
  host's `edge-check` line is `200 text/html` (the SPA) and the API host's is unchanged.
