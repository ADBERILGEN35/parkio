# Pin evidence — web

| Field | Value |
|---|---|
| source_sha | `3de537c352c4e34b295fa47cf631beccc1b7036c` |
| candidate_images_run | [46970987880](https://github.com/ADBERILGEN35/parkio/actions/runs/46970987880) (verdict `accepted-candidate`) |
| candidate_publish_run | [46973478030](https://github.com/ADBERILGEN35/parkio/actions/runs/46973478030) |
| new_pin | `ghcr.io/adberilgen35/parkio/web@sha256:eae61e0dbb3c6a2afcf672fb5a602bdc17388b65c15e968f0d501c501f749b7c` |
| digest_kind | platform manifest, linux/amd64 (`candidate-publish.yml` refuses a multi-platform index; config digest = image id) |
| image_id | `sha256:26844e6921dec3442e09ca3d3ea834d509e72ac5f97bfb256d4a94e9173c23c4` (the config digest) |
| config_digest | `sha256:26844e6921dec3442e09ca3d3ea834d509e72ac5f97bfb256d4a94e9173c23c4` |
| platform | `linux/amd64` |
| tags | `candidate-3de537c352c4`, `sha-3de537c352c4e34b295fa47cf631beccc1b7036c` |
| provenance | none: `candidate-publish.yml` attests only `*-service` images, and publish run 46973478030 logs `skip attestation (not *-service): web`. The N-17 deploy provenance gate skips web too; the map guard owns web verification (digest bind and `pull_policy: never`) |
| scan | Trivy `aquasec/trivy:0.64.1` (security-ci container scan: CRITICAL fixed (all packages) + HIGH/CRITICAL fixed (libraries); ignorefile .trivyignore.yaml): fixed CRITICAL 0, fixed HIGH 11; critical gate pass, library gate pass, gate pass |
| rollback | `ghcr.io/adberilgen35/parkio/web@sha256:cb23b8749ac6b04b52137a6f7a97d3131d24d3f5831ee152f2a02c3c64a9a6a4`: the previous pin, which production runs now (source `0438b37542035778afe37a7cea38642ebed65db3`, publish run 45349988278) |
| rollback_provenance | web is outside the N-17 provenance gate (the map guard owns it); the rollback image is the previous pin, recorded in `pin-evidence-web-0438b3754203.md` |
| merge | pending: the pin PR for this release (a source change; merging it starts no deployment) |
| deploy | not deployed: deploying this pin is a separate, owner-authorized step |
