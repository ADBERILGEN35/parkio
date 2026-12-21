# Pin evidence — ai-validation-service

| Field | Value |
|---|---|
| source_sha | `b82d61304567c656b40d0909aa3fe815aab9fb57` |
| candidate_images_run | [50052532505](https://github.com/ADBERILGEN35/parkio/actions/runs/50052532505) (verdict `accepted-candidate`) |
| candidate_publish_run | [50888575092](https://github.com/ADBERILGEN35/parkio/actions/runs/50888575092) |
| new_pin | `ghcr.io/adberilgen35/parkio/ai-validation-service@sha256:68a9e8b63b1e233fc4023d1cf6f6e4cc36bef163d6d13c67025f0a597dbefdad` |
| digest_kind | platform manifest, linux/amd64 (`candidate-publish.yml` refuses a multi-platform index; config digest = image id) |
| image_id | `sha256:d524513c64c38a6f21e2717e70da0c1a574d9b67697256a5c88de50e76086bef` (the config digest) |
| config_digest | `sha256:d524513c64c38a6f21e2717e70da0c1a574d9b67697256a5c88de50e76086bef` |
| platform | `linux/amd64` |
| tags | `candidate-b82d61304567`, `sha-b82d61304567c656b40d0909aa3fe815aab9fb57` |
| provenance | SLSA v1 provenance, attested keyless by `candidate-publish.yml` on `refs/heads/api` and verified with `cosign verify-attestation` in publish run 50888575092 (`verified attestation for ghcr.io/adberilgen35/parkio/ai-validation-service@sha256:68a9e8b63b1e233fc4023d1cf6f6e4cc36bef163d6d13c67025f0a597dbefdad`) |
| scan | Trivy `aquasec/trivy:0.64.1` (security-ci container scan: CRITICAL fixed (all packages) + HIGH/CRITICAL fixed (libraries); ignorefile .trivyignore.yaml): fixed CRITICAL 0, fixed HIGH 4; critical gate pass, library gate pass, gate pass |
| rollback | `ghcr.io/adberilgen35/parkio/ai-validation-service@sha256:c68ca6a8715e11e3e42430ed69e66db31ebebd2443f744226dd48f044569f64e`: the previous pin (source `69232b0e780e419651a9502a3bf960524053db76`, publish run 48949636568) |
| rollback_provenance | the rollback image is the previous pin, attested and verified with `cosign verify-attestation` in publish run 48949636568 (`pin-evidence-ai-validation-service-69232b0e780e.md`) |
| merge | pending: the pin PR for this release (a source change; merging it starts no deployment) |
| deploy | not deployed: deploying this pin is a separate, owner-authorized step |
