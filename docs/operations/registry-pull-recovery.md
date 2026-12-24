# Registry pull recovery (U14, CL-N03)

Production images live in the GitHub Container Registry (`ghcr.io/adberilgen35/parkio`). The eleven service images are
private; the MinIO pair is public, on purpose ([minio-upgrade-runbook.md](minio-upgrade-runbook.md#1-publish-the-images)).
After a host loss, a new host can start the pinned production set only if it can pull those
digests. This document is the inventory of what it must pull, the credential it uses, who holds
and renews that credential, and the proof that the credential alone is enough.

It does not cover the host's own deploy credential, a registry mirror, or GitHub being down.

## What a new host must pull

The inventory is derived, not maintained by hand:

```bash
scripts/registry-recovery-images.sh list
```

It reads `docker/compose.production.files`, takes every `image:` line that pins a
`ghcr.io/adberilgen35/parkio` digest (including the `${VAR:-default}` defaults of the base
compose file), adds `MINIO_IMAGE` and `MINIO_MC_IMAGE` from `docker/.env.example`, and refuses
(exit 3) if a pin file names an image without a digest. On the current `api` it lists thirteen
images:

| Image | Role | Pinned by |
|---|---|---|
| `auth-service@sha256:…` | auth | `docker/docker-compose.auth-release-pin.yml` |
| `web@sha256:…` | web SPA | `docker/docker-compose.web-release-pin.yml` |
| `gateway-service@sha256:…`, `media-service@sha256:…`, `parking-service@sha256:…` | GMP services | `docker/docker-compose.gmp-release-pins.yml` |
| `user-service@sha256:…`, `gamification-service@sha256:…`, `notification-service@sha256:…`, `moderation-service@sha256:…`, `ai-validation-service@sha256:…`, `analytics-service@sha256:…` | the six app services the deploy used to build on the host (U13) | `docker/docker-compose.app-release-pins.yml` |
| `minio-server@sha256:…`, `minio-client@sha256:…` (public) | object storage and its client (also used by backup and restore scripts) | `docker/docker-compose.yml` defaults and `docker/.env.example` |

Not in the inventory, on purpose:

- `fluent-bit-nr` belongs to the optional New Relic log path, which is not in the production set.
- Rollback digests quoted in pin-file comments. Rolling back to an older pin is a deploy from
  that pin's file, which then puts the digest into this inventory.

## The recovery credential

| Item | Value |
|---|---|
| Name | `parkio-ghcr-readonly` |
| Type | A **personal access token (classic)** with the single scope `read:packages`. GitHub Packages, the container registry included, authenticates only with classic tokens; fine-grained personal access tokens have no package permissions ([docs: working with the container registry](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry), [about permissions for GitHub Packages](https://docs.github.com/en/packages/learn-github-packages/about-permissions-for-github-packages), read 2026-10-07). Do not add any other scope: `read:packages` is the minimum that can pull, and it cannot push or delete a package |
| Issued by | the repository owner, on an account that has read access to the `ADBERILGEN35/parkio` packages |
| Expiry | 90 days, set at creation; GitHub refuses the token afterwards even if it is never rotated |
| Custody | the DR secrets store that already holds `BACKUP_ENCRYPT_PASSPHRASE` and the offsite `mc` credentials (see the DR runbook's "Contacts / secrets"), as one entry with the user name, the token and the expiry date. Role: repository owner. It is never written into git, `docker/.env.example`, a workflow file or a ticket |
| CI copy | repository secrets `PARKIO_REGISTRY_READONLY_USER` and `PARKIO_REGISTRY_READONLY_TOKEN`, used only by the **Registry pull recovery** workflow |
| Verified by | the same workflow, dispatched after every creation or rotation |

Why not `GITHUB_TOKEN`: it exists only inside a workflow run and cannot be handed to a host.
Why not the live host's own credential: it dies with the host.

### Creating or rotating it

1. Create the new token: GitHub → Settings → Developer settings → Personal access tokens → Tokens (classic) → Generate new token (classic); tick only `read:packages`; expiry 90 days; note "parkio-ghcr-readonly" and the expiry date. The issuing account must be able to read the `ADBERILGEN35/parkio` packages (the repository owner can).
2. Put the user name, token and expiry into the DR secrets store entry.
3. Update the two repository secrets (`PARKIO_REGISTRY_READONLY_USER`, `PARKIO_REGISTRY_READONLY_TOKEN`).
4. Dispatch **Registry pull recovery** (`gh workflow run registry-pull-recovery.yml --ref api`).
   The `custody-credential-pull` job must pull and verify every inventory digest with that
   credential alone. Keep the run link as the dated proof.
5. Revoke the previous token in GitHub only after step 4 is green.
6. Put the next rotation in the calendar at least two weeks before the expiry.

A token that fails step 4 is not a recovery credential; fix or recreate it before revoking the
old one.

### Revoking it

Revoke it in GitHub (the owner's token settings). Any host that still relies on it stops being
able to pull; create and verify a replacement first unless the token is believed compromised,
in which case revoke immediately and then rotate.

## Fresh-host procedure

On the new host, as root, before the "Full host rebuild" steps of the
[disaster recovery runbook](disaster-recovery-runbook.md) start containers:

```bash
git clone https://github.com/ADBERILGEN35/parkio.git /opt/parkio && cd /opt/parkio
git show origin/api:docs/releases/README.md | grep -m1 '^| 20'      # the newest release: its commit stands under "Pins"
git checkout --detach <that commit>            # what production ran. master and the tags of July 2026 have no pins
./scripts/install-cosign-pinned.sh             # the deployment wrapper checks the signature of every image with it
IFS= read -r -s -p "GHCR read token: " token   # typed or pasted from the secrets store; never an argument, never in history
printf '%s' "$token" | docker login ghcr.io -u '<user>' --password-stdin
unset token
scripts/registry-recovery-images.sh pull       # Parkio's own images: digest and linux/amd64 verified
```

Then put `docker/.env.azure-hosted-beta` in place (from the secrets store, `600 root:root`) and fetch the images of the
others: databases, Kafka, Redis, ClamAV, the proxy and Prometheus. `up` never pulls, and is refused while the image of any
service is missing:

```bash
export PARKIO_ENV_FILE=docker/.env.azure-hosted-beta
scripts/parkio-prod-compose.sh config --images | sort -u | while read -r image; do
  docker image inspect "$image" > /dev/null 2>&1 || docker pull -q "$image" || echo "MISSING: $image"
done
```

Stay signed in until the last `up`: the deployment wrapper reads the signatures of the images from the registry with this
sign-in and has none of its own. Then `docker logout ghcr.io`.

`pull` prints one line per image (and the registry's reason when one fails) and a final `N/N images
pulled with the pinned digest on linux/amd64` line; any failure makes it exit non-zero. It never
prints the credential.

## Proof in CI

Workflow `.github/workflows/registry-pull-recovery.yml` has no `packages` permission at all:

| Job | Runs on | Proves |
|---|---|---|
| `script-tests` | pull requests touching the pins, the script or this document; dispatch | the inventory and the pull check behave (fixtures and a fake docker; mutable pins refused; wrong digest or platform refused; `--expect-denied` semantics) and prints the current inventory |
| `scope-less-token-denied` | same | a `GITHUB_TOKEN` without `read:packages` cannot pull any private inventory image: after a public control pull proves the registry answers, `pull --expect-denied` passes only when the registry refuses every one of them for lack of access. The two images that are public on purpose (`PUBLIC_RE` in the script) must be pulled instead; an image that turns public without being listed there fails the job. GHCR answers a logged-in token without access with `manifest unknown` (it hides private manifests rather than saying denied), so that text counts as a denial; a network or daemon failure fails the job instead of passing as a denial |
| `custody-credential-pull` | `workflow_dispatch` only | a fresh `ubuntu-latest` runner, logged in with nothing but the recovery credential, pulls every inventory digest and verifies digest and platform. Without the two secrets it stops with `BLOCKED — RECOVERY REGISTRY CREDENTIAL NOT CONFIGURED` (exit 2) |

The dated acceptance for this document is a green `custody-credential-pull` run after the
credential was created. Its run id, the inventory it pulled and the custody owner (role) go into
the task evidence; the token never does.

## Limits

- A green run proves that the credential and the inventory work on that day. It does not prove
  GHCR availability during a GitHub outage, and there is no mirror.
- On a denial run, a digest that does not exist in GHCR looks exactly like a denied one
  (`manifest unknown` in both cases). Only the dispatch run with the recovery credential proves
  that every inventory digest exists; treat the denial job as proof of the access control, not of
  the inventory's existence.
- The live host's deploy credential, and whether it is read-only, are outside this document.
