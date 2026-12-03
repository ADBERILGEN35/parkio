# Pin evidence — moderation-service

| Field | Value |
|---|---|
| source_sha | `3e2a5ec45fa34e884bfb91860f24971bc46b771d` |
| candidate_images_run | [47145668873](https://github.com/ADBERILGEN35/parkio/actions/runs/47145668873) (verdict `accepted-candidate` on attempt 2; attempt 1 failed on a Maven Central HTTP 429 in the notification-service build) |
| candidate_publish_run | [47149624399](https://github.com/ADBERILGEN35/parkio/actions/runs/47149624399) |
| new_pin | `ghcr.io/adberilgen35/parkio/moderation-service@sha256:94fc37a83f5134bc85fc745dd2596dcc8e9965328b0a157ed76d8b681b16bca8` |
| digest_kind | platform manifest, linux/amd64 (`candidate-publish.yml` refuses a multi-platform index; config digest = image id) |
| image_id | `sha256:f313fcc556abefe5b88c401e7b522efb4f973810b1438df4cf944d00c1664e82` (the config digest) |
| config_digest | `sha256:f313fcc556abefe5b88c401e7b522efb4f973810b1438df4cf944d00c1664e82` |
| platform | `linux/amd64` |
| tags | `candidate-3e2a5ec45fa3`, `sha-3e2a5ec45fa34e884bfb91860f24971bc46b771d` |
| provenance | SLSA v1 provenance, attested keyless by `candidate-publish.yml` on `refs/heads/api` and verified with `cosign verify-attestation` in publish run 47149624399 (`verified attestation for ghcr.io/adberilgen35/parkio/moderation-service@sha256:94fc37a83f5134bc85fc745dd2596dcc8e9965328b0a157ed76d8b681b16bca8`) |
| scan | Trivy `aquasec/trivy:0.64.1` (security-ci container scan: CRITICAL fixed (all packages) + HIGH/CRITICAL fixed (libraries); ignorefile .trivyignore.yaml): fixed CRITICAL 0, fixed HIGH 3; critical gate pass, library gate pass, gate pass |
| rollback | `none`: forward fix only, because earlier moderation-service images cannot load moderation cases with reason `AI_UNCERTAIN` (#823), and no migration flags it. The previous pin `ghcr.io/adberilgen35/parkio/moderation-service@sha256:80b705779b83edb4a4e1a4d7e31d002c8d7418f30b334c3bd9b25821ae1bcd16` (source `3de537c352c4e34b295fa47cf631beccc1b7036c`, publish run 46973478030), which production runs now, is not a recovery target |
| rollback_provenance | none: no rollback image |
| merge | pending: the pin PR for this release (a source change; merging it starts no deployment) |
| deploy | not deployed: deploying this pin is a separate, owner-authorized step |
