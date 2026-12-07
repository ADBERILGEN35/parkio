# Pin evidence — web

| Field | Value |
|---|---|
| source_sha | `55cd9d16222f57ff4a6dfc0f6ff9bb0de650d81e` |
| candidate_images_run | [47881968698](https://github.com/ADBERILGEN35/parkio/actions/runs/47881968698) (verdict `accepted-candidate`) |
| candidate_publish_run | [47885483048](https://github.com/ADBERILGEN35/parkio/actions/runs/47885483048) |
| new_pin | `ghcr.io/adberilgen35/parkio/web@sha256:5312ab412ad31b8670857ceb82e5cf8b473870b730359573ec1e009a9e2aefd9` |
| digest_kind | platform manifest, linux/amd64 (`candidate-publish.yml` refuses a multi-platform index; config digest = image id) |
| image_id | `sha256:e2a5fe78a0bf337a540fdeab35d288849c7c5ba101c298895e79553cbc4ed73d` (the config digest) |
| config_digest | `sha256:e2a5fe78a0bf337a540fdeab35d288849c7c5ba101c298895e79553cbc4ed73d` |
| platform | `linux/amd64` |
| tags | `candidate-55cd9d16222f`, `sha-55cd9d16222f57ff4a6dfc0f6ff9bb0de650d81e` |
| provenance | none: `candidate-publish.yml` attests only `*-service` images, and publish run 47885483048 logs `skip attestation (not *-service): web`. The N-17 deploy provenance gate skips web too; the map guard owns web verification (digest bind and `pull_policy: never`) |
| scan | Trivy `aquasec/trivy:0.64.1` (security-ci container scan: CRITICAL fixed (all packages) + HIGH/CRITICAL fixed (libraries); ignorefile .trivyignore.yaml): fixed CRITICAL 0, fixed HIGH 0; critical gate pass, library gate pass, gate pass |
| rollback | `ghcr.io/adberilgen35/parkio/web@sha256:3362691b6ff22500a55b5a9050848e017fd6c7cd34fa7be69e625693c5c5c43d`: the previous pin (source `3e2a5ec45fa34e884bfb91860f24971bc46b771d`, publish run 47149624399) |
| rollback_provenance | web is outside the N-17 provenance gate (the map guard owns it); the rollback image is the previous pin, recorded in `pin-evidence-web-3e2a5ec45fa3.md` |
| merge | pending: the pin PR for this release (a source change; merging it starts no deployment) |
| deploy | not deployed: deploying this pin is a separate, owner-authorized step |
