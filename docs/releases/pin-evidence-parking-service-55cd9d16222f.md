# Pin evidence — parking-service

| Field | Value |
|---|---|
| source_sha | `55cd9d16222f57ff4a6dfc0f6ff9bb0de650d81e` |
| candidate_images_run | [47881968698](https://github.com/ADBERILGEN35/parkio/actions/runs/47881968698) (verdict `accepted-candidate`) |
| candidate_publish_run | [47885483048](https://github.com/ADBERILGEN35/parkio/actions/runs/47885483048) |
| new_pin | `ghcr.io/adberilgen35/parkio/parking-service@sha256:ee1f3c9ae9510832772fea160a2b124866399bca5c791172d0af18dc26e39b2f` |
| digest_kind | platform manifest, linux/amd64 (`candidate-publish.yml` refuses a multi-platform index; config digest = image id) |
| image_id | `sha256:7ea077abc0839e9aa37ad05c9221bee2e169c091c4198e079e3cb582272d268f` (the config digest) |
| config_digest | `sha256:7ea077abc0839e9aa37ad05c9221bee2e169c091c4198e079e3cb582272d268f` |
| platform | `linux/amd64` |
| tags | `candidate-55cd9d16222f`, `sha-55cd9d16222f57ff4a6dfc0f6ff9bb0de650d81e` |
| provenance | SLSA v1 provenance, attested keyless by `candidate-publish.yml` on `refs/heads/api` and verified with `cosign verify-attestation` in publish run 47885483048 (`verified attestation for ghcr.io/adberilgen35/parkio/parking-service@sha256:ee1f3c9ae9510832772fea160a2b124866399bca5c791172d0af18dc26e39b2f`) |
| scan | Trivy `aquasec/trivy:0.64.1` (security-ci container scan: CRITICAL fixed (all packages) + HIGH/CRITICAL fixed (libraries); ignorefile .trivyignore.yaml): fixed CRITICAL 0, fixed HIGH 0; critical gate pass, library gate pass, gate pass |
| rollback | `none`: forward fix only, because once migration V44 (#837) has run, the live schema is ahead of every earlier parking-service image. The previous pin `ghcr.io/adberilgen35/parkio/parking-service@sha256:9759027c3e975457973810066758c1e58ded74fe00566bc165ce65a6334771bd` (source `3e2a5ec45fa34e884bfb91860f24971bc46b771d`, publish run 47149624399) is not a recovery target |
| rollback_provenance | none: no rollback image |
| merge | pending: the pin PR for this release (a source change; merging it starts no deployment) |
| deploy | not deployed: deploying this pin is a separate, owner-authorized step |
