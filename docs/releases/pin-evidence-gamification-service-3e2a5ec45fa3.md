# Pin evidence — gamification-service

| Field | Value |
|---|---|
| source_sha | `3e2a5ec45fa34e884bfb91860f24971bc46b771d` |
| candidate_images_run | [47145668873](https://github.com/ADBERILGEN35/parkio/actions/runs/47145668873) (verdict `accepted-candidate` on attempt 2; attempt 1 failed on a Maven Central HTTP 429 in the notification-service build) |
| candidate_publish_run | [47149624399](https://github.com/ADBERILGEN35/parkio/actions/runs/47149624399) |
| new_pin | `ghcr.io/adberilgen35/parkio/gamification-service@sha256:a82640bd256b1a4543d5a6de6f4ef34f8515c21638e29d95c44dbcffc5d0f4c8` |
| digest_kind | platform manifest, linux/amd64 (`candidate-publish.yml` refuses a multi-platform index; config digest = image id) |
| image_id | `sha256:f08b8b8ed4599746516e8a64b94e8b77d511b6121a7a7a3b4dd0f131eb895bfa` (the config digest) |
| config_digest | `sha256:f08b8b8ed4599746516e8a64b94e8b77d511b6121a7a7a3b4dd0f131eb895bfa` |
| platform | `linux/amd64` |
| tags | `candidate-3e2a5ec45fa3`, `sha-3e2a5ec45fa34e884bfb91860f24971bc46b771d` |
| provenance | SLSA v1 provenance, attested keyless by `candidate-publish.yml` on `refs/heads/api` and verified with `cosign verify-attestation` in publish run 47149624399 (`verified attestation for ghcr.io/adberilgen35/parkio/gamification-service@sha256:a82640bd256b1a4543d5a6de6f4ef34f8515c21638e29d95c44dbcffc5d0f4c8`) |
| scan | Trivy `aquasec/trivy:0.64.1` (security-ci container scan: CRITICAL fixed (all packages) + HIGH/CRITICAL fixed (libraries); ignorefile .trivyignore.yaml): fixed CRITICAL 0, fixed HIGH 3; critical gate pass, library gate pass, gate pass |
| rollback | `ghcr.io/adberilgen35/parkio/gamification-service@sha256:7dc62a8443a4aa4b804eebd3c51fb5bb062d4f7630b7be75820e79d8f7a6c0da`: the previous pin, which production runs now (source `3de537c352c4e34b295fa47cf631beccc1b7036c`, publish run 46973478030) |
| rollback_provenance | the rollback image is the previous pin, attested and verified with `cosign verify-attestation` in publish run 46973478030 (`pin-evidence-gamification-service-3de537c352c4.md`) |
| merge | pending: the pin PR for this release (a source change; merging it starts no deployment) |
| deploy | not deployed: deploying this pin is a separate, owner-authorized step |
