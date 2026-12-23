# Pin evidence — user-service

| Field | Value |
|---|---|
| source_sha | `a234b6da83f292468dc572dbc2121115dbb2d686` |
| candidate_images_run | [51263672566](https://github.com/ADBERILGEN35/parkio/actions/runs/51263672566) (verdict `accepted-candidate`) |
| candidate_publish_run | [51265276328](https://github.com/ADBERILGEN35/parkio/actions/runs/51265276328) |
| new_pin | `ghcr.io/adberilgen35/parkio/user-service@sha256:3ec9fd934b95b15ef2851788b67409cc1a9aa1e15d58fed8bad22bfbdb91c007` |
| digest_kind | platform manifest, linux/amd64 (`candidate-publish.yml` refuses a multi-platform index; config digest = image id) |
| image_id | `sha256:9b961c53cf0220edb5a0f52be0f615d40049b9abf7d521483c0593b104684e90` (the config digest) |
| config_digest | `sha256:9b961c53cf0220edb5a0f52be0f615d40049b9abf7d521483c0593b104684e90` |
| platform | `linux/amd64` |
| tags | `candidate-a234b6da83f2`, `sha-a234b6da83f292468dc572dbc2121115dbb2d686` |
| provenance | SLSA v1 provenance, attested keyless by `candidate-publish.yml` on `refs/heads/api` and verified with `cosign verify-attestation` in publish run 51265276328 (`verified attestation for ghcr.io/adberilgen35/parkio/user-service@sha256:3ec9fd934b95b15ef2851788b67409cc1a9aa1e15d58fed8bad22bfbdb91c007`) |
| scan | Trivy `aquasec/trivy:0.64.1` (security-ci container scan: CRITICAL fixed (all packages) + HIGH/CRITICAL fixed (libraries); ignorefile .trivyignore.yaml): fixed CRITICAL 0, fixed HIGH 0; critical gate pass, library gate pass, gate pass |
| rollback | `ghcr.io/adberilgen35/parkio/user-service@sha256:ace664311d3163ced9ba5a394e96562dfd27842cb2ea92da249d0eebe3c14dcd`: the previous pin (source `69232b0e780e419651a9502a3bf960524053db76`, publish run 48949636568) |
| rollback_provenance | the rollback image is the previous pin, attested and verified with `cosign verify-attestation` in publish run 48949636568 (`pin-evidence-user-service-69232b0e780e.md`) |
| merge | pending: the pin PR for this release (a source change; merging it starts no deployment) |
| deploy | not deployed: deploying this pin is a separate, owner-authorized step |
