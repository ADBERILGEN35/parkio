# Upgrading the edge proxy (Caddy)

Caddy is the only container with public ports. It ends TLS for the web, API and media hosts, holds their
certificates and sets the client address that the rate limits use. This page has the steps for a new version
and what the last one changed.

| | Image | Contents |
| --- | --- | --- |
| Before | `caddy@sha256:af32e97399febea808609119bb21544d0265c58a02836576e32a2d082c262c17` | 2.8.4 (June 2024), Alpine 3.20 |
| Pinned now | `caddy@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0` | 2.11.9 (November 2026), Alpine 3.24 |

Both are the official `caddy` image without extra modules. The digest stands in two files: as the pin in
`docker/docker-compose.infra-release-pins.yml` and as the default of `CADDY_IMAGE` in
`docker/docker-compose.hosted-beta.yml`. The production file set applies the second file after the pins, so the
default decides there too; `scripts/test-canonical-production-file-set.sh` fails when the two differ. A
`CADDY_IMAGE` line in the host env file would win over both, so there must be none.

## What 2.11.9 changes

The same 313 requests went to both versions, with the committed Caddyfile, the limits of production at that time
(96 MB, half a CPU, read-only root, one capability) and a stub in place of the gateway, the web container and
MinIO. Status, headers, bodies and what reached the stub were compared. Both versions turn the Caddyfile into the
same configuration. Unchanged: page, API and media answers, CORS, the forwarded headers and the client address,
the blocked paths, the redirect from HTTP, 502 while a container behind the proxy is away, certificates.

| Case | 2.8.4 | 2.11.9 |
| --- | --- | --- |
| Every proxied answer | | adds `Via: 1.1 Caddy`; it names the software, so the Caddyfile removes it like `Server` |
| Request to the containers behind the proxy | | carries `Via: 1.1 Caddy` too; none of them reads it |
| Body whose `Content-Length` is over the cap | up to the cap reaches the gateway, then 413 | 413 before anything reaches the gateway |
| Body over the cap without a length | counted while it streams, then 413 | the same |
| Upload that stalls for more than a minute | waits | ends with 504 (502 over HTTP/2) |
| Request headers | up to 1 MB | about 20 KB, then 431 (the gateway itself stops at 8 KB) |
| Client that sends half a request, or reads nothing of an answer | waits | closed after a minute |
| `Host` of dots only, empty or with a slash | answered | 400 |
| Header names with `_` or `.` | passed on | dropped (no client of ours sends one) |
| Range request of a browser | the range of a compressed copy, which a browser cannot use | a plain 206 |
| Answer without compression | no `Vary` | `Vary: Accept-Encoding` |
| `woff2` files | compressed once more | sent as they are |
| TLS key exchange | X25519 | X25519MLKEM768 where the client has it, else X25519 |
| Memory while six browsers ask for 60 files each at the same moment | 89 MB of 96 MB | 54 MB of 96 MB |

A slow answer of the gateway and a pause within an answer are not affected by the new time limits (tested with
75 seconds).

## Memory

The container has 256 MB, 96 MB before this upgrade. With 96 MB the kernel stopped both versions (exit 137) during
this burst: 30 connections with 20 pages each, nine browsers with 30 files each and three photos of 10 MB, all at the
same moment. With 256 MB both answer every request of it (peak 187 MB with 2.11.9, 223 MB with 2.8.4), and 2.11.9
also answers 2.7 times as much. `GOMEMLIMIT` is not set: 2.11.9 reads the limit of its container and takes 90 % of it
(`GOMEMLIMIT is updated` in its log).

## Applying it on the host

The certificates stay in the `caddy-data` volume; both versions use the same files, so no new certificate is
ordered in either direction.

HTTPS is away on all three hosts for a few seconds, and for up to half a minute while somebody loads something large
over a slow line: the old container takes no new connections from the moment it is stopped, but gives running transfers
up to 20 seconds (`stop_grace_period`) before the new one starts. With one slow download it was 26 seconds, in both
versions. Only an outage that lasts longer is a failure.

1. In the deploy tree with the new pin, pull the image. **This comes before any other start from that tree:** the
   wrapper never pulls, and it refuses to start any service while one pinned image is missing on the host.

   ```bash
   cd /opt/parkio
   export PARKIO_ENV_FILE=docker/.env.azure-hosted-beta DOCKER_CONFIG=/home/<account>/.docker  # the account that is signed in: ls /home/*/.docker/config.json
   grep -n '^CADDY_IMAGE=' "$PARKIO_ENV_FILE"    # no output, see above
   NEW="$(./scripts/parkio-prod-compose.sh config --images | grep '^caddy@')"
   OLD="$(docker inspect parkio-caddy --format '{{.Config.Image}}')"
   echo "from $OLD to $NEW"
   docker pull "$NEW"
   docker run --rm --network none --entrypoint caddy "$NEW" version    # v2.11.9
   ```

2. Replace only Caddy. The new container also gets the checked-out Caddyfile and the memory limit, so no restart is
   needed for them.

   ```bash
   ./scripts/parkio-prod-compose.sh --dry-run up -d --no-build --no-deps caddy
   ./scripts/parkio-prod-compose.sh up -d --no-build --no-deps --wait --wait-timeout 60 caddy
   ```

3. Check it:

   ```bash
   docker inspect parkio-caddy --format '{{.Config.Image}} {{.State.Health.Status}} restarts={{.RestartCount}} memory={{.HostConfig.Memory}}'
   docker logs parkio-caddy 2>&1 | grep -c '"msg":"obtaining certificate"'    # 0
   for host in <web host> <api host> <media host>; do
     curl -sS -o /dev/null -D - "https://$host/" | grep -i -E '^(HTTP|server:|via:)'
   done
   ```

   The memory is 268435456 bytes. The web host answers 200, the API host 401 or 404 (the gateway), the media host 403 (Caddy itself), and no line
   starts with `server:` or `via:`. Then sign in once in the web app and upload one photo.

## Way back

The old image stays on the host until the next upgrade; do not prune it. Without a change to the deploy tree, in the
shell of [Commands on the production host](../../HOSTED-BETA-RUNBOOK.md#commands-on-the-production-host) (a new one also
lacks the sign-in at the registry) and with `OLD` as step 1 printed it after `from` (in a new shell it is empty: set it
again):

```bash
printf 'services:\n  caddy:\n    image: %s\n' "${OLD:?set it to the image that step 1 printed}" > /root/parkio-caddy-back.yml &&
./scripts/parkio-prod-compose.sh -f /root/parkio-caddy-back.yml up -d --no-build --no-deps --wait --wait-timeout 60 caddy
```

2.8.4 runs with the current Caddyfile (`-Via` finds nothing to remove there). `cap_add: [NET_BIND_SERVICE]` has to
stay as long as 2.8.4 is the way back: its binary does not start without that capability. If 2.8.4 is to stay, a
pull request puts its digest back into the pin file, with the digest of 2.11.9 in the `# previous:` line; without it
the next start of Caddy from the deploy tree brings 2.11.9 again.

## The next version

1. Take a release that has been out for at least a week, and the digest of the multi-platform index of its Alpine
   tag: `docker buildx imagetools inspect caddy:<version>-alpine`.
2. Read the release notes since the pinned version for header rules, `encode`, `request_body`, the headers of
   `reverse_proxy`, time limits, automatic HTTPS and `trusted_proxies` (none may be set, see `docker/README.md`).
3. Change the pin with its `# previous:` line, the default in `docker/docker-compose.hosted-beta.yml` and the first
   table of this page. `runtime-validation.yml` then runs the whole stack behind the new version and checks the page
   policy, the media host and the headers that name the software.
