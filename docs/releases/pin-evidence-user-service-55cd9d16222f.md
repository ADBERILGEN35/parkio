# Pin evidence — user-service

| Field | Value |
|---|---|
| source_sha | `55cd9d16222f57ff4a6dfc0f6ff9bb0de650d81e` |
| candidate_images_run | [47881968698](https://github.com/ADBERILGEN35/parkio/actions/runs/47881968698) (verdict `accepted-candidate`) |
| candidate_publish_run | [47885483048](https://github.com/ADBERILGEN35/parkio/actions/runs/47885483048) |
| new_pin | `ghcr.io/adberilgen35/parkio/user-service@sha256:4c39fcffd2f523b99f545f792fcc09f3cd3cdb3042302f69351e53fb47290774` |
| digest_kind | platform manifest, linux/amd64 (`candidate-publish.yml` refuses a multi-platform index; config digest = image id) |
| image_id | `sha256:a837d067e06c5421c13583bc9e18b9dee3e0025e857872d704f9c3a98d4bd2e2` (the config digest) |
| config_digest | `sha256:a837d067e06c5421c13583bc9e18b9dee3e0025e857872d704f9c3a98d4bd2e2` |
| platform | `linux/amd64` |
| tags | `candidate-55cd9d16222f`, `sha-55cd9d16222f57ff4a6dfc0f6ff9bb0de650d81e` |
| provenance | SLSA v1 provenance, attested keyless by `candidate-publish.yml` on `refs/heads/api` and verified with `cosign verify-attestation` in publish run 47885483048 (`verified attestation for ghcr.io/adberilgen35/parkio/user-service@sha256:4c39fcffd2f523b99f545f792fcc09f3cd3cdb3042302f69351e53fb47290774`) |
| scan | Trivy `aquasec/trivy:0.64.1` (security-ci container scan: CRITICAL fixed (all packages) + HIGH/CRITICAL fixed (libraries); ignorefile .trivyignore.yaml): fixed CRITICAL 0, fixed HIGH 0; critical gate pass, library gate pass, gate pass |
| rollback | `ghcr.io/adberilgen35/parkio/user-service@sha256:28f0a4c9804824345733cc7452052971c39916b753c3416a36d90cac9c0c201f`: the previous pin (source `3e2a5ec45fa34e884bfb91860f24971bc46b771d`, publish run 47149624399) |
| rollback_provenance | the rollback image is the previous pin, attested and verified with `cosign verify-attestation` in publish run 47149624399 (`pin-evidence-user-service-3e2a5ec45fa3.md`) |
| merge | pending: the pin PR for this release (a source change; merging it starts no deployment) |
| deploy | not deployed: deploying this pin is a separate, owner-authorized step |
