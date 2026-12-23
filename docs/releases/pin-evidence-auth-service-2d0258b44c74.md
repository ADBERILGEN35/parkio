# Pin evidence — auth-service

| Field | Value |
|---|---|
| source_sha | `2d0258b44c74c63f82930fbbfc28bd5f9c34feda` |
| candidate_images_run | [51333748558](https://github.com/ADBERILGEN35/parkio/actions/runs/51333748558) (verdict `accepted-candidate`) |
| candidate_publish_run | [51336220620](https://github.com/ADBERILGEN35/parkio/actions/runs/51336220620) |
| new_pin | `ghcr.io/adberilgen35/parkio/auth-service@sha256:01924b2fe4be9d2078ce521bf383e69e1486da511c11a251a0368167529aa433` |
| digest_kind | platform manifest, linux/amd64 (`candidate-publish.yml` refuses a multi-platform index; config digest = image id) |
| image_id | `sha256:81ff3c0a55805aaf203bf8e943d2cb5c2f04aeab5e28d8a7b81fcc8bbad11a02` (the config digest) |
| config_digest | `sha256:81ff3c0a55805aaf203bf8e943d2cb5c2f04aeab5e28d8a7b81fcc8bbad11a02` |
| platform | `linux/amd64` |
| tags | `candidate-2d0258b44c74`, `sha-2d0258b44c74c63f82930fbbfc28bd5f9c34feda` |
| provenance | SLSA v1 provenance, attested keyless by `candidate-publish.yml` on `refs/heads/api` and verified with `cosign verify-attestation` in publish run 51336220620 (`verified attestation for ghcr.io/adberilgen35/parkio/auth-service@sha256:01924b2fe4be9d2078ce521bf383e69e1486da511c11a251a0368167529aa433`) |
| scan | Trivy `aquasec/trivy:0.64.1` (security-ci container scan: CRITICAL fixed (all packages) + HIGH/CRITICAL fixed (libraries); ignorefile .trivyignore.yaml): fixed CRITICAL 0, fixed HIGH 0; critical gate pass, library gate pass, gate pass |
| rollback | `ghcr.io/adberilgen35/parkio/auth-service@sha256:c300aa306f81ef86b998d9bb26edc551593b5da204538446dfec10b738fc0c7e`: the previous pin (source `a234b6da83f292468dc572dbc2121115dbb2d686`, publish run 51265276328) |
| rollback_provenance | the rollback image is the previous pin, attested and verified with `cosign verify-attestation` in publish run 51265276328 (`pin-evidence-auth-service-a234b6da83f2.md`) |
| merge | pending: the pin PR for this release (a source change; merging it starts no deployment) |
| deploy | not deployed: deploying this pin is a separate, owner-authorized step |
