# Pin evidence — auth-service

| Field | Value |
|---|---|
| source_sha | `3e2a5ec45fa34e884bfb91860f24971bc46b771d` |
| candidate_images_run | [47145668873](https://github.com/ADBERILGEN35/parkio/actions/runs/47145668873) (verdict `accepted-candidate` on attempt 2; attempt 1 failed on a Maven Central HTTP 429 in the notification-service build) |
| candidate_publish_run | [47149624399](https://github.com/ADBERILGEN35/parkio/actions/runs/47149624399) |
| new_pin | `ghcr.io/adberilgen35/parkio/auth-service@sha256:f588bce0449726b7d8afb9a17c360301fa407790024729d6bc86373d2ea3179f` |
| digest_kind | platform manifest, linux/amd64 (`candidate-publish.yml` refuses a multi-platform index; config digest = image id) |
| image_id | `sha256:a8fa0db9c718c0ec1de525946d986b0fb477ac4050328f068b7555205d589d10` (the config digest) |
| config_digest | `sha256:a8fa0db9c718c0ec1de525946d986b0fb477ac4050328f068b7555205d589d10` |
| platform | `linux/amd64` |
| tags | `candidate-3e2a5ec45fa3`, `sha-3e2a5ec45fa34e884bfb91860f24971bc46b771d` |
| provenance | SLSA v1 provenance, attested keyless by `candidate-publish.yml` on `refs/heads/api` and verified with `cosign verify-attestation` in publish run 47149624399 (`verified attestation for ghcr.io/adberilgen35/parkio/auth-service@sha256:f588bce0449726b7d8afb9a17c360301fa407790024729d6bc86373d2ea3179f`) |
| scan | Trivy `aquasec/trivy:0.64.1` (security-ci container scan: CRITICAL fixed (all packages) + HIGH/CRITICAL fixed (libraries); ignorefile .trivyignore.yaml): fixed CRITICAL 0, fixed HIGH 3; critical gate pass, library gate pass, gate pass |
| rollback | `ghcr.io/adberilgen35/parkio/auth-service@sha256:c652c7df51371b11864a70fdc548cad36c9141a419cb512da79aad805f42ef5e`: the previous pin, which production runs now (source `3de537c352c4e34b295fa47cf631beccc1b7036c`, publish run 46973478030) |
| rollback_provenance | the rollback image is the previous pin, attested and verified with `cosign verify-attestation` in publish run 46973478030 (`pin-evidence-auth-service-3de537c352c4.md`) |
| merge | pending: the pin PR for this release (a source change; merging it starts no deployment) |
| deploy | not deployed: deploying this pin is a separate, owner-authorized step |
