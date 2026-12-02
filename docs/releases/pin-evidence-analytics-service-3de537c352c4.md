# Pin evidence — analytics-service

| Field | Value |
|---|---|
| source_sha | `3de537c352c4e34b295fa47cf631beccc1b7036c` |
| candidate_images_run | [46970987880](https://github.com/ADBERILGEN35/parkio/actions/runs/46970987880) (verdict `accepted-candidate`) |
| candidate_publish_run | [46973478030](https://github.com/ADBERILGEN35/parkio/actions/runs/46973478030) |
| new_pin | `ghcr.io/adberilgen35/parkio/analytics-service@sha256:5a01f379b9b0e7d70b42077fb16fbe610d874b87f81cdc55981dfd6dd8e07370` |
| digest_kind | platform manifest, linux/amd64 (`candidate-publish.yml` refuses a multi-platform index; config digest = image id) |
| image_id | `sha256:32f7f24f3baac7eeb66daec74912191aba2d664d70610033145182efb27588a9` (the config digest) |
| config_digest | `sha256:32f7f24f3baac7eeb66daec74912191aba2d664d70610033145182efb27588a9` |
| platform | `linux/amd64` |
| tags | `candidate-3de537c352c4`, `sha-3de537c352c4e34b295fa47cf631beccc1b7036c` |
| provenance | SLSA v1 provenance, attested keyless by `candidate-publish.yml` on `refs/heads/api` and verified with `cosign verify-attestation` in publish run 46973478030 (`verified attestation for ghcr.io/adberilgen35/parkio/analytics-service@sha256:5a01f379b9b0e7d70b42077fb16fbe610d874b87f81cdc55981dfd6dd8e07370`) |
| scan | Trivy `aquasec/trivy:0.64.1` (security-ci container scan: CRITICAL fixed (all packages) + HIGH/CRITICAL fixed (libraries); ignorefile .trivyignore.yaml): fixed CRITICAL 0, fixed HIGH 3; critical gate pass, library gate pass, gate pass |
| rollback | `ghcr.io/adberilgen35/parkio/analytics-service@sha256:a235a0749a202450940096c9a678e363ad60e1f41466f3774d29e5131497897b`: the previous pin, which production runs now (source `0438b37542035778afe37a7cea38642ebed65db3`, publish run 45349988278) |
| rollback_provenance | the rollback image is the previous pin, attested and verified with `cosign verify-attestation` in publish run 45349988278 (`pin-evidence-analytics-service-0438b3754203.md`) |
| merge | pending: the pin PR for this release (a source change; merging it starts no deployment) |
| deploy | not deployed: deploying this pin is a separate, owner-authorized step |
