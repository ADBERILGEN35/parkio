# Pin evidence — gateway-service

| Field | Value |
|---|---|
| source_sha | `55cd9d16222f57ff4a6dfc0f6ff9bb0de650d81e` |
| candidate_images_run | [47881968698](https://github.com/ADBERILGEN35/parkio/actions/runs/47881968698) (verdict `accepted-candidate`) |
| candidate_publish_run | [47885483048](https://github.com/ADBERILGEN35/parkio/actions/runs/47885483048) |
| new_pin | `ghcr.io/adberilgen35/parkio/gateway-service@sha256:2eaddf739d791a528024b0c3c18a6c6ce1709f9bd50df8de19b174cca1fcf083` |
| digest_kind | platform manifest, linux/amd64 (`candidate-publish.yml` refuses a multi-platform index; config digest = image id) |
| image_id | `sha256:7c208731845e22a3f4f38d5d02b545775b727d74430aceca5e9195614040dd7d` (the config digest) |
| config_digest | `sha256:7c208731845e22a3f4f38d5d02b545775b727d74430aceca5e9195614040dd7d` |
| platform | `linux/amd64` |
| tags | `candidate-55cd9d16222f`, `sha-55cd9d16222f57ff4a6dfc0f6ff9bb0de650d81e` |
| provenance | SLSA v1 provenance, attested keyless by `candidate-publish.yml` on `refs/heads/api` and verified with `cosign verify-attestation` in publish run 47885483048 (`verified attestation for ghcr.io/adberilgen35/parkio/gateway-service@sha256:2eaddf739d791a528024b0c3c18a6c6ce1709f9bd50df8de19b174cca1fcf083`) |
| scan | Trivy `aquasec/trivy:0.64.1` (security-ci container scan: CRITICAL fixed (all packages) + HIGH/CRITICAL fixed (libraries); ignorefile .trivyignore.yaml): fixed CRITICAL 0, fixed HIGH 0; critical gate pass, library gate pass, gate pass |
| rollback | `ghcr.io/adberilgen35/parkio/gateway-service@sha256:ab188cbc20119fd669f519359683be7aba358bf273ccd81739b818ce366ba3b6`: the previous pin (source `3e2a5ec45fa34e884bfb91860f24971bc46b771d`, publish run 47149624399) |
| rollback_provenance | the rollback image is the previous pin, attested and verified with `cosign verify-attestation` in publish run 47149624399 (`pin-evidence-gateway-service-3e2a5ec45fa3.md`) |
| merge | pending: the pin PR for this release (a source change; merging it starts no deployment) |
| deploy | not deployed: deploying this pin is a separate, owner-authorized step |
