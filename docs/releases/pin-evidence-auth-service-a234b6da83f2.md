# Pin evidence — auth-service

| Field | Value |
|---|---|
| source_sha | `a234b6da83f292468dc572dbc2121115dbb2d686` |
| candidate_images_run | [51263672566](https://github.com/ADBERILGEN35/parkio/actions/runs/51263672566) (verdict `accepted-candidate`) |
| candidate_publish_run | [51265276328](https://github.com/ADBERILGEN35/parkio/actions/runs/51265276328) |
| new_pin | `ghcr.io/adberilgen35/parkio/auth-service@sha256:c300aa306f81ef86b998d9bb26edc551593b5da204538446dfec10b738fc0c7e` |
| digest_kind | platform manifest, linux/amd64 (`candidate-publish.yml` refuses a multi-platform index; config digest = image id) |
| image_id | `sha256:28db5e89546ee2398bf807c766a4e0adc0086159319753d94e3738847cc2c150` (the config digest) |
| config_digest | `sha256:28db5e89546ee2398bf807c766a4e0adc0086159319753d94e3738847cc2c150` |
| platform | `linux/amd64` |
| tags | `candidate-a234b6da83f2`, `sha-a234b6da83f292468dc572dbc2121115dbb2d686` |
| provenance | SLSA v1 provenance, attested keyless by `candidate-publish.yml` on `refs/heads/api` and verified with `cosign verify-attestation` in publish run 51265276328 (`verified attestation for ghcr.io/adberilgen35/parkio/auth-service@sha256:c300aa306f81ef86b998d9bb26edc551593b5da204538446dfec10b738fc0c7e`) |
| scan | Trivy `aquasec/trivy:0.64.1` (security-ci container scan: CRITICAL fixed (all packages) + HIGH/CRITICAL fixed (libraries); ignorefile .trivyignore.yaml): fixed CRITICAL 0, fixed HIGH 0; critical gate pass, library gate pass, gate pass |
| rollback | `ghcr.io/adberilgen35/parkio/auth-service@sha256:bbea6ced9f3ea5ed0db82385c2ec071688c8c515ebcdbd439e9f2501db9f74ab`: the previous pin (source `69232b0e780e419651a9502a3bf960524053db76`, publish run 48949636568) |
| rollback_provenance | the rollback image is the previous pin, attested and verified with `cosign verify-attestation` in publish run 48949636568 (`pin-evidence-auth-service-69232b0e780e.md`) |
| merge | pending: the pin PR for this release (a source change; merging it starts no deployment) |
| deploy | not deployed: deploying this pin is a separate, owner-authorized step |
