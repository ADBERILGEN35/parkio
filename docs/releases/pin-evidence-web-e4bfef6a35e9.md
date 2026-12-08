# Pin evidence — web

| Field | Value |
|---|---|
| source_sha | `e4bfef6a35e9a21b0335cf27d56ac2489e9609e9` |
| candidate_images_run | [47936017842](https://github.com/ADBERILGEN35/parkio/actions/runs/47936017842) (verdict `accepted-candidate`) |
| candidate_publish_run | [48077087834](https://github.com/ADBERILGEN35/parkio/actions/runs/48077087834) |
| new_pin | `ghcr.io/adberilgen35/parkio/web@sha256:20bdd1bfdd9d92af6fab2e29eedc9d95a0c49382f39baf50a16ca95e76ebb8ea` |
| digest_kind | platform manifest, linux/amd64 (`candidate-publish.yml` refuses a multi-platform index; config digest = image id) |
| image_id | `sha256:5ef61f10981a67e67186d04968b0e3775335e0471824113d6e2ffbbaf9279a29` (the config digest) |
| config_digest | `sha256:5ef61f10981a67e67186d04968b0e3775335e0471824113d6e2ffbbaf9279a29` |
| platform | `linux/amd64` |
| tags | `candidate-e4bfef6a35e9`, `sha-e4bfef6a35e9a21b0335cf27d56ac2489e9609e9` |
| provenance | none: `candidate-publish.yml` attests only `*-service` images, and publish run 48077087834 logs `skip attestation (not *-service): web`. The N-17 deploy provenance gate skips web too; the map guard owns web verification (digest bind and `pull_policy: never`) |
| scan | Trivy `aquasec/trivy:0.64.1` (security-ci container scan: CRITICAL fixed (all packages) + HIGH/CRITICAL fixed (libraries); ignorefile .trivyignore.yaml): fixed CRITICAL 0, fixed HIGH 0; critical gate pass, library gate pass, gate pass |
| rollback | `ghcr.io/adberilgen35/parkio/web@sha256:5312ab412ad31b8670857ceb82e5cf8b473870b730359573ec1e009a9e2aefd9`: the previous pin (source `55cd9d16222f57ff4a6dfc0f6ff9bb0de650d81e`, publish run 47885483048) |
| rollback_provenance | web is outside the N-17 provenance gate (the map guard owns it); the rollback image is the previous pin, recorded in `pin-evidence-web-55cd9d16222f.md` |
| merge | pending: the pin PR for this release (a source change; merging it starts no deployment) |
| deploy | not deployed: deploying this pin is a separate, owner-authorized step |
