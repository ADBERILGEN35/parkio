# MinIO images: pins and where they come from (linux/amd64)

The September 2024 images get no more fixes. The compose files, scripts, workflows and tests name their replacement,
which `minio-upgrade-drill.yml` built from source, scanned, drilled and published (run 51446533677). Production runs it since
2026-12-23. Both packages are public, on purpose:

| Role | Version | Published GHCR platform manifest |
| --- | --- | --- |
| server | `RELEASE.2026-12-21T00-09-29Z` | `ghcr.io/adberilgen35/parkio/minio-server@sha256:6d6262049c4d86f097e9c24275a0b6bff6e41198ba9902c7856a5fbb32de751b` |
| mc | `RELEASE.2025-08-13T08-35-41Z` with updated dependencies | `ghcr.io/adberilgen35/parkio/minio-client@sha256:3c638964a6d6bfb9dec29f5cd4ba7361bdf97025e40d14b292499eabb4678c51` |

How to publish, move the pins, upgrade the host and go back: [minio-upgrade-runbook.md](minio-upgrade-runbook.md).

The jobs that start the photo store still refuse pull requests from forks. A fork could read these two images,
but not the September 2024 images below; to let forks in is a decision of its own.

The rest of this page is about the September 2024 images. They stay the way back, but never on the volume that the new
server has used ([Going back](minio-upgrade-runbook.md#4-going-back)).

Upstream attribution: MinIO is AGPLv3. The server image license extracted from
layer `sha256:7eb10b7b511b26d3be66c93054882f00f38464bebba2026a18fed0d37af6a3f0`
is at `docs/third-party/minio/LICENSE`. CREDITS live in layer
`sha256:de7c323e2901c22ab0e3c4829895cfd314a947aa379b71c58957ba809cbb9f16`
(`licenses/CREDITS`). Official sources:
https://github.com/minio/minio and https://github.com/minio/mc.

This is an **index-to-amd64 pin**, not preservation of the Quay multi-platform
index.

| Role | Upstream index (Quay pin) | Published GHCR platform manifest |
| --- | --- | --- |
| server | `sha256:cd04ea408e185cb50076ea1c3988d444119b19aaae15aab45387ccf14b2a2f86` | `ghcr.io/adberilgen35/parkio/minio@sha256:efba309ba4dc89e48f37304db52a0b854c0e701ba944ca02205c4e292c1a756c` |
| mc | `sha256:a5399b66b88543efac8afb08eb2bdcce5904e548ea6fe1a921600cd74f766668` | `ghcr.io/adberilgen35/parkio/mc@sha256:456b1e641897329fc9491f9bc8b31df351d728af9a328bf5653707af62d0d6bf` |

Copy used the preserved local OCI extract (registry HTTP blob upload + exact
platform-manifest PUT). It did not use `crane` against the Docker daemon, did
not pull Quay again, and did not rebuild.

Architecture: hosted-beta ARM64 is **not verified**. Defaults pin linux/amd64.
Local non-amd64 development overrides `MINIO_IMAGE` / `MINIO_MC_IMAGE`. Compose
does not set `platform: linux/amd64`.

Authentication: same-repository PRs, `push`, `schedule`, and `workflow_dispatch`
log in with `GITHUB_TOKEN` and `packages: read` before any compose/Testcontainers
pull. Fork PRs fail closed (explicit error, not a hidden skip).
`pull_request_target` is not used.

Actions Read for `ADBERILGEN35/parkio` is now granted on both private packages.
Packages stay **private**. Do not make them public. Same-repo workflows pull
with `GITHUB_TOKEN` + `packages: read`.

Unresolved compatibility constraints (no working supported path yet):

- Fork PRs cannot read these private parent packages with `GITHUB_TOKEN`.
  Workflows that pull MinIO fail closed. Do not use `pull_request_target`,
  privileged untrusted execution, or exposed credentials to paper over that.
  Supported contribution path until a better registry grant exists: open the
  change as a same-repository branch PR, or ask a maintainer to copy the fork
  branch into `ADBERILGEN35/parkio` after review. A later
  `workflow_dispatch` on the trusted ref can rerun stack jobs. That is not a
  silent skip.
- Hosted-beta ARM64 is **not a supported deployment contract**.
  `docs/azure/AZURE-HOSTED-BETA-READINESS.md` records ARM64 as **NOT VERIFIED**.
  Do not choose an Ampere/ARM SKU. A `MINIO_IMAGE` override alone does not
  prove ARM support. A verified `linux/arm64` dest image plus a full ARM
  build/smoke/backup/restore run would be required before treating ARM as
  supported. That artifact does not exist.

The offsite drill (`scripts/restore-drill-offsite.sh`, local or CI only) starts its second server from
`BACKUP_OFFSITE_MINIO_IMAGE`, else from the image of the stack (`MINIO_IMAGE`). Its isolation is a second container,
credentials and network role, not a second image: the one it had,
`quay.io/minio/minio@sha256:7d80fd232a2f7108aa6f133fcfe5fade3f1626d92d31ae1318076e7aa61928a2`, answers `unauthorized`.
