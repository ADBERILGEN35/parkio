# Pin evidence — web

| Field | Value |
|---|---|
| source_sha | `b82d61304567c656b40d0909aa3fe815aab9fb57` |
| candidate_images_run | [50052532505](https://github.com/ADBERILGEN35/parkio/actions/runs/50052532505) (verdict `accepted-candidate`) |
| candidate_publish_run | [50888575092](https://github.com/ADBERILGEN35/parkio/actions/runs/50888575092) |
| new_pin | `ghcr.io/adberilgen35/parkio/web@sha256:e3bb31fe1d99ae0f2f2c743525676635da5a4ab2f76c3c76b6365ae1bffc6b85` |
| digest_kind | platform manifest, linux/amd64 (`candidate-publish.yml` refuses a multi-platform index; config digest = image id) |
| image_id | `sha256:a5c0d3db9975a35aa82613a957bcfd18f35e5f76662544e8874faed9f7ce6886` (the config digest) |
| config_digest | `sha256:a5c0d3db9975a35aa82613a957bcfd18f35e5f76662544e8874faed9f7ce6886` |
| platform | `linux/amd64` |
| tags | `candidate-b82d61304567`, `sha-b82d61304567c656b40d0909aa3fe815aab9fb57` |
| provenance | none: `candidate-publish.yml` attests only `*-service` images, and publish run 50888575092 logs `skip attestation (not *-service): web`. The N-17 deploy provenance gate skips web too; the map guard owns web verification (digest bind and `pull_policy: never`) |
| scan | Trivy `aquasec/trivy:0.64.1` (security-ci container scan: CRITICAL fixed (all packages) + HIGH/CRITICAL fixed (libraries); ignorefile .trivyignore.yaml): fixed CRITICAL 0, fixed HIGH 0; critical gate pass, library gate pass, gate pass |
| rollback | `ghcr.io/adberilgen35/parkio/web@sha256:fd920187a7a89afa528995fe59257cda5da5624c2f171264732f77c2e8f890ba`: the previous pin (source `69232b0e780e419651a9502a3bf960524053db76`, publish run 48949636568) |
| rollback_provenance | web is outside the N-17 provenance gate (the map guard owns it); the rollback image is the previous pin, recorded in `pin-evidence-web-69232b0e780e.md` |
| merge | pending: the pin PR for this release (a source change; merging it starts no deployment) |
| deploy | not deployed: deploying this pin is a separate, owner-authorized step |
