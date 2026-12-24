# Gateway Timeout Governance (WP-06.2)

## Global downstream budgets

Configured in `services/gateway-service/src/main/resources/application.yml`:

| Property | Default | Unit |
|----------|---------|------|
| `PARKIO_GATEWAY_DOWNSTREAM_CONNECT_TIMEOUT` | 2000 | ms |
| `PARKIO_GATEWAY_DOWNSTREAM_RESPONSE_TIMEOUT` | 30s | duration |

Spring path: `spring.cloud.gateway.server.webflux.httpclient.*`

## Routes with a response timeout of their own

| Route id | Property | Default | Why |
|----------|----------|---------|-----|
| media-service | `PARKIO_GATEWAY_MEDIA_RESPONSE_TIMEOUT` | 120s | The timeout also covers sending the request body, and the apps give a photo upload 120 s. |
| ai-validation-service | `PARKIO_GATEWAY_AI_VALIDATION_RESPONSE_TIMEOUT` | 90s | A moderator's photo check answers when it is done: up to 56 s by the default limits of ai-validation-service. |

Set on the route as `metadata.response-timeout`, a duration like the global one. A variable that
is set but empty gives the route `metadata.response-timeout-default`.

## Edge auxiliary clients (pre-existing)

| Client | Property | Default |
|--------|----------|---------|
| User status | `PARKIO_USER_STATUS_TIMEOUT` | PT2S |
| Session epoch | `PARKIO_SESSION_EPOCH_TIMEOUT` | PT2S |

## How long an address is kept

The routes, both clients above and the Redis client look the address of a container up again after 5 seconds, and
auth-service's Redis client does too. Docker's name server would allow ten minutes, so a container that came back
with another address was out of reach for that long. Fixed in `HttpClientDnsCacheConfig` and `RedisDnsCacheConfig`,
not a setting.

## Route audit status

| Route id | Connect | Response | Retry | Status |
|----------|---------|----------|-------|--------|
| auth-service | global | global | none | BASELINING |
| parking-service | global | global | none | BASELINING |
| media-service | global | 120s | none | BASELINING_REQUIRED (upload latency) |
| ai-validation-service | global | 90s | none | BASELINING_REQUIRED |
| All others | global | global | none | BASELINING |

**Policy:** No automatic retry on non-idempotent mutations.

## Verification

`GatewayDownstreamTimeoutGovernanceTest` asserts the global keys and media-service's value, and
reads the limits of ai-validation-service: raising them past the route's value fails the test.
`RouteResponseTimeoutMetadataTest` asserts the 90 s and covers how a route's value is read.

## Open

Both route values come from the limits of the callers and services, not from measured latencies, so the
baseline is still to be taken (ST-02 in `docs/releases/KNOWN-ISSUES.md`).
