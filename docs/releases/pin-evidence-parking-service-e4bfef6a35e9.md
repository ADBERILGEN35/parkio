# Pin evidence — parking-service

| Field | Value |
|---|---|
| source_sha | `e4bfef6a35e9a21b0335cf27d56ac2489e9609e9` |
| candidate_images_run | [47936017842](https://github.com/ADBERILGEN35/parkio/actions/runs/47936017842) (verdict `accepted-candidate`) |
| candidate_publish_run | [48077087834](https://github.com/ADBERILGEN35/parkio/actions/runs/48077087834) |
| new_pin | `ghcr.io/adberilgen35/parkio/parking-service@sha256:e7afbfa280ea35bc8555c6670f4c59d221b8f5ee92f7a7c44ff05b302b3b6b2a` |
| digest_kind | platform manifest, linux/amd64 (`candidate-publish.yml` refuses a multi-platform index; config digest = image id) |
| image_id | `sha256:4ed252782882ecfaaf7842bae5f6daaf5ddf9acdb10687f3d09dc18870d9269b` (the config digest) |
| config_digest | `sha256:4ed252782882ecfaaf7842bae5f6daaf5ddf9acdb10687f3d09dc18870d9269b` |
| platform | `linux/amd64` |
| tags | `candidate-e4bfef6a35e9`, `sha-e4bfef6a35e9a21b0335cf27d56ac2489e9609e9` |
| provenance | SLSA v1 provenance, attested keyless by `candidate-publish.yml` on `refs/heads/api` and verified with `cosign verify-attestation` in publish run 48077087834 (`verified attestation for ghcr.io/adberilgen35/parkio/parking-service@sha256:e7afbfa280ea35bc8555c6670f4c59d221b8f5ee92f7a7c44ff05b302b3b6b2a`) |
| scan | Trivy `aquasec/trivy:0.64.1` (security-ci container scan: CRITICAL fixed (all packages) + HIGH/CRITICAL fixed (libraries); ignorefile .trivyignore.yaml): fixed CRITICAL 0, fixed HIGH 0; critical gate pass, library gate pass, gate pass |
| rollback | `ghcr.io/adberilgen35/parkio/parking-service@sha256:ee1f3c9ae9510832772fea160a2b124866399bca5c791172d0af18dc26e39b2f`: the previous pin (source `55cd9d16222f57ff4a6dfc0f6ff9bb0de650d81e`, publish run 47885483048) |
| rollback_provenance | the rollback image is the previous pin, attested and verified with `cosign verify-attestation` in publish run 47885483048 (`pin-evidence-parking-service-55cd9d16222f.md`) |
| merge | pending: the pin PR for this release (a source change; merging it starts no deployment) |
| deploy | not deployed: deploying this pin is a separate, owner-authorized step |
