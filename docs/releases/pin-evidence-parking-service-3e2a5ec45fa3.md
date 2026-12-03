# Pin evidence — parking-service

| Field | Value |
|---|---|
| source_sha | `3e2a5ec45fa34e884bfb91860f24971bc46b771d` |
| candidate_images_run | [47145668873](https://github.com/ADBERILGEN35/parkio/actions/runs/47145668873) (verdict `accepted-candidate` on attempt 2; attempt 1 failed on a Maven Central HTTP 429 in the notification-service build) |
| candidate_publish_run | [47149624399](https://github.com/ADBERILGEN35/parkio/actions/runs/47149624399) |
| new_pin | `ghcr.io/adberilgen35/parkio/parking-service@sha256:9759027c3e975457973810066758c1e58ded74fe00566bc165ce65a6334771bd` |
| digest_kind | platform manifest, linux/amd64 (`candidate-publish.yml` refuses a multi-platform index; config digest = image id) |
| image_id | `sha256:757a8c65724d798cbc4dd93921aee3d69d0008a7d79c47242b20bda2dd87dbba` (the config digest) |
| config_digest | `sha256:757a8c65724d798cbc4dd93921aee3d69d0008a7d79c47242b20bda2dd87dbba` |
| platform | `linux/amd64` |
| tags | `candidate-3e2a5ec45fa3`, `sha-3e2a5ec45fa34e884bfb91860f24971bc46b771d` |
| provenance | SLSA v1 provenance, attested keyless by `candidate-publish.yml` on `refs/heads/api` and verified with `cosign verify-attestation` in publish run 47149624399 (`verified attestation for ghcr.io/adberilgen35/parkio/parking-service@sha256:9759027c3e975457973810066758c1e58ded74fe00566bc165ce65a6334771bd`) |
| scan | Trivy `aquasec/trivy:0.64.1` (security-ci container scan: CRITICAL fixed (all packages) + HIGH/CRITICAL fixed (libraries); ignorefile .trivyignore.yaml): fixed CRITICAL 0, fixed HIGH 3; critical gate pass, library gate pass, gate pass |
| rollback | `none`: forward fix only, because moderation-service asks this image's internal submitter check before every review-queue decision and every decision on a spot case that does not carry the owner's id (#823); with an earlier parking-service image alone, those decisions fail closed with 503 `PARKING_UNAVAILABLE`. The previous pin `ghcr.io/adberilgen35/parkio/parking-service@sha256:0f27d4be3146cbaa665a9605985a03e32e38b253c818b5d65254f42a47d81372` (source `3de537c352c4e34b295fa47cf631beccc1b7036c`, publish run 46973478030), which production runs now, is not a recovery target |
| rollback_provenance | none: no rollback image |
| merge | pending: the pin PR for this release (a source change; merging it starts no deployment) |
| deploy | not deployed: deploying this pin is a separate, owner-authorized step |
