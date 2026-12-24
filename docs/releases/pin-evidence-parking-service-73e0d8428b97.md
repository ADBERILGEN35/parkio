# Pin evidence — parking-service

| Field | Value |
|---|---|
| source_sha | `73e0d8428b97ce19c2beedc39b39d7c947e4ad6d` |
| candidate_images_run | [51613990977](https://github.com/ADBERILGEN35/parkio/actions/runs/51613990977) (verdict `accepted-candidate`) |
| candidate_publish_run | [51618344030](https://github.com/ADBERILGEN35/parkio/actions/runs/51618344030) |
| new_pin | `ghcr.io/adberilgen35/parkio/parking-service@sha256:a3a08aa23c00a10e7cebbe168a5fa34aa1f0f9d348af121a46c620a378713a94` |
| digest_kind | platform manifest, linux/amd64 (`candidate-publish.yml` refuses a multi-platform index; config digest = image id) |
| image_id | `sha256:906deb3fb01c470c5529c31d94d55fe5d0e79575bf93aa8ee533aa1395270fb7` (the config digest) |
| config_digest | `sha256:906deb3fb01c470c5529c31d94d55fe5d0e79575bf93aa8ee533aa1395270fb7` |
| platform | `linux/amd64` |
| tags | `candidate-73e0d8428b97`, `sha-73e0d8428b97ce19c2beedc39b39d7c947e4ad6d` |
| provenance | SLSA v1 provenance, attested keyless by `candidate-publish.yml` on `refs/heads/api` and verified with `cosign verify-attestation` in publish run 51618344030 (`verified attestation for ghcr.io/adberilgen35/parkio/parking-service@sha256:a3a08aa23c00a10e7cebbe168a5fa34aa1f0f9d348af121a46c620a378713a94`) |
| scan | Trivy `aquasec/trivy:0.64.1@sha256:a8ca29078522f30393bdb34225e4c0994d38f37083be81a42da3a2a7e1488e9e` (security-ci container scan: CRITICAL fixed (all packages) + HIGH/CRITICAL fixed (libraries); ignorefile .trivyignore.yaml): fixed CRITICAL 0, fixed HIGH 0; critical gate pass, library gate pass, gate pass |
| rollback | `ghcr.io/adberilgen35/parkio/parking-service@sha256:45905f7fe9bd5850b66edce2eff3880597d7b9673b89e9b47dabc619fdc50525`: the previous pin (source `2d0258b44c74c63f82930fbbfc28bd5f9c34feda`, publish run 51336220620) |
| rollback_provenance | the rollback image is the previous pin, attested and verified with `cosign verify-attestation` in publish run 51336220620 (`pin-evidence-parking-service-2d0258b44c74.md`) |
