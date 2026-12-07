# Pin evidence — moderation-service

| Field | Value |
|---|---|
| source_sha | `55cd9d16222f57ff4a6dfc0f6ff9bb0de650d81e` |
| candidate_images_run | [47881968698](https://github.com/ADBERILGEN35/parkio/actions/runs/47881968698) (verdict `accepted-candidate`) |
| candidate_publish_run | [47885483048](https://github.com/ADBERILGEN35/parkio/actions/runs/47885483048) |
| new_pin | `ghcr.io/adberilgen35/parkio/moderation-service@sha256:da64b241c09f00943f16112b312d0f8849699b165fea2828fa677eb86facb8c6` |
| digest_kind | platform manifest, linux/amd64 (`candidate-publish.yml` refuses a multi-platform index; config digest = image id) |
| image_id | `sha256:eab1610640f788f1ba39168a103afc6894ecbb129c398872348ea3fc3bca41fc` (the config digest) |
| config_digest | `sha256:eab1610640f788f1ba39168a103afc6894ecbb129c398872348ea3fc3bca41fc` |
| platform | `linux/amd64` |
| tags | `candidate-55cd9d16222f`, `sha-55cd9d16222f57ff4a6dfc0f6ff9bb0de650d81e` |
| provenance | SLSA v1 provenance, attested keyless by `candidate-publish.yml` on `refs/heads/api` and verified with `cosign verify-attestation` in publish run 47885483048 (`verified attestation for ghcr.io/adberilgen35/parkio/moderation-service@sha256:da64b241c09f00943f16112b312d0f8849699b165fea2828fa677eb86facb8c6`) |
| scan | Trivy `aquasec/trivy:0.64.1` (security-ci container scan: CRITICAL fixed (all packages) + HIGH/CRITICAL fixed (libraries); ignorefile .trivyignore.yaml): fixed CRITICAL 0, fixed HIGH 0; critical gate pass, library gate pass, gate pass |
| rollback | `none`: forward fix only, because earlier moderation-service images cannot load `EXPIRED` cases (#835), which the schema check does not catch. The schema is also ahead of them after V16 to V20. The previous pin `ghcr.io/adberilgen35/parkio/moderation-service@sha256:94fc37a83f5134bc85fc745dd2596dcc8e9965328b0a157ed76d8b681b16bca8` (source `3e2a5ec45fa34e884bfb91860f24971bc46b771d`, publish run 47149624399) is not a recovery target |
| rollback_provenance | none: no rollback image |
| merge | pending: the pin PR for this release (a source change; merging it starts no deployment) |
| deploy | not deployed: deploying this pin is a separate, owner-authorized step |
