# Parking Session Tag / Image Stage Rollout Manifest

> Kept as history: state of July 2026. Today: [production-release-runbook.md](production-release-runbook.md).

**Prepared:** 2026-07-25
**Stage:** Tag + immutable image publish (no deployment)
**Deployment status:** **NOT_DEPLOYED**
**Final gate decision:** **READY_FOR_HOSTED_BETA_ROLLOUT**

---

## Git release identity

| Field | Value |
|---|---|
| Publication tag | `v1.0.0-rc5` (annotated) |
| Tag peels to | `322941c5325f42d5f11ca3524fb389e60da51137` |
| Remote | `https://github.com/ADBERILGEN35/parkio.git` |
| `origin/master` | `322941c5325f42d5f11ca3524fb389e60da51137` |
| Flyway target | **V18** (also includes V17) |
| Breaking changes | None |
| Environment | unchanged; no container rollout |

Immutable prior tags (not publication targets):

| Tag | Peeled SHA | Role |
|---|---|---|
| `v1.0.0-rc2` | `17fa98ac1b4fb3056e0028da0bbf1a9f506f4910` | original Parking Session RC; pipeline blocked |
| `v1.0.0-rc3` | `3f86a84fed27f72d2b22763ebcf1eeb8c852e5fa` | pipeline + security dependency fixes |
| `v1.0.0-rc4` | `9ce171017e2b3e31d8c36ecf06ed831c138f257f` | brace-expansion exception; images published but Release failed on private-repo attestations |

---

## Failure root causes (rc2) and disposition

| Run | Root cause | Classification | Fix |
|---|---|---|---|
| Frontend CI `30169660512` | Frontend CI ran mobile-v2 suites in parallel with web; RNTL 1s `waitFor` timed out under contention | environment/flaky + test environment | raise RNTL timeout; exclude RN apps from Frontend CI |
| Mobile CI `30169660507` | Legacy `home.session` still asserted a removed dashboard; mobile-v2 was already green | release-policy mismatch + pre-existing failure | rewrite legacy suite; make legacy job advisory; document mobile-v2 as canonical |
| Security CI `30169660521` | CRITICAL `bcprov-jdk18on` 1.81 (MinIO transitive); 7 HIGH frontend advisories | true vulnerability (deps) / accepted risk (unfixable 1.x) | pin bcprov 1.81.1; pnpm overrides; `.trivyignore.yaml` for CVE-2026-14257 expiring 2026-08-31 |
| Release `30169661381` | no web in matrix; no tag integrity gates; draft release choked on build-record artifacts; publish gated off | workflow/configuration defect | web matrix + integrity + digest verify + `publish_images` + disable build records |

Product behaviour, APIs, schema, and config were **not** changed after rc2.

---

## Quality gates on publication SHA (`322941c`)

| Workflow | Run ID | Conclusion |
|---|---|---|
| Backend CI | [`30173530571`](https://github.com/ADBERILGEN35/parkio/actions/runs/30173530571) | **success** |
| Frontend CI | [`30173470694`](https://github.com/ADBERILGEN35/parkio/actions/runs/30173470694) | **success** |
| Mobile CI (mobile-v2 blocking; legacy advisory) | [`30173471489`](https://github.com/ADBERILGEN35/parkio/actions/runs/30173471489) | **success** |
| Security CI | [`30173529768`](https://github.com/ADBERILGEN35/parkio/actions/runs/30173529768) | **success** |
| Supply chain (SBOM) | [`30173531472`](https://github.com/ADBERILGEN35/parkio/actions/runs/30173531472) | **success** |
| Release (publish=true) | [`30173474937`](https://github.com/ADBERILGEN35/parkio/actions/runs/30173474937) | **success** |

---

## Published images (GHCR)

Registry: `ghcr.io/adberilgen35/parkio`

Built from `refs/tags/v1.0.0-rc5` commit `322941c5325f42d5f11ca3524fb389e60da51137`.

In-workflow steps that passed for each image: source integrity, OCI-labelled build+push,
registry digest equality (version tag == sha tag), OCI label inspect, cosign keyless sign.
Attest-build-provenance was **skipped** (GitHub attestations unavailable on user-owned
private repos); see release workflow comment.

| Service | Tags | Registry digest |
|---|---|---|
| parking-service | `v1.0.0-rc5`, `sha-322941c5325f42d5f11ca3524fb389e60da51137` | `sha256:310867bcd75f4497fe9d240cb2c3a889a4f69fbe6e5cefedc33f1baa48f5fe3c` |
| notification-service | `v1.0.0-rc5`, `sha-322941c5325f42d5f11ca3524fb389e60da51137` | `sha256:333c3a7989f800b4bd6946194b6db993f0691d979c0857b259964703290e1771` |
| analytics-service | `v1.0.0-rc5`, `sha-322941c5325f42d5f11ca3524fb389e60da51137` | `sha256:3536d7b391006a7aa53b1ce9f7adc5d59bd823724af4d409dad310a930ffd033` |
| web | `v1.0.0-rc5`, `sha-322941c5325f42d5f11ca3524fb389e60da51137` | `sha256:1899b573af1bbb73138cf1da3fce57b48b5be44adfe035df59aacb2de616cd25` |

OCI labels applied at build:

- `org.opencontainers.image.version=v1.0.0-rc5`
- `org.opencontainers.image.revision=322941c5325f42d5f11ca3524fb389e60da51137`
- `org.opencontainers.image.source=https://github.com/ADBERILGEN35/parkio`
- `org.opencontainers.image.created=<build timestamp>`

No `latest` tag was published.

Local `docker buildx imagetools inspect` from the operator workstation returned 403 because
the token lacks `read:packages`; registry evidence is the Release job's
"Verify published image in registry" step (success) plus the push-manifest digests above.

---

## Security disposition

Documented in `docs/operations/security-findings-2026-07-25.md`.

| Finding | Disposition |
|---|---|
| CVE-2025-14813 bcprov 1.81 (media-service) | **fixed** to 1.81.1 constraint |
| axios / postcss / js-yaml / brace-expansion@5 HIGHs | **fixed** via `pnpm.overrides` |
| CVE-2026-14257 brace-expansion@1.1.16 | **accepted**, `.trivyignore.yaml`, expires **2026-08-31** |
| CVE-2026-54291 pgjdbc 42.7.11 | accepted (non-blocking), expires 2026-08-31 |
| base-image pebble Go CVEs | accepted (non-blocking), expires 2026-08-31 |

Parking Session RC introduced **no new** security findings.

---

## Mobile release-policy decision

Documented in `docs/operations/mobile-release-policy.md`.

- Canonical release target: `frontend/apps/mobile-v2` (blocking in Mobile CI)
- Legacy `frontend/apps/mobile`: deprecated, advisory CI only
- Frontend CI excludes both RN apps (coverage owned by Mobile CI)

---

## Rollback

Prior hosted-beta baseline remains pre-RC (`b664928` era). To roll back published
rc5 images without deploying: leave the environment untouched (current state) and do
not apply the rc5 digests. If rc5 is later deployed, roll back to the previous
environment digests recorded at deploy time.

rc4 digests (published then superseded as publication target):

| Service | rc4 digest |
|---|---|
| parking-service | `sha256:beefcca7f02f94ba4ea77296f00ee00019c059c90cac08a54440dd97c828a607` |
| notification-service | `sha256:9cecca3d36c3bb590883ade33fca46409368688b60a6621f956c1c556cf6b35b` |
| analytics-service | `sha256:986a6fa904abff33394199164a51f509c7884d7dc171d85cd67481794bcf68d3` |
| web | `sha256:0f61569f2e20f5e7b9eeb658f774fb96746f541b69c0f1fe2b8b261d1a5fd241` |

---

## Required environment variables (defaults)

```
PARKIO_PARKING_SESSION_CONFIRM_AFTER=PT24H
PARKIO_PARKING_SESSION_REMINDER_2_AFTER=PT48H
PARKIO_PARKING_SESSION_AUTO_COMPLETE_AFTER=PT72H
PARKIO_PARKING_SESSION_REMINDERS_ENABLED=true
PARKIO_PARKING_SESSION_AUTO_COMPLETE_ENABLED=true
```

---

## Freeze checklist

- [x] Immutable annotated tag `v1.0.0-rc5` peels to approved SHA
- [x] Required quality gates green on that SHA
- [x] Four hosted-beta images published with matching version/sha digests
- [x] Digests recorded here
- [x] V17/V18 present in tagged source
- [x] Security findings dispositioned (fixed or expiring exception)
- [x] Mobile policy documented
- [x] Environment unchanged; **NOT_DEPLOYED**

**Next step (out of scope of this stage):** open the hosted-beta deploy workflow against
these digests. Do not deploy from this document alone.
