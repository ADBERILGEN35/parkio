# Pin evidence — analytics-service

| Field | Value |
|---|---|
| source_sha | `73e0d8428b97ce19c2beedc39b39d7c947e4ad6d` |
| candidate_images_run | [51613990977](https://github.com/ADBERILGEN35/parkio/actions/runs/51613990977) (verdict `accepted-candidate`) |
| candidate_publish_run | [51618344030](https://github.com/ADBERILGEN35/parkio/actions/runs/51618344030) |
| new_pin | `ghcr.io/adberilgen35/parkio/analytics-service@sha256:00141629246057310cd9027fafc24358e7ee71d07e1641e1f7847e69a5145383` |
| digest_kind | platform manifest, linux/amd64 (`candidate-publish.yml` refuses a multi-platform index; config digest = image id) |
| image_id | `sha256:b72b692ad99ce69b7b9c469853bb5c978a7a12971fcfbb3067bd63c117a35b9d` (the config digest) |
| config_digest | `sha256:b72b692ad99ce69b7b9c469853bb5c978a7a12971fcfbb3067bd63c117a35b9d` |
| platform | `linux/amd64` |
| tags | `candidate-73e0d8428b97`, `sha-73e0d8428b97ce19c2beedc39b39d7c947e4ad6d` |
| provenance | SLSA v1 provenance, attested keyless by `candidate-publish.yml` on `refs/heads/api` and verified with `cosign verify-attestation` in publish run 51618344030 (`verified attestation for ghcr.io/adberilgen35/parkio/analytics-service@sha256:00141629246057310cd9027fafc24358e7ee71d07e1641e1f7847e69a5145383`) |
| scan | Trivy `aquasec/trivy:0.64.1@sha256:a8ca29078522f30393bdb34225e4c0994d38f37083be81a42da3a2a7e1488e9e` (security-ci container scan: CRITICAL fixed (all packages) + HIGH/CRITICAL fixed (libraries); ignorefile .trivyignore.yaml): fixed CRITICAL 0, fixed HIGH 0; critical gate pass, library gate pass, gate pass |
| rollback | `ghcr.io/adberilgen35/parkio/analytics-service@sha256:b70bb4150fbc93f613a85b5592ed78718d5587402d2552dd66ac1281dc8450ab`: the previous pin (source `2d0258b44c74c63f82930fbbfc28bd5f9c34feda`, publish run 51336220620) |
| rollback_provenance | the rollback image is the previous pin, attested and verified with `cosign verify-attestation` in publish run 51336220620 (`pin-evidence-analytics-service-2d0258b44c74.md`) |
