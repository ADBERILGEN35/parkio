# Pin evidence — user-service

| Field | Value |
|---|---|
| source_sha | `e4bfef6a35e9a21b0335cf27d56ac2489e9609e9` |
| candidate_images_run | [47936017842](https://github.com/ADBERILGEN35/parkio/actions/runs/47936017842) (verdict `accepted-candidate`) |
| candidate_publish_run | [48077087834](https://github.com/ADBERILGEN35/parkio/actions/runs/48077087834) |
| new_pin | `ghcr.io/adberilgen35/parkio/user-service@sha256:8a75d42a6bd44b1a93b9da1c35bd0236fb0401ee4a393a7ce8c1b58d4c2822b9` |
| digest_kind | platform manifest, linux/amd64 (`candidate-publish.yml` refuses a multi-platform index; config digest = image id) |
| image_id | `sha256:96488c5aed1989ac8391e590224913d8351137141c8eaa5cb0c6d75429d035c4` (the config digest) |
| config_digest | `sha256:96488c5aed1989ac8391e590224913d8351137141c8eaa5cb0c6d75429d035c4` |
| platform | `linux/amd64` |
| tags | `candidate-e4bfef6a35e9`, `sha-e4bfef6a35e9a21b0335cf27d56ac2489e9609e9` |
| provenance | SLSA v1 provenance, attested keyless by `candidate-publish.yml` on `refs/heads/api` and verified with `cosign verify-attestation` in publish run 48077087834 (`verified attestation for ghcr.io/adberilgen35/parkio/user-service@sha256:8a75d42a6bd44b1a93b9da1c35bd0236fb0401ee4a393a7ce8c1b58d4c2822b9`) |
| scan | Trivy `aquasec/trivy:0.64.1` (security-ci container scan: CRITICAL fixed (all packages) + HIGH/CRITICAL fixed (libraries); ignorefile .trivyignore.yaml): fixed CRITICAL 0, fixed HIGH 0; critical gate pass, library gate pass, gate pass |
| rollback | `ghcr.io/adberilgen35/parkio/user-service@sha256:4c39fcffd2f523b99f545f792fcc09f3cd3cdb3042302f69351e53fb47290774`: the previous pin (source `55cd9d16222f57ff4a6dfc0f6ff9bb0de650d81e`, publish run 47885483048) |
| rollback_provenance | the rollback image is the previous pin, attested and verified with `cosign verify-attestation` in publish run 47885483048 (`pin-evidence-user-service-55cd9d16222f.md`) |
| merge | pending: the pin PR for this release (a source change; merging it starts no deployment) |
| deploy | not deployed: deploying this pin is a separate, owner-authorized step |
