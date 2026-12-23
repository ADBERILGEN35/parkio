# Pin evidence — user-service

| Field | Value |
|---|---|
| source_sha | `2d0258b44c74c63f82930fbbfc28bd5f9c34feda` |
| candidate_images_run | [51333748558](https://github.com/ADBERILGEN35/parkio/actions/runs/51333748558) (verdict `accepted-candidate`) |
| candidate_publish_run | [51336220620](https://github.com/ADBERILGEN35/parkio/actions/runs/51336220620) |
| new_pin | `ghcr.io/adberilgen35/parkio/user-service@sha256:56a36eddd1902455cdfe8922b7b12627006499cb5f347c5babab9a4face8e43b` |
| digest_kind | platform manifest, linux/amd64 (`candidate-publish.yml` refuses a multi-platform index; config digest = image id) |
| image_id | `sha256:e26c01744d1a72a963acb2568874afa0ceb76f428fbe5e261db10c1a5fd33cf9` (the config digest) |
| config_digest | `sha256:e26c01744d1a72a963acb2568874afa0ceb76f428fbe5e261db10c1a5fd33cf9` |
| platform | `linux/amd64` |
| tags | `candidate-2d0258b44c74`, `sha-2d0258b44c74c63f82930fbbfc28bd5f9c34feda` |
| provenance | SLSA v1 provenance, attested keyless by `candidate-publish.yml` on `refs/heads/api` and verified with `cosign verify-attestation` in publish run 51336220620 (`verified attestation for ghcr.io/adberilgen35/parkio/user-service@sha256:56a36eddd1902455cdfe8922b7b12627006499cb5f347c5babab9a4face8e43b`) |
| scan | Trivy `aquasec/trivy:0.64.1` (security-ci container scan: CRITICAL fixed (all packages) + HIGH/CRITICAL fixed (libraries); ignorefile .trivyignore.yaml): fixed CRITICAL 0, fixed HIGH 0; critical gate pass, library gate pass, gate pass |
| rollback | `ghcr.io/adberilgen35/parkio/user-service@sha256:3ec9fd934b95b15ef2851788b67409cc1a9aa1e15d58fed8bad22bfbdb91c007`: the previous pin (source `a234b6da83f292468dc572dbc2121115dbb2d686`, publish run 51265276328) |
| rollback_provenance | the rollback image is the previous pin, attested and verified with `cosign verify-attestation` in publish run 51265276328 (`pin-evidence-user-service-a234b6da83f2.md`) |
| merge | pending: the pin PR for this release (a source change; merging it starts no deployment) |
| deploy | not deployed: deploying this pin is a separate, owner-authorized step |
