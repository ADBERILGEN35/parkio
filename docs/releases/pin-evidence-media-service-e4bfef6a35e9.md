# Pin evidence — media-service

| Field | Value |
|---|---|
| source_sha | `e4bfef6a35e9a21b0335cf27d56ac2489e9609e9` |
| candidate_images_run | [47936017842](https://github.com/ADBERILGEN35/parkio/actions/runs/47936017842) (verdict `accepted-candidate`) |
| candidate_publish_run | [48077087834](https://github.com/ADBERILGEN35/parkio/actions/runs/48077087834) |
| new_pin | `ghcr.io/adberilgen35/parkio/media-service@sha256:6ebe152cdc63704ab7b0ce396aaa75b2f794156a85e596afeba53d433e3e8a91` |
| digest_kind | platform manifest, linux/amd64 (`candidate-publish.yml` refuses a multi-platform index; config digest = image id) |
| image_id | `sha256:e313ee16a20844abad73a22dd5151fbefc59d68a97bcdcdc0eaf60ec7310895a` (the config digest) |
| config_digest | `sha256:e313ee16a20844abad73a22dd5151fbefc59d68a97bcdcdc0eaf60ec7310895a` |
| platform | `linux/amd64` |
| tags | `candidate-e4bfef6a35e9`, `sha-e4bfef6a35e9a21b0335cf27d56ac2489e9609e9` |
| provenance | SLSA v1 provenance, attested keyless by `candidate-publish.yml` on `refs/heads/api` and verified with `cosign verify-attestation` in publish run 48077087834 (`verified attestation for ghcr.io/adberilgen35/parkio/media-service@sha256:6ebe152cdc63704ab7b0ce396aaa75b2f794156a85e596afeba53d433e3e8a91`) |
| scan | Trivy `aquasec/trivy:0.64.1` (security-ci container scan: CRITICAL fixed (all packages) + HIGH/CRITICAL fixed (libraries); ignorefile .trivyignore.yaml): fixed CRITICAL 0, fixed HIGH 0; critical gate pass, library gate pass, gate pass |
| rollback | `ghcr.io/adberilgen35/parkio/media-service@sha256:991c2d8e7bee607324c739194522269e85a30b73bd138cd79ded472c6c388012`: the previous pin (source `55cd9d16222f57ff4a6dfc0f6ff9bb0de650d81e`, publish run 47885483048) |
| rollback_provenance | the rollback image is the previous pin, attested and verified with `cosign verify-attestation` in publish run 47885483048 (`pin-evidence-media-service-55cd9d16222f.md`) |
| merge | pending: the pin PR for this release (a source change; merging it starts no deployment) |
| deploy | not deployed: deploying this pin is a separate, owner-authorized step |
