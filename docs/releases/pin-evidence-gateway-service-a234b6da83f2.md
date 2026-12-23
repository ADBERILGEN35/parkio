# Pin evidence — gateway-service

| Field | Value |
|---|---|
| source_sha | `a234b6da83f292468dc572dbc2121115dbb2d686` |
| candidate_images_run | [51263672566](https://github.com/ADBERILGEN35/parkio/actions/runs/51263672566) (verdict `accepted-candidate`) |
| candidate_publish_run | [51265276328](https://github.com/ADBERILGEN35/parkio/actions/runs/51265276328) |
| new_pin | `ghcr.io/adberilgen35/parkio/gateway-service@sha256:aa8f124cdc7a48ecb2c8ba871b1eb891dae703d483c8fa52d3ef5850da095da7` |
| digest_kind | platform manifest, linux/amd64 (`candidate-publish.yml` refuses a multi-platform index; config digest = image id) |
| image_id | `sha256:f795bd39b3ad93282ec11ef745af10c18d95ece228c3a2b3e2ad1277dbe96f97` (the config digest) |
| config_digest | `sha256:f795bd39b3ad93282ec11ef745af10c18d95ece228c3a2b3e2ad1277dbe96f97` |
| platform | `linux/amd64` |
| tags | `candidate-a234b6da83f2`, `sha-a234b6da83f292468dc572dbc2121115dbb2d686` |
| provenance | SLSA v1 provenance, attested keyless by `candidate-publish.yml` on `refs/heads/api` and verified with `cosign verify-attestation` in publish run 51265276328 (`verified attestation for ghcr.io/adberilgen35/parkio/gateway-service@sha256:aa8f124cdc7a48ecb2c8ba871b1eb891dae703d483c8fa52d3ef5850da095da7`) |
| scan | Trivy `aquasec/trivy:0.64.1` (security-ci container scan: CRITICAL fixed (all packages) + HIGH/CRITICAL fixed (libraries); ignorefile .trivyignore.yaml): fixed CRITICAL 0, fixed HIGH 0; critical gate pass, library gate pass, gate pass |
| rollback | `ghcr.io/adberilgen35/parkio/gateway-service@sha256:7eaec1718c2c99bdbaa56e8e8c8c758f5d507a8a30dfeee0ae89154dccbbb55a`: the previous pin (source `69232b0e780e419651a9502a3bf960524053db76`, publish run 48949636568) |
| rollback_provenance | the rollback image is the previous pin, attested and verified with `cosign verify-attestation` in publish run 48949636568 (`pin-evidence-gateway-service-69232b0e780e.md`) |
| merge | pending: the pin PR for this release (a source change; merging it starts no deployment) |
| deploy | not deployed: deploying this pin is a separate, owner-authorized step |
