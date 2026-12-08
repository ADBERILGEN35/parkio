# Pin evidence — analytics-service

| Field | Value |
|---|---|
| source_sha | `e4bfef6a35e9a21b0335cf27d56ac2489e9609e9` |
| candidate_images_run | [47936017842](https://github.com/ADBERILGEN35/parkio/actions/runs/47936017842) (verdict `accepted-candidate`) |
| candidate_publish_run | [48077087834](https://github.com/ADBERILGEN35/parkio/actions/runs/48077087834) |
| new_pin | `ghcr.io/adberilgen35/parkio/analytics-service@sha256:2675eadf11566c5c60fdd29e3fe7f1eddea628ad8fad5b75b00b0a9a5c929aad` |
| digest_kind | platform manifest, linux/amd64 (`candidate-publish.yml` refuses a multi-platform index; config digest = image id) |
| image_id | `sha256:7086b757a0fba5c98dc1e3608a9c8cedb696e6f1844178b4e6cb9244a25e6193` (the config digest) |
| config_digest | `sha256:7086b757a0fba5c98dc1e3608a9c8cedb696e6f1844178b4e6cb9244a25e6193` |
| platform | `linux/amd64` |
| tags | `candidate-e4bfef6a35e9`, `sha-e4bfef6a35e9a21b0335cf27d56ac2489e9609e9` |
| provenance | SLSA v1 provenance, attested keyless by `candidate-publish.yml` on `refs/heads/api` and verified with `cosign verify-attestation` in publish run 48077087834 (`verified attestation for ghcr.io/adberilgen35/parkio/analytics-service@sha256:2675eadf11566c5c60fdd29e3fe7f1eddea628ad8fad5b75b00b0a9a5c929aad`) |
| scan | Trivy `aquasec/trivy:0.64.1` (security-ci container scan: CRITICAL fixed (all packages) + HIGH/CRITICAL fixed (libraries); ignorefile .trivyignore.yaml): fixed CRITICAL 0, fixed HIGH 0; critical gate pass, library gate pass, gate pass |
| rollback | `ghcr.io/adberilgen35/parkio/analytics-service@sha256:c6d197b1122663d8ce9f2ea52976d0374e41b8e16401a3489818d302d0e9d83f`: the previous pin (source `55cd9d16222f57ff4a6dfc0f6ff9bb0de650d81e`, publish run 47885483048) |
| rollback_provenance | the rollback image is the previous pin, attested and verified with `cosign verify-attestation` in publish run 47885483048 (`pin-evidence-analytics-service-55cd9d16222f.md`) |
| merge | pending: the pin PR for this release (a source change; merging it starts no deployment) |
| deploy | not deployed: deploying this pin is a separate, owner-authorized step |
