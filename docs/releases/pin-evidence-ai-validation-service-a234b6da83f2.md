# Pin evidence — ai-validation-service

| Field | Value |
|---|---|
| source_sha | `a234b6da83f292468dc572dbc2121115dbb2d686` |
| candidate_images_run | [51263672566](https://github.com/ADBERILGEN35/parkio/actions/runs/51263672566) (verdict `accepted-candidate`) |
| candidate_publish_run | [51265276328](https://github.com/ADBERILGEN35/parkio/actions/runs/51265276328) |
| new_pin | `ghcr.io/adberilgen35/parkio/ai-validation-service@sha256:d1fe850a7de71583b1c9b7952b6e1dffbaaf578c49870b47559f2aac02f95fae` |
| digest_kind | platform manifest, linux/amd64 (`candidate-publish.yml` refuses a multi-platform index; config digest = image id) |
| image_id | `sha256:266e7d20204afaa6b581fe5d6d1349476233254dcf95bf1e7756dfcfb44619af` (the config digest) |
| config_digest | `sha256:266e7d20204afaa6b581fe5d6d1349476233254dcf95bf1e7756dfcfb44619af` |
| platform | `linux/amd64` |
| tags | `candidate-a234b6da83f2`, `sha-a234b6da83f292468dc572dbc2121115dbb2d686` |
| provenance | SLSA v1 provenance, attested keyless by `candidate-publish.yml` on `refs/heads/api` and verified with `cosign verify-attestation` in publish run 51265276328 (`verified attestation for ghcr.io/adberilgen35/parkio/ai-validation-service@sha256:d1fe850a7de71583b1c9b7952b6e1dffbaaf578c49870b47559f2aac02f95fae`) |
| scan | Trivy `aquasec/trivy:0.64.1` (security-ci container scan: CRITICAL fixed (all packages) + HIGH/CRITICAL fixed (libraries); ignorefile .trivyignore.yaml): fixed CRITICAL 0, fixed HIGH 0; critical gate pass, library gate pass, gate pass |
| rollback | `ghcr.io/adberilgen35/parkio/ai-validation-service@sha256:68a9e8b63b1e233fc4023d1cf6f6e4cc36bef163d6d13c67025f0a597dbefdad`: the previous pin (source `b82d61304567c656b40d0909aa3fe815aab9fb57`, publish run 50888575092) |
| rollback_provenance | the rollback image is the previous pin, attested and verified with `cosign verify-attestation` in publish run 50888575092 (`pin-evidence-ai-validation-service-b82d61304567.md`) |
| merge | pending: the pin PR for this release (a source change; merging it starts no deployment) |
| deploy | not deployed: deploying this pin is a separate, owner-authorized step |
