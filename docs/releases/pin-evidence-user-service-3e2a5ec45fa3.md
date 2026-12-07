# Pin evidence — user-service

| Field | Value |
|---|---|
| source_sha | `3e2a5ec45fa34e884bfb91860f24971bc46b771d` |
| candidate_images_run | [47145668873](https://github.com/ADBERILGEN35/parkio/actions/runs/47145668873) (verdict `accepted-candidate` on attempt 2; attempt 1 failed on a Maven Central HTTP 429 in the notification-service build) |
| candidate_publish_run | [47149624399](https://github.com/ADBERILGEN35/parkio/actions/runs/47149624399) |
| new_pin | `ghcr.io/adberilgen35/parkio/user-service@sha256:28f0a4c9804824345733cc7452052971c39916b753c3416a36d90cac9c0c201f` |
| digest_kind | platform manifest, linux/amd64 (`candidate-publish.yml` refuses a multi-platform index; config digest = image id) |
| image_id | `sha256:66fdc2fa15e3a8ca7e73ea714ceca72d61fd76cddacfcd16addb8d8db458d0c8` (the config digest) |
| config_digest | `sha256:66fdc2fa15e3a8ca7e73ea714ceca72d61fd76cddacfcd16addb8d8db458d0c8` |
| platform | `linux/amd64` |
| tags | `candidate-3e2a5ec45fa3`, `sha-3e2a5ec45fa34e884bfb91860f24971bc46b771d` |
| provenance | SLSA v1 provenance, attested keyless by `candidate-publish.yml` on `refs/heads/api` and verified with `cosign verify-attestation` in publish run 47149624399 (`verified attestation for ghcr.io/adberilgen35/parkio/user-service@sha256:28f0a4c9804824345733cc7452052971c39916b753c3416a36d90cac9c0c201f`) |
| scan | Trivy `aquasec/trivy:0.64.1` (security-ci container scan: CRITICAL fixed (all packages) + HIGH/CRITICAL fixed (libraries); ignorefile .trivyignore.yaml): fixed CRITICAL 0, fixed HIGH 3; critical gate pass, library gate pass, gate pass |
| rollback | `ghcr.io/adberilgen35/parkio/user-service@sha256:2ff8eb0ddc28edfae5c7688574ba59df5216bab042f1eccbbe892262a4669354`: the previous pin, which production runs now (source `3de537c352c4e34b295fa47cf631beccc1b7036c`, publish run 46973478030) |
| rollback_provenance | the rollback image is the previous pin, attested and verified with `cosign verify-attestation` in publish run 46973478030 (`pin-evidence-user-service-3de537c352c4.md`) |
| merge | pending: the pin PR for this release (a source change; merging it starts no deployment) |
| deploy | not deployed: deploying this pin is a separate, owner-authorized step |
