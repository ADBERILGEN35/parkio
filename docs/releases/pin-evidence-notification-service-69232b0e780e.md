# Pin evidence — notification-service

| Field | Value |
|---|---|
| source_sha | `69232b0e780e419651a9502a3bf960524053db76` |
| candidate_images_run | [48882260528](https://github.com/ADBERILGEN35/parkio/actions/runs/48882260528) (verdict `accepted-candidate`) |
| candidate_publish_run | [48949636568](https://github.com/ADBERILGEN35/parkio/actions/runs/48949636568) |
| new_pin | `ghcr.io/adberilgen35/parkio/notification-service@sha256:b7aad5a5a9878678f01a3f7de14aea9b73a8346c60fed0d0bd99f45783c9efa4` |
| digest_kind | platform manifest, linux/amd64 (`candidate-publish.yml` refuses a multi-platform index; config digest = image id) |
| image_id | `sha256:1cc7b33c8d8c5a439cf1f06d11d916a19e16280868e2b7f91b4710f907c3e4f4` (the config digest) |
| config_digest | `sha256:1cc7b33c8d8c5a439cf1f06d11d916a19e16280868e2b7f91b4710f907c3e4f4` |
| platform | `linux/amd64` |
| tags | `candidate-69232b0e780e`, `sha-69232b0e780e419651a9502a3bf960524053db76` |
| provenance | SLSA v1 provenance, attested keyless by `candidate-publish.yml` on `refs/heads/api` and verified with `cosign verify-attestation` in publish run 48949636568 (`verified attestation for ghcr.io/adberilgen35/parkio/notification-service@sha256:b7aad5a5a9878678f01a3f7de14aea9b73a8346c60fed0d0bd99f45783c9efa4`) |
| scan | Trivy `aquasec/trivy:0.64.1` (security-ci container scan: CRITICAL fixed (all packages) + HIGH/CRITICAL fixed (libraries); ignorefile .trivyignore.yaml): fixed CRITICAL 0, fixed HIGH 4; critical gate pass, library gate pass, gate pass |
| rollback | `ghcr.io/adberilgen35/parkio/notification-service@sha256:f44f391f44dc157feba00995bb03cd52aab2c8ed92a8f5cb6ec2cc7eababb19b`: the previous pin (source `e4bfef6a35e9a21b0335cf27d56ac2489e9609e9`, publish run 48077087834) |
| rollback_provenance | the rollback image is the previous pin, attested and verified with `cosign verify-attestation` in publish run 48077087834 (`pin-evidence-notification-service-e4bfef6a35e9.md`) |
| merge | pending: the pin PR for this release (a source change; merging it starts no deployment) |
| deploy | not deployed: deploying this pin is a separate, owner-authorized step |
