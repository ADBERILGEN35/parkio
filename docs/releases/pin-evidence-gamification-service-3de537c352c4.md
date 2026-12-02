# Pin evidence — gamification-service

| Field | Value |
|---|---|
| source_sha | `3de537c352c4e34b295fa47cf631beccc1b7036c` |
| candidate_images_run | [46970987880](https://github.com/ADBERILGEN35/parkio/actions/runs/46970987880) (verdict `accepted-candidate`) |
| candidate_publish_run | [46973478030](https://github.com/ADBERILGEN35/parkio/actions/runs/46973478030) |
| new_pin | `ghcr.io/adberilgen35/parkio/gamification-service@sha256:7dc62a8443a4aa4b804eebd3c51fb5bb062d4f7630b7be75820e79d8f7a6c0da` |
| digest_kind | platform manifest, linux/amd64 (`candidate-publish.yml` refuses a multi-platform index; config digest = image id) |
| image_id | `sha256:6211e435815b7cd14fa3d85445a597a3328f9c493a17fef0c068eb90f2a8367f` (the config digest) |
| config_digest | `sha256:6211e435815b7cd14fa3d85445a597a3328f9c493a17fef0c068eb90f2a8367f` |
| platform | `linux/amd64` |
| tags | `candidate-3de537c352c4`, `sha-3de537c352c4e34b295fa47cf631beccc1b7036c` |
| provenance | SLSA v1 provenance, attested keyless by `candidate-publish.yml` on `refs/heads/api` and verified with `cosign verify-attestation` in publish run 46973478030 (`verified attestation for ghcr.io/adberilgen35/parkio/gamification-service@sha256:7dc62a8443a4aa4b804eebd3c51fb5bb062d4f7630b7be75820e79d8f7a6c0da`) |
| scan | Trivy `aquasec/trivy:0.64.1` (security-ci container scan: CRITICAL fixed (all packages) + HIGH/CRITICAL fixed (libraries); ignorefile .trivyignore.yaml): fixed CRITICAL 0, fixed HIGH 3; critical gate pass, library gate pass, gate pass |
| rollback | `ghcr.io/adberilgen35/parkio/gamification-service@sha256:4e4ae5ba2f90fd0c0d14967fa3fd060c503d62a47f4cab49329b88cd87e04c90`: the previous pin, which production runs now (source `0438b37542035778afe37a7cea38642ebed65db3`, publish run 45349988278) |
| rollback_provenance | the rollback image is the previous pin, attested and verified with `cosign verify-attestation` in publish run 45349988278 (`pin-evidence-gamification-service-0438b3754203.md`) |
| merge | pending: the pin PR for this release (a source change; merging it starts no deployment) |
| deploy | not deployed: deploying this pin is a separate, owner-authorized step |
