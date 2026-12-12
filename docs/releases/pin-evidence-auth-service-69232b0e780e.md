# Pin evidence — auth-service

| Field | Value |
|---|---|
| source_sha | `69232b0e780e419651a9502a3bf960524053db76` |
| candidate_images_run | [48882260528](https://github.com/ADBERILGEN35/parkio/actions/runs/48882260528) (verdict `accepted-candidate`) |
| candidate_publish_run | [48949636568](https://github.com/ADBERILGEN35/parkio/actions/runs/48949636568) |
| new_pin | `ghcr.io/adberilgen35/parkio/auth-service@sha256:bbea6ced9f3ea5ed0db82385c2ec071688c8c515ebcdbd439e9f2501db9f74ab` |
| digest_kind | platform manifest, linux/amd64 (`candidate-publish.yml` refuses a multi-platform index; config digest = image id) |
| image_id | `sha256:1865a9362e0af4584d4d27487ae64c6238321ecc9b7307dbf8ac9e16f92ea9c2` (the config digest) |
| config_digest | `sha256:1865a9362e0af4584d4d27487ae64c6238321ecc9b7307dbf8ac9e16f92ea9c2` |
| platform | `linux/amd64` |
| tags | `candidate-69232b0e780e`, `sha-69232b0e780e419651a9502a3bf960524053db76` |
| provenance | SLSA v1 provenance, attested keyless by `candidate-publish.yml` on `refs/heads/api` and verified with `cosign verify-attestation` in publish run 48949636568 (`verified attestation for ghcr.io/adberilgen35/parkio/auth-service@sha256:bbea6ced9f3ea5ed0db82385c2ec071688c8c515ebcdbd439e9f2501db9f74ab`) |
| scan | Trivy `aquasec/trivy:0.64.1` (security-ci container scan: CRITICAL fixed (all packages) + HIGH/CRITICAL fixed (libraries); ignorefile .trivyignore.yaml): fixed CRITICAL 0, fixed HIGH 4; critical gate pass, library gate pass, gate pass |
| rollback | `ghcr.io/adberilgen35/parkio/auth-service@sha256:7fe08733e4cc06e8e45fa6c336a914d144dd1a0f50b53e8bce23fcc2f79efeee`: the previous pin (source `e4bfef6a35e9a21b0335cf27d56ac2489e9609e9`, publish run 48077087834) |
| rollback_provenance | the rollback image is the previous pin, attested and verified with `cosign verify-attestation` in publish run 48077087834 (`pin-evidence-auth-service-e4bfef6a35e9.md`) |
| merge | pending: the pin PR for this release (a source change; merging it starts no deployment) |
| deploy | not deployed: deploying this pin is a separate, owner-authorized step |
