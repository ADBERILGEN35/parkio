# Pin evidence — gamification-service

| Field | Value |
|---|---|
| source_sha | `73e0d8428b97ce19c2beedc39b39d7c947e4ad6d` |
| candidate_images_run | [51613990977](https://github.com/ADBERILGEN35/parkio/actions/runs/51613990977) (verdict `accepted-candidate`) |
| candidate_publish_run | [51618344030](https://github.com/ADBERILGEN35/parkio/actions/runs/51618344030) |
| new_pin | `ghcr.io/adberilgen35/parkio/gamification-service@sha256:afc71e217d168379c083b427965684bf077fabd2ac62ac96e797646ff9b066fa` |
| digest_kind | platform manifest, linux/amd64 (`candidate-publish.yml` refuses a multi-platform index; config digest = image id) |
| image_id | `sha256:3f7b97eb3639116de5abd922282063f718614e8d18096ce3c86ab15d0e695b53` (the config digest) |
| config_digest | `sha256:3f7b97eb3639116de5abd922282063f718614e8d18096ce3c86ab15d0e695b53` |
| platform | `linux/amd64` |
| tags | `candidate-73e0d8428b97`, `sha-73e0d8428b97ce19c2beedc39b39d7c947e4ad6d` |
| provenance | SLSA v1 provenance, attested keyless by `candidate-publish.yml` on `refs/heads/api` and verified with `cosign verify-attestation` in publish run 51618344030 (`verified attestation for ghcr.io/adberilgen35/parkio/gamification-service@sha256:afc71e217d168379c083b427965684bf077fabd2ac62ac96e797646ff9b066fa`) |
| scan | Trivy `aquasec/trivy:0.64.1@sha256:a8ca29078522f30393bdb34225e4c0994d38f37083be81a42da3a2a7e1488e9e` (security-ci container scan: CRITICAL fixed (all packages) + HIGH/CRITICAL fixed (libraries); ignorefile .trivyignore.yaml): fixed CRITICAL 0, fixed HIGH 0; critical gate pass, library gate pass, gate pass |
| rollback | `ghcr.io/adberilgen35/parkio/gamification-service@sha256:13562814226828569f23412895660bd75cecb6f858f8b3415ea638379fc94fed`: the previous pin (source `2d0258b44c74c63f82930fbbfc28bd5f9c34feda`, publish run 51336220620) |
| rollback_provenance | the rollback image is the previous pin, attested and verified with `cosign verify-attestation` in publish run 51336220620 (`pin-evidence-gamification-service-2d0258b44c74.md`) |
