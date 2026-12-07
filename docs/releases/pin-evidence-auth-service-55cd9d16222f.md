# Pin evidence — auth-service

| Field | Value |
|---|---|
| source_sha | `55cd9d16222f57ff4a6dfc0f6ff9bb0de650d81e` |
| candidate_images_run | [47881968698](https://github.com/ADBERILGEN35/parkio/actions/runs/47881968698) (verdict `accepted-candidate`) |
| candidate_publish_run | [47885483048](https://github.com/ADBERILGEN35/parkio/actions/runs/47885483048) |
| new_pin | `ghcr.io/adberilgen35/parkio/auth-service@sha256:c0ab81e9f8d1ace7459bc4325f5320a5b5edacdfa74afb8080b619b8dd7e60ac` |
| digest_kind | platform manifest, linux/amd64 (`candidate-publish.yml` refuses a multi-platform index; config digest = image id) |
| image_id | `sha256:bd1cd24a7598eb46dfa87a3dc35586ae17bcee826d01d0168e4576d1e097dbc8` (the config digest) |
| config_digest | `sha256:bd1cd24a7598eb46dfa87a3dc35586ae17bcee826d01d0168e4576d1e097dbc8` |
| platform | `linux/amd64` |
| tags | `candidate-55cd9d16222f`, `sha-55cd9d16222f57ff4a6dfc0f6ff9bb0de650d81e` |
| provenance | SLSA v1 provenance, attested keyless by `candidate-publish.yml` on `refs/heads/api` and verified with `cosign verify-attestation` in publish run 47885483048 (`verified attestation for ghcr.io/adberilgen35/parkio/auth-service@sha256:c0ab81e9f8d1ace7459bc4325f5320a5b5edacdfa74afb8080b619b8dd7e60ac`) |
| scan | Trivy `aquasec/trivy:0.64.1` (security-ci container scan: CRITICAL fixed (all packages) + HIGH/CRITICAL fixed (libraries); ignorefile .trivyignore.yaml): fixed CRITICAL 0, fixed HIGH 0; critical gate pass, library gate pass, gate pass |
| rollback | `ghcr.io/adberilgen35/parkio/auth-service@sha256:f588bce0449726b7d8afb9a17c360301fa407790024729d6bc86373d2ea3179f`: the previous pin (source `3e2a5ec45fa34e884bfb91860f24971bc46b771d`, publish run 47149624399) |
| rollback_provenance | the rollback image is the previous pin, attested and verified with `cosign verify-attestation` in publish run 47149624399 (`pin-evidence-auth-service-3e2a5ec45fa3.md`) |
| merge | pending: the pin PR for this release (a source change; merging it starts no deployment) |
| deploy | not deployed: deploying this pin is a separate, owner-authorized step |
