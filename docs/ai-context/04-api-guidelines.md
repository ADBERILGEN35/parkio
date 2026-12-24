# 04 — API Guidelines

Applies to synchronous REST APIs exposed by services (behind `gateway-service`).

## Style

- **REST/JSON.** Resource-oriented, plural nouns, below the name of the service's area:
  `/api/v1/parking/spots/{spotId}`, `/api/v1/parking/sessions`.
- **Versioned** path prefix: `/api/v1/...`. Breaking changes → new version.
- Use proper HTTP methods/status codes:
  - `GET` (safe), `POST` (create), `PUT`/`PATCH` (update), `DELETE` (remove).
  - `200/201/204` success, `400` validation, `401/403` auth, `404` missing,
    `409` conflict, `422` business-rule rejection, `429` rate limit, `5xx` server.
- Pagination for collections: `?page=&size=` (or cursor for large/geo sets);
  return `page`, `size`, `totalElements` style metadata.
- Geo queries use explicit params: `lat`, `lng`, a radius in metres and `limit`
  (`GET /api/v1/parking/spots/nearby?lat=&lng=&radius=&limit=`).

## Contracts

- DTOs live in `presentation`; **never expose domain entities directly**.
- Validate inputs with `spring-boot-starter-validation` (`@Valid`, constraints) in
  `presentation`; map to domain commands in `application`.
- Document every public endpoint with **OpenAPI** annotations; each service serves its own
  spec ([openapi.md](../architecture/openapi.md)). `PARKIO-API-REFERENCE.md` is the page for
  people who write a client.

## Errors

- Consistent error body, e.g.:
  ```json
  {
    "code": "SPOT_EXPIRED",
    "message": "...",
    "traceId": "...",
    "timestamp": "2026-06-09T10:00:00Z"
  }
  ```
- `traceId` is the request's `X-Correlation-Id`; services generate one when the
  header is absent. Clients should include it in support reports.
- Map domain exceptions to HTTP via `@RestControllerAdvice` in `presentation`.
  Never leak stack traces or internal details.

## Idempotency & concurrency

- **Write endpoints** that create something accept an `Idempotency-Key` header; replays
  return the original result from the table `idempotency_records` (media-service and
  parking-service). Required for create/claim operations.
- Use optimistic locking (version field) for spot status transitions; conflicts →
  `409`.

## Inter-service calls

- Use Spring's `RestClient` in `infrastructure`, against the other service's `/internal/**`
  endpoints, which the gateway never routes. Each call carries the shared `X-Gateway-Auth`
  secret.
- Set timeouts and a fallback/circuit breaker (Resilience4j).
- Propagate `X-Correlation-Id`. Pass IDs, not embedded objects.
- Do not chain synchronous calls deeply; prefer events for side effects.

## Auth

- `gateway-service` enforces authentication and forwards identity downstream.
- Services authorize per-endpoint using roles/claims from `auth-service` tokens.
