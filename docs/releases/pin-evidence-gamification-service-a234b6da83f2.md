# Pin evidence — gamification-service

| Field | Value |
|---|---|
| source_sha | `a234b6da83f292468dc572dbc2121115dbb2d686` |
| candidate_images_run | [51263672566](https://github.com/ADBERILGEN35/parkio/actions/runs/51263672566) (verdict `accepted-candidate`) |
| candidate_publish_run | [51265276328](https://github.com/ADBERILGEN35/parkio/actions/runs/51265276328) |
| new_pin | `ghcr.io/adberilgen35/parkio/gamification-service@sha256:82696a8a7b8a2ac5d4b91973170bfb3d486b81d17606a3adafe1ec218ef995c3` |
| digest_kind | platform manifest, linux/amd64 (`candidate-publish.yml` refuses a multi-platform index; config digest = image id) |
| image_id | `sha256:e45f3ec35390b1afd8c4cc2f2954b4a6925973b572c0851dc6923d22478a590c` (the config digest) |
| config_digest | `sha256:e45f3ec35390b1afd8c4cc2f2954b4a6925973b572c0851dc6923d22478a590c` |
| platform | `linux/amd64` |
| tags | `candidate-a234b6da83f2`, `sha-a234b6da83f292468dc572dbc2121115dbb2d686` |
| provenance | SLSA v1 provenance, attested keyless by `candidate-publish.yml` on `refs/heads/api` and verified with `cosign verify-attestation` in publish run 51265276328 (`verified attestation for ghcr.io/adberilgen35/parkio/gamification-service@sha256:82696a8a7b8a2ac5d4b91973170bfb3d486b81d17606a3adafe1ec218ef995c3`) |
| scan | Trivy `aquasec/trivy:0.64.1` (security-ci container scan: CRITICAL fixed (all packages) + HIGH/CRITICAL fixed (libraries); ignorefile .trivyignore.yaml): fixed CRITICAL 0, fixed HIGH 0; critical gate pass, library gate pass, gate pass |
| rollback | `ghcr.io/adberilgen35/parkio/gamification-service@sha256:74badf3d8c7f244d1d3c7894cc719b6810992d225af0144601fadae45d62a0a5`: the previous pin (source `69232b0e780e419651a9502a3bf960524053db76`, publish run 48949636568) |
| rollback_provenance | the rollback image is the previous pin, attested and verified with `cosign verify-attestation` in publish run 48949636568 (`pin-evidence-gamification-service-69232b0e780e.md`) |
| merge | pending: the pin PR for this release (a source change; merging it starts no deployment) |
| deploy | not deployed: deploying this pin is a separate, owner-authorized step |
