# Pin evidence — ai-validation-service

| Field | Value |
|---|---|
| source_sha | `3de537c352c4e34b295fa47cf631beccc1b7036c` |
| candidate_images_run | [46970987880](https://github.com/ADBERILGEN35/parkio/actions/runs/46970987880) (verdict `accepted-candidate`) |
| candidate_publish_run | [46973478030](https://github.com/ADBERILGEN35/parkio/actions/runs/46973478030) |
| new_pin | `ghcr.io/adberilgen35/parkio/ai-validation-service@sha256:2f34ba642099a7eb03d5036879d39dfa2cf4926482f5cd7a9e71f2719fd51e97` |
| digest_kind | platform manifest, linux/amd64 (`candidate-publish.yml` refuses a multi-platform index; config digest = image id) |
| image_id | `sha256:38680ecaaa60affc168148917e4e1e5024729c75d0b3f9200a964a08ba842131` (the config digest) |
| config_digest | `sha256:38680ecaaa60affc168148917e4e1e5024729c75d0b3f9200a964a08ba842131` |
| platform | `linux/amd64` |
| tags | `candidate-3de537c352c4`, `sha-3de537c352c4e34b295fa47cf631beccc1b7036c` |
| provenance | SLSA v1 provenance, attested keyless by `candidate-publish.yml` on `refs/heads/api` and verified with `cosign verify-attestation` in publish run 46973478030 (`verified attestation for ghcr.io/adberilgen35/parkio/ai-validation-service@sha256:2f34ba642099a7eb03d5036879d39dfa2cf4926482f5cd7a9e71f2719fd51e97`) |
| scan | Trivy `aquasec/trivy:0.64.1` (security-ci container scan: CRITICAL fixed (all packages) + HIGH/CRITICAL fixed (libraries); ignorefile .trivyignore.yaml): fixed CRITICAL 0, fixed HIGH 3; critical gate pass, library gate pass, gate pass |
| rollback | `ghcr.io/adberilgen35/parkio/ai-validation-service@sha256:6bf44fb1b9a206e290da63a93e68704ca7a94d3d27fe4bd0c968bb37b85de82d`: the previous pin, which production runs now (source `0438b37542035778afe37a7cea38642ebed65db3`, publish run 45349988278) |
| rollback_provenance | the rollback image is the previous pin, attested and verified with `cosign verify-attestation` in publish run 45349988278 (`pin-evidence-ai-validation-service-0438b3754203.md`) |
| merge | pending: the pin PR for this release (a source change; merging it starts no deployment) |
| deploy | not deployed: deploying this pin is a separate, owner-authorized step |
