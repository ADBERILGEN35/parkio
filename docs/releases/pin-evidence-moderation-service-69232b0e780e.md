# Pin evidence — moderation-service

| Field | Value |
|---|---|
| source_sha | `69232b0e780e419651a9502a3bf960524053db76` |
| candidate_images_run | [48882260528](https://github.com/ADBERILGEN35/parkio/actions/runs/48882260528) (verdict `accepted-candidate`) |
| candidate_publish_run | [48949636568](https://github.com/ADBERILGEN35/parkio/actions/runs/48949636568) |
| new_pin | `ghcr.io/adberilgen35/parkio/moderation-service@sha256:0925ec7a3733f73417210c86e24fe040b29bbffecbe2d8a7790587bf1690eb50` |
| digest_kind | platform manifest, linux/amd64 (`candidate-publish.yml` refuses a multi-platform index; config digest = image id) |
| image_id | `sha256:aa58b80fc2ac787f7b282bddff0734d04690fe38251150e3ffe38d45554fccb3` (the config digest) |
| config_digest | `sha256:aa58b80fc2ac787f7b282bddff0734d04690fe38251150e3ffe38d45554fccb3` |
| platform | `linux/amd64` |
| tags | `candidate-69232b0e780e`, `sha-69232b0e780e419651a9502a3bf960524053db76` |
| provenance | SLSA v1 provenance, attested keyless by `candidate-publish.yml` on `refs/heads/api` and verified with `cosign verify-attestation` in publish run 48949636568 (`verified attestation for ghcr.io/adberilgen35/parkio/moderation-service@sha256:0925ec7a3733f73417210c86e24fe040b29bbffecbe2d8a7790587bf1690eb50`) |
| scan | Trivy `aquasec/trivy:0.64.1` (security-ci container scan: CRITICAL fixed (all packages) + HIGH/CRITICAL fixed (libraries); ignorefile .trivyignore.yaml): fixed CRITICAL 0, fixed HIGH 4; critical gate pass, library gate pass, gate pass |
| rollback | `ghcr.io/adberilgen35/parkio/moderation-service@sha256:13db732a8ff3ee33c772e4da6a10e34207c30c5563aaaf59b71570c30367313a`: the previous pin (source `e4bfef6a35e9a21b0335cf27d56ac2489e9609e9`, publish run 48077087834) |
| rollback_provenance | the rollback image is the previous pin, attested and verified with `cosign verify-attestation` in publish run 48077087834 (`pin-evidence-moderation-service-e4bfef6a35e9.md`) |
| merge | pending: the pin PR for this release (a source change; merging it starts no deployment) |
| deploy | not deployed: deploying this pin is a separate, owner-authorized step |
