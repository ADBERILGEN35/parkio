# Pin evidence — ai-validation-service

| Field | Value |
|---|---|
| source_sha | `55cd9d16222f57ff4a6dfc0f6ff9bb0de650d81e` |
| candidate_images_run | [47881968698](https://github.com/ADBERILGEN35/parkio/actions/runs/47881968698) (verdict `accepted-candidate`) |
| candidate_publish_run | [47885483048](https://github.com/ADBERILGEN35/parkio/actions/runs/47885483048) |
| new_pin | `ghcr.io/adberilgen35/parkio/ai-validation-service@sha256:78e19b005834478435c9ea9f210cfee2a7b403457a6e88f954c9499b957a76d4` |
| digest_kind | platform manifest, linux/amd64 (`candidate-publish.yml` refuses a multi-platform index; config digest = image id) |
| image_id | `sha256:c7f426d6fc5686746123b9e905c29f86f79eef9a33a5415e9bf57f11071dc43f` (the config digest) |
| config_digest | `sha256:c7f426d6fc5686746123b9e905c29f86f79eef9a33a5415e9bf57f11071dc43f` |
| platform | `linux/amd64` |
| tags | `candidate-55cd9d16222f`, `sha-55cd9d16222f57ff4a6dfc0f6ff9bb0de650d81e` |
| provenance | SLSA v1 provenance, attested keyless by `candidate-publish.yml` on `refs/heads/api` and verified with `cosign verify-attestation` in publish run 47885483048 (`verified attestation for ghcr.io/adberilgen35/parkio/ai-validation-service@sha256:78e19b005834478435c9ea9f210cfee2a7b403457a6e88f954c9499b957a76d4`) |
| scan | Trivy `aquasec/trivy:0.64.1` (security-ci container scan: CRITICAL fixed (all packages) + HIGH/CRITICAL fixed (libraries); ignorefile .trivyignore.yaml): fixed CRITICAL 0, fixed HIGH 0; critical gate pass, library gate pass, gate pass |
| rollback | `ghcr.io/adberilgen35/parkio/ai-validation-service@sha256:4a446bbfdca4a8588b1d7b6ff68c02de3038eba43d1d4043d0db94cc75a638ab`: the previous pin (source `3e2a5ec45fa34e884bfb91860f24971bc46b771d`, publish run 47149624399) |
| rollback_provenance | the rollback image is the previous pin, attested and verified with `cosign verify-attestation` in publish run 47149624399 (`pin-evidence-ai-validation-service-3e2a5ec45fa3.md`) |
| merge | pending: the pin PR for this release (a source change; merging it starts no deployment) |
| deploy | not deployed: deploying this pin is a separate, owner-authorized step |
