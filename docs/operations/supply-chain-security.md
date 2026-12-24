# Supply-Chain Security & Release Integrity (P1.6)

How Parkio builds, bills-of-materials, signs (when enabled), traces, and releases its
artifacts. The goal is **artifact trust**: every jar, image and SBOM is traceable to a
commit and a workflow run, reproducible, and verifiable — without long-lived secrets and
without locking the project to any cloud, Kubernetes, Helm, or a secrets manager.

Scope is build/release integrity only. No business logic, APIs, event contracts, or schemas
are affected.

---

## 1. Components at a glance

| Concern | Mechanism | Where |
| --- | --- | --- |
| Backend SBOM | CycloneDX Gradle plugin, per service (runtime classpath) | `buildSrc` convention plugin → `:services:<svc>:cyclonedxBom` |
| Frontend SBOM | Trivy `fs` → CycloneDX (reads `pnpm-lock.yaml`) | `supply-chain.yml`, `release.yml` |
| Image SBOM | Trivy `image` → CycloneDX | `release.yml` |
| Provenance (portable) | `provenance.json` manifest (commit/run/time/version/branch) | `supply-chain.yml` workflow artifact (90 days) |
| Provenance of candidate images | Cosign keyless SLSA attestation, verified at deploy | `candidate-publish.yml` (last section) |
| Provenance of release images | GitHub Artifact Attestation, keyless OIDC — with a publish, **no run has succeeded yet** | `release.yml` |
| Provenance of the SBOM files | GitHub Artifact Attestations — **off** | `vars.ATTESTATIONS_ENABLED` |
| Release image signing | Cosign keyless (OIDC, GHCR) — **gated** | `vars.PUBLISH_IMAGES` or the `publish_images` input |
| Image identity | OCI labels + `IMAGE_VERSION`/`IMAGE_REVISION`/`IMAGE_CREATED` build-args | every `services/*/Dockerfile` |
| Build integrity | Gradle wrapper validation, reproducible archives | `backend-ci.yml`, `release.yml`, convention plugin |
| Dependency provenance | Dependabot (gradle, npm, docker, actions) + Trivy gates | `dependabot.yml`, `security-ci.yml` |

---

## 2. SBOM (Software Bill of Materials)

All SBOMs are **CycloneDX JSON**, one file per surface — no XML/JSON duplication.

- **Backend (Gradle).** The `parkio.spring-service` convention plugin applies
  `org.cyclonedx.bom`. Each service emits `build/reports/sbom/bom.json` of its
  **runtime classpath only** (what actually ships in the bootJar/image), with a stable BOM
  serial number. Run locally: `./gradlew --no-configuration-cache cyclonedxBom`
  (the plugin is not configuration-cache compatible, so this one task opts out; the rest of
  the build keeps the cache). Verified: 149 components for auth-service.
- **Frontend.** `Trivy fs frontend --format cyclonedx` reads `pnpm-lock.yaml`. Trivy is
  used rather than `cyclonedx-npm` because the latter does not understand pnpm workspaces.
- **Container images.** `Trivy image … --format cyclonedx` captures OS packages **and** the
  app layer — the full runtime BOM. Produced in the release workflow only (building all 10
  images on every push would be wasteful).

CI uploads every SBOM as a build artifact (90-day retention) and attaches the release SBOMs
to the draft GitHub Release.

> **Why three tools?** Gradle for the JVM classpath (most accurate for Java), Trivy for
> lockfile- and image-based BOMs (pnpm + OS layers). Each surface has exactly one producer.

---

## 3. Artifact provenance

Every artifact is traceable to **commit SHA · workflow run · build timestamp · version ·
branch** by a portable manifest, and some by a signed attestation:

1. **Portable manifest (always on).** `supply-chain.yml` writes `provenance.json` on every push to
   `api` and `master` and keeps it as a workflow artifact for 90 days. A release does not attach it.
2. **Release images.** When `release.yml` publishes, `actions/attest-build-provenance` (keyless, OIDC)
   attests each image digest and stores the attestation next to the image in GHCR. No run of this
   step has succeeded so far. GitHub refuses such attestations in a private personal repository: the
   step failed every image job of v1.0.0-rc4 and was skipped after that while this one was private.
   The next publishing release is the first proof. If the step fails then, the images are already
   pushed and signed, and no draft release is made.
3. **SBOM files (off).** The job `attest-sboms`, in `release.yml` and in `supply-chain.yml`, would
   attest where the SBOM *files* were built. The repository variable `ATTESTATIONS_ENABLED` is not
   set, and no run of them is known. They stay off: nothing verifies them, they do not tie an SBOM to an
   image, and each push to `api` would add entries to the public Sigstore transparency log,
   which cannot be removed. Setting the variable to `true` turns them on; the repository is public,
   so GitHub no longer refuses them. To attest an image's SBOM, use `actions/attest` with
   `sbom-path` and the image digest instead.

Images additionally self-describe via OCI labels baked at build time:
`org.opencontainers.image.{title,description,source,url,documentation,vendor,version,revision,created}`.
`version`/`revision`/`created` come from CI build-args (never invented); a `licenses` label
is intentionally omitted until a `LICENSE` file exists in the repo.

---

## 4. Image signing readiness (Cosign)

The release workflow contains **keyless** Cosign signing (`cosign sign --yes <image>@<digest>`)
and OIDC-based image attestation. They run only when `vars.PUBLISH_IMAGES == 'true'` or the run was
started with `publish_images`, and only from a tag. The cosign version is the one in
`scripts/lib/cosign-pin.env`; `scripts/ci/check_workflow_security.py` fails when a workflow names
another one or none. So:

- **Today:** images build and are SBOM-scanned at the release commit, but are not pushed or
  signed — nothing requires GHCR or any secret. Fully portable.
- **To enable signing:** set `PUBLISH_IMAGES=true`. Images push to GHCR and are signed
  keyless via the workflow's OIDC identity (`GITHUB_TOKEN`, `packages: write`,
  `id-token: write`) — still no long-lived secret. Verify with:
  `cosign verify <image> --certificate-identity-regexp '^https://github\.com/ADBERILGEN35/parkio/\.github/workflows/release\.yml@refs/tags/v[^/]+$' --certificate-oidc-issuer https://token.actions.githubusercontent.com`.
  The identity must name this repository's workflow: `'.*'` accepts a signature that any workflow of any
  GitHub repository made.

---

## 5. Release process

**Production is not released this way.** It runs images that `candidate-publish.yml` has published and signed, pinned by
digest: [production-release-runbook.md](production-release-runbook.md). A tag makes a version for others: a draft GitHub
release with SBOMs. The last one was `v1.0.0-rc7` of July 2026.

Triggered by pushing a semver tag `vX.Y.Z` (or `workflow_dispatch` with a `version` input).
`release.yml` runs:

1. **version** — validates and pins the semver version + build timestamp.
2. **verify** and **verify-integration**, side by side — Gradle wrapper validation and `build` (unit)
   in one, every `integrationTest` (Testcontainers) in the other, with the 75-minute limit of the
   nightly run on `api`. The images and the draft release need both.
3. **sbom** — backend + frontend CycloneDX SBOMs, uploaded (their attestation is off, see §3).
4. **images** — builds all 10 OCI-labelled images with reproducible `:vX.Y.Z` and
   `:sha-<commit>` tags, generates per-image SBOMs, and (gated) pushes + signs + attests.
5. **release** — `environment: release` (add required reviewers for a hard gate) creates a
   **DRAFT** GitHub Release with all SBOMs attached.

**Nothing is published automatically.** The draft release is the manual approval gate: a
human reviews the SBOMs/scans and clicks **Publish**. Image publish/signing is a second,
independent gate (`PUBLISH_IMAGES`).

### Release checklist

- [ ] `master` green (Backend CI, Frontend CI, Security CI, Backend integration).
- [ ] Decide version `vX.Y.Z` (semver). Breaking API/event change → major.
- [ ] Tag: `git tag vX.Y.Z && git push origin vX.Y.Z` (or run *Release* via dispatch).
- [ ] Watch `release.yml`: verify + SBOM + image jobs green.
- [ ] Review the **draft** release: SBOM components, Trivy results.
- [ ] (If publishing images) confirm `PUBLISH_IMAGES=true`, check signatures with `cosign verify`.
- [ ] Click **Publish release**.
- [ ] Production: add the release to the list in [docs/releases/README.md](../releases/README.md).

---

## 6. Rollback strategy

For an installation that runs tagged images. Production goes forward instead:
[Rollback Checklist](../../HOSTED-BETA-RUNBOOK.md#rollback-checklist).

Rollback safety rests on **immutable, content-addressable image tags**:

- Every release image is tagged **both** `:vX.Y.Z` (semver) and `:sha-<commit>` (immutable,
  unique per build). The release flow never moves a bare `:latest`.
- **`latest` policy:** `latest` is a *mutable convenience* set manually (or by a separate,
  post-verification step) only after a release is confirmed healthy — never by the release
  job itself. Deployments should pin a digest or `:vX.Y.Z`, not `:latest`.
- **To roll back:** redeploy the previous `:vX.Y.Z` (or `@sha256:<digest>`) — the artifact is
  immutable and still present in the registry; no rebuild, no guesswork.
- **Database compatibility:** Flyway migrations are forward-only and schema is owned by the
  DB, with `ddl-auto: validate`. Roll image versions back **only** across compatible schema
  versions; a release that adds a non-backward-compatible migration is not image-rollback
  safe on its own — pair with a tested DB restore (see `runtime-sizing.md` §6 and the backup
  restore drill). Prefer expand/contract migrations so image rollback stays safe.
- **Provenance for forensics:** the `:sha-` tag + the image labels + (when published)
  the image attestation tie any deployed image back to its exact commit and build.

What ran in production and since when: [docs/releases/README.md](../releases/README.md).

---

## 7. GitHub Actions hardening

- All workflows: explicit least-privilege `permissions`, `timeout-minutes`, and
  `concurrency` (added to `backend-ci.yml` in this sprint).
- Elevated scopes (`id-token`, `attestations`, `packages`, `security-events`, `contents: write`) are
  granted at the **job** level only where consumed, never workflow-wide
  (`scripts/ci/check_workflow_security.py`, rule 9).
- Gradle wrapper validation runs on every backend PR and in the release flow.
- Third-party actions are pinned to full commit SHAs, GitHub's own (`actions/*`, `github/*`) to
  major-version tags, and both are **kept current by Dependabot** (`github-actions` ecosystem).
  `scripts/ci/check_workflow_security.py` checks the pins in the workflows and in the composite
  actions under `.github/actions`.
- The Trivy image is pinned by digest in one Dockerfile, which Dependabot moves, and it scans saved image
  files. It never gets the Docker socket (`workflow-security.md`).
- The release `concurrency` group uses `cancel-in-progress: false` so a release is never
  interrupted mid-flight.

---

## 8. Verification status (local)

Run on the dev box (WSL); see the sprint report for full output.

- ✅ Backend CycloneDX SBOM generates (auth-service: 149 runtime components, CycloneDX 1.5).
- ✅ `buildSrc` compiles with the CycloneDX plugin; normal `build` unaffected (config cache
  intact — only the explicit `cyclonedxBom` task opts out).
- ✅ All 10 Dockerfiles carry OCI labels + `HEALTHCHECK`; ports/descriptions verified.
- ✅ All workflow YAML valid (`release.yml` 5 jobs, `supply-chain.yml` 3 jobs).
- ⚠️ **Unverified locally (no Docker daemon in this env):** image build with OCI build-args,
  Trivy image SBOM, Cosign signing, GitHub attestations, GHCR push. These are exercised by
  CI on `ubuntu-latest`; run the *Release* workflow once to confirm end-to-end.

---

## 9. Remaining gaps / next steps

- Select the final open-source license, replace the license-status placeholder,
  and populate `org.opencontainers.image.licenses`.
- Watch the image attestation step in the next publishing release: no run of it has succeeded yet (§3).
- Reproducible jars are enabled (stable order, zeroed timestamps); full bit-for-bit image
  reproducibility additionally needs pinned base-image digests (Dependabot-managed).

## Host cosign pin (B-02 / candidate SLSA attestations)

Deploy provenance for every `*-service` image requires `cosign verify-attestation` with:

- `--type https://slsa.dev/provenance/v1`
- `--certificate-oidc-issuer https://token.actions.githubusercontent.com`
- `--certificate-identity-regexp` `PARKIO_PROVENANCE_IDENTITY_REGEXP`: exactly
  `https://github.com/ADBERILGEN35/parkio/.github/workflows/candidate-publish.yml@refs/heads/api`
  (anchored, dots escaped; G-07 / #489). Attestations from any other workflow, branch or ref are refused.

The publish-time verify in `candidate-publish.yml` and the deploy gate
(`scripts/lib/deploy-image-provenance.sh`) read the issuer and identity from `scripts/lib/cosign-pin.env`;
an environment value does not override them at deploy time.

`scripts/preflight-hosted-beta.sh` refuses a missing cosign or a `GitVersion` that is not
**exactly** equal to `PARKIO_COSIGN_VERSION` in `scripts/lib/cosign-pin.env`.

### Integrity-verified install (required)

Do **not** install cosign from an unverified download. From a checkout of the reviewed revision:

```bash
cd /path/to/parkio
./scripts/install-cosign-pinned.sh
# optional: PARKIO_COSIGN_INSTALL_DIR=$HOME/bin ./scripts/install-cosign-pinned.sh
```

The installer:

1. Loads `scripts/lib/cosign-pin.env` (reviewed pin + per-arch sha256).
2. Selects `cosign-linux-amd64` or `cosign-linux-arm64` from `uname -m`.
3. Downloads the asset into a temporary directory.
4. Requires `sha256sum` to match the pin file digest (from the upstream release checksums for that version).
5. On mismatch: exits non-zero and **does not** replace any existing `cosign` binary.
6. On match: installs atomically and checks `GitVersion` equals `PARKIO_COSIGN_VERSION`.

Positive provenance acceptance (a real attested digest) is performed in `candidate-publish.yml`
immediately after `cosign attest`. Until that publish has run for a digest, treat positive
acceptance as **NOT EXECUTED**. Optional operator re-check: workflow
`Candidate provenance positive` (`workflow_dispatch` only).

When the pin file, the gate or these scripts change, the PR workflow `Candidate provenance acceptance`
also runs `scripts/ci/run-identity-policy-acceptance.sh` (offline synthetic certificates: only the
publishing identity verifies) and `scripts/ci/run-pinned-provenance-positive.sh` (every `*-service`
image pinned in `docker/compose.production.files` must verify under the pinned identity).

