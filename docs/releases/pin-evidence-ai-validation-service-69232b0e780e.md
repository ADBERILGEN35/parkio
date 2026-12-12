# Pin evidence — ai-validation-service

| Field | Value |
|---|---|
| source_sha | `69232b0e780e419651a9502a3bf960524053db76` |
| candidate_images_run | [48882260528](https://github.com/ADBERILGEN35/parkio/actions/runs/48882260528) (verdict `accepted-candidate`) |
| candidate_publish_run | [48949636568](https://github.com/ADBERILGEN35/parkio/actions/runs/48949636568) |
| new_pin | `ghcr.io/adberilgen35/parkio/ai-validation-service@sha256:c68ca6a8715e11e3e42430ed69e66db31ebebd2443f744226dd48f044569f64e` |
| digest_kind | platform manifest, linux/amd64 (`candidate-publish.yml` refuses a multi-platform index; config digest = image id) |
| image_id | `sha256:f047dd82c0b3c59445c9bb2457204a3ee5d2498689a4ecd47f2c8ca45cf54c4b` (the config digest) |
| config_digest | `sha256:f047dd82c0b3c59445c9bb2457204a3ee5d2498689a4ecd47f2c8ca45cf54c4b` |
| platform | `linux/amd64` |
| tags | `candidate-69232b0e780e`, `sha-69232b0e780e419651a9502a3bf960524053db76` |
| provenance | SLSA v1 provenance, attested keyless by `candidate-publish.yml` on `refs/heads/api` and verified with `cosign verify-attestation` in publish run 48949636568 (`verified attestation for ghcr.io/adberilgen35/parkio/ai-validation-service@sha256:c68ca6a8715e11e3e42430ed69e66db31ebebd2443f744226dd48f044569f64e`) |
| scan | Trivy `aquasec/trivy:0.64.1` (security-ci container scan: CRITICAL fixed (all packages) + HIGH/CRITICAL fixed (libraries); ignorefile .trivyignore.yaml): fixed CRITICAL 0, fixed HIGH 4; critical gate pass, library gate pass, gate pass |
| rollback | `ghcr.io/adberilgen35/parkio/ai-validation-service@sha256:ae59a08864e513a6ae383de5405ba59be607b10ffee3a2f458297caeb27b761a`: the previous pin (source `e4bfef6a35e9a21b0335cf27d56ac2489e9609e9`, publish run 48077087834) |
| rollback_provenance | the rollback image is the previous pin, attested and verified with `cosign verify-attestation` in publish run 48077087834 (`pin-evidence-ai-validation-service-e4bfef6a35e9.md`) |
| merge | pending: the pin PR for this release (a source change; merging it starts no deployment) |
| deploy | not deployed: deploying this pin is a separate, owner-authorized step |
