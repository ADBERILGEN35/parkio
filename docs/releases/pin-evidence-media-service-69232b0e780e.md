# Pin evidence — media-service

| Field | Value |
|---|---|
| source_sha | `69232b0e780e419651a9502a3bf960524053db76` |
| candidate_images_run | [48882260528](https://github.com/ADBERILGEN35/parkio/actions/runs/48882260528) (verdict `accepted-candidate`) |
| candidate_publish_run | [48949636568](https://github.com/ADBERILGEN35/parkio/actions/runs/48949636568) |
| new_pin | `ghcr.io/adberilgen35/parkio/media-service@sha256:f9d5ff17d9ef5042bce3e07e6501c6139d34eb484beeaf165e78ea78881840c7` |
| digest_kind | platform manifest, linux/amd64 (`candidate-publish.yml` refuses a multi-platform index; config digest = image id) |
| image_id | `sha256:2c3d812b6599a4856cf4981291842e34fcf15ad7a3a8dc9590e00d9396fc2687` (the config digest) |
| config_digest | `sha256:2c3d812b6599a4856cf4981291842e34fcf15ad7a3a8dc9590e00d9396fc2687` |
| platform | `linux/amd64` |
| tags | `candidate-69232b0e780e`, `sha-69232b0e780e419651a9502a3bf960524053db76` |
| provenance | SLSA v1 provenance, attested keyless by `candidate-publish.yml` on `refs/heads/api` and verified with `cosign verify-attestation` in publish run 48949636568 (`verified attestation for ghcr.io/adberilgen35/parkio/media-service@sha256:f9d5ff17d9ef5042bce3e07e6501c6139d34eb484beeaf165e78ea78881840c7`) |
| scan | Trivy `aquasec/trivy:0.64.1` (security-ci container scan: CRITICAL fixed (all packages) + HIGH/CRITICAL fixed (libraries); ignorefile .trivyignore.yaml): fixed CRITICAL 0, fixed HIGH 4; critical gate pass, library gate pass, gate pass |
| rollback | `ghcr.io/adberilgen35/parkio/media-service@sha256:6ebe152cdc63704ab7b0ce396aaa75b2f794156a85e596afeba53d433e3e8a91`: the previous pin (source `e4bfef6a35e9a21b0335cf27d56ac2489e9609e9`, publish run 48077087834) |
| rollback_provenance | the rollback image is the previous pin, attested and verified with `cosign verify-attestation` in publish run 48077087834 (`pin-evidence-media-service-e4bfef6a35e9.md`) |
| merge | pending: the pin PR for this release (a source change; merging it starts no deployment) |
| deploy | not deployed: deploying this pin is a separate, owner-authorized step |
