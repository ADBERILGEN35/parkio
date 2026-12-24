# Pin evidence — auth-service

| Field | Value |
|---|---|
| source_sha | `73e0d8428b97ce19c2beedc39b39d7c947e4ad6d` |
| candidate_images_run | [51613990977](https://github.com/ADBERILGEN35/parkio/actions/runs/51613990977) (verdict `accepted-candidate`) |
| candidate_publish_run | [51618344030](https://github.com/ADBERILGEN35/parkio/actions/runs/51618344030) |
| new_pin | `ghcr.io/adberilgen35/parkio/auth-service@sha256:41a42463f733705bb8a7bddea1a2437f7d2c89da0cf2ce783a1597c76f32dc3c` |
| digest_kind | platform manifest, linux/amd64 (`candidate-publish.yml` refuses a multi-platform index; config digest = image id) |
| image_id | `sha256:2f3dc4554bb6ef51b210836684d14ae3e25c39a69815e32347e0e76e4f69852c` (the config digest) |
| config_digest | `sha256:2f3dc4554bb6ef51b210836684d14ae3e25c39a69815e32347e0e76e4f69852c` |
| platform | `linux/amd64` |
| tags | `candidate-73e0d8428b97`, `sha-73e0d8428b97ce19c2beedc39b39d7c947e4ad6d` |
| provenance | SLSA v1 provenance, attested keyless by `candidate-publish.yml` on `refs/heads/api` and verified with `cosign verify-attestation` in publish run 51618344030 (`verified attestation for ghcr.io/adberilgen35/parkio/auth-service@sha256:41a42463f733705bb8a7bddea1a2437f7d2c89da0cf2ce783a1597c76f32dc3c`) |
| scan | Trivy `aquasec/trivy:0.64.1@sha256:a8ca29078522f30393bdb34225e4c0994d38f37083be81a42da3a2a7e1488e9e` (security-ci container scan: CRITICAL fixed (all packages) + HIGH/CRITICAL fixed (libraries); ignorefile .trivyignore.yaml): fixed CRITICAL 0, fixed HIGH 0; critical gate pass, library gate pass, gate pass |
| rollback | `ghcr.io/adberilgen35/parkio/auth-service@sha256:01924b2fe4be9d2078ce521bf383e69e1486da511c11a251a0368167529aa433`: the previous pin (source `2d0258b44c74c63f82930fbbfc28bd5f9c34feda`, publish run 51336220620) |
| rollback_provenance | the rollback image is the previous pin, attested and verified with `cosign verify-attestation` in publish run 51336220620 (`pin-evidence-auth-service-2d0258b44c74.md`) |
