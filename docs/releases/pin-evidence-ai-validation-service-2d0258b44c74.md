# Pin evidence — ai-validation-service

| Field | Value |
|---|---|
| source_sha | `2d0258b44c74c63f82930fbbfc28bd5f9c34feda` |
| candidate_images_run | [51333748558](https://github.com/ADBERILGEN35/parkio/actions/runs/51333748558) (verdict `accepted-candidate`) |
| candidate_publish_run | [51336220620](https://github.com/ADBERILGEN35/parkio/actions/runs/51336220620) |
| new_pin | `ghcr.io/adberilgen35/parkio/ai-validation-service@sha256:11689a584db4bbf46766014e7668a2fb0868fe27ba4fa269d074b6a7eb20b86c` |
| digest_kind | platform manifest, linux/amd64 (`candidate-publish.yml` refuses a multi-platform index; config digest = image id) |
| image_id | `sha256:88d3921650f228957f8dce63a61f07bc848a1e75abbc4859296ff4be70c893e9` (the config digest) |
| config_digest | `sha256:88d3921650f228957f8dce63a61f07bc848a1e75abbc4859296ff4be70c893e9` |
| platform | `linux/amd64` |
| tags | `candidate-2d0258b44c74`, `sha-2d0258b44c74c63f82930fbbfc28bd5f9c34feda` |
| provenance | SLSA v1 provenance, attested keyless by `candidate-publish.yml` on `refs/heads/api` and verified with `cosign verify-attestation` in publish run 51336220620 (`verified attestation for ghcr.io/adberilgen35/parkio/ai-validation-service@sha256:11689a584db4bbf46766014e7668a2fb0868fe27ba4fa269d074b6a7eb20b86c`) |
| scan | Trivy `aquasec/trivy:0.64.1` (security-ci container scan: CRITICAL fixed (all packages) + HIGH/CRITICAL fixed (libraries); ignorefile .trivyignore.yaml): fixed CRITICAL 0, fixed HIGH 0; critical gate pass, library gate pass, gate pass |
| rollback | `ghcr.io/adberilgen35/parkio/ai-validation-service@sha256:d1fe850a7de71583b1c9b7952b6e1dffbaaf578c49870b47559f2aac02f95fae`: the previous pin (source `a234b6da83f292468dc572dbc2121115dbb2d686`, publish run 51265276328) |
| rollback_provenance | the rollback image is the previous pin, attested and verified with `cosign verify-attestation` in publish run 51265276328 (`pin-evidence-ai-validation-service-a234b6da83f2.md`) |
| merge | pending: the pin PR for this release (a source change; merging it starts no deployment) |
| deploy | not deployed: deploying this pin is a separate, owner-authorized step |
