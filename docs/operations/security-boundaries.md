# Security boundary verification (hosted-beta)

Scripts and CI checks that prove the edge is the only ingress and unsafe paths are rejected.

## Automated checks

| Check | Where |
|-------|--------|
| Gateway path traversal returns `400 INVALID_REQUEST_PATH` | `runtime-validation.yml`, `gateway-service` unit tests |
| Direct service access returns `401 GATEWAY_AUTH_REQUIRED` | `runtime-validation.yml` |
| Hosted-beta compose renders | `observability-validation.yml`, `runtime-validation.yml` |
| Boundary script (optional on host) | `scripts/verify-security-boundaries.sh` |

## Kafka ACL / network segmentation

**Not enforced in Docker Compose.** The single-node KRaft broker uses plaintext listeners on the private `parkio-backend` network. Any container on that network can produce/consume any topic.

**Owner/infra task for public production:**

- Enable SASL/SSL or mTLS on Kafka brokers.
- Define per-service ACLs (produce/consume only on owned topics and consumer groups).
- Prefer managed Kafka with IAM/ACL policies.

Do not treat the current compose stack as Kafka-zero-trust.

## Manual probes (running local stack)

```bash
# --path-as-is: without it curl resolves the dots itself, and the answer is 401
curl --path-as-is -sS -o /dev/null -w '%{http_code}\n' \
  'http://localhost:8080/api/v1/analytics/users/../overview'
# expect 400

curl -sS 'http://localhost:8083/api/v1/parking/spots/nearby?latitude=41&longitude=29&radiusMeters=1000'
# expect 401 GATEWAY_AUTH_REQUIRED

# both traversal probes; exits 1 when one of them is not answered with 400
PARKIO_ENV_FILE=docker/.env ./scripts/verify-security-boundaries.sh
```
