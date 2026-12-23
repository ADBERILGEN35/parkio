# Pin evidence — media-service

| Field | Value |
|---|---|
| source_sha | `a234b6da83f292468dc572dbc2121115dbb2d686` |
| candidate_images_run | [51263672566](https://github.com/ADBERILGEN35/parkio/actions/runs/51263672566) (verdict `accepted-candidate`) |
| candidate_publish_run | [51265276328](https://github.com/ADBERILGEN35/parkio/actions/runs/51265276328) |
| new_pin | `ghcr.io/adberilgen35/parkio/media-service@sha256:d9cd11c8ebd94059554817509f8699d3f7ea4383bfc98d8253c811a4268fae12` |
| digest_kind | platform manifest, linux/amd64 (`candidate-publish.yml` refuses a multi-platform index; config digest = image id) |
| image_id | `sha256:e75124a16cc3009e21b62457b82afa510711cd830228aadc76390da58ecdc6f5` (the config digest) |
| config_digest | `sha256:e75124a16cc3009e21b62457b82afa510711cd830228aadc76390da58ecdc6f5` |
| platform | `linux/amd64` |
| tags | `candidate-a234b6da83f2`, `sha-a234b6da83f292468dc572dbc2121115dbb2d686` |
| provenance | SLSA v1 provenance, attested keyless by `candidate-publish.yml` on `refs/heads/api` and verified with `cosign verify-attestation` in publish run 51265276328 (`verified attestation for ghcr.io/adberilgen35/parkio/media-service@sha256:d9cd11c8ebd94059554817509f8699d3f7ea4383bfc98d8253c811a4268fae12`) |
| scan | Trivy `aquasec/trivy:0.64.1` (security-ci container scan: CRITICAL fixed (all packages) + HIGH/CRITICAL fixed (libraries); ignorefile .trivyignore.yaml): fixed CRITICAL 0, fixed HIGH 0; critical gate pass, library gate pass, gate pass |
| rollback | `ghcr.io/adberilgen35/parkio/media-service@sha256:f9d5ff17d9ef5042bce3e07e6501c6139d34eb484beeaf165e78ea78881840c7`: the previous pin (source `69232b0e780e419651a9502a3bf960524053db76`, publish run 48949636568) |
| rollback_provenance | the rollback image is the previous pin, attested and verified with `cosign verify-attestation` in publish run 48949636568 (`pin-evidence-media-service-69232b0e780e.md`) |
| merge | pending: the pin PR for this release (a source change; merging it starts no deployment) |
| deploy | not deployed: deploying this pin is a separate, owner-authorized step |
