# gateway-service

API gateway and edge routing for all Parkio services

- **Package:** `com.parkio.gateway`
- **Default port:** `8080` (override with `SERVER_PORT`)

## Architecture

This service follows clean architecture. Source lives under
`src/main/java/com/parkio/gateway`:

| Layer            | Responsibility                                                        |
|------------------|-----------------------------------------------------------------------|
| `domain`         | Enterprise rules: entities, value objects, domain services, ports.    |
| `application`    | Use cases / orchestration of domain logic.                            |
| `infrastructure` | Adapters: persistence, messaging, external clients, configuration.    |
| `presentation`   | Inbound adapters: REST controllers, request/response models.          |
| `shared`         | Cross-cutting helpers scoped to this service only.                    |

> This service owns its own models. Domain models are **not** shared across services.

## Responsibilities

The gateway is the **only public ingress** for backend APIs. It:

- validates JWT access tokens at the edge (signature, issuer, audience, expiry
  with configurable clock skew);
- routes `/api/v1/**` requests to the owning downstream service;
- **role-gates** privileged routes at the edge (see the role matrix above), rejecting
  unauthorized callers with a `403` before they reach any service;
- **enforces live account status** on protected routes (see below): a valid token
  proves identity, not that the account is still active, so the gateway checks the
  caller's current status from user-service and blocks suspended/banned accounts;
- **rate-limits** every route per caller (Redis token bucket; see Security below);
- **strips** any client-supplied identity headers (`X-User-Id`, `X-User-Email`,
  `X-User-Roles`) on *every* request — a client must never control identity;
- **injects** trusted identity headers after successful validation
  (`X-User-Id` = `sub`, `X-User-Email` = `email`, `X-User-Roles` = comma-separated
  `roles`), overriding anything the client sent. Downstream services trust these only
  because they are reachable solely on the internal network, behind this gateway;
- **stamps a shared internal secret** (`X-Gateway-Auth`) onto every routed request
  (`GatewayAuthHeaderGlobalFilter`), stripping any client-supplied copy first. Every
  downstream service requires this secret and returns `401` (`GATEWAY_AUTH_REQUIRED`)
  without it — so a directly-reachable service cannot be called without the gateway,
  enforcing the trust boundary in code (not deployment alone). The secret is
  externalized (`PARKIO_GATEWAY_INTERNAL_SECRET`, no production default → fail closed);
  the gateway's own user-status `WebClient` sends it too;
- manages a request correlation id (`X-Correlation-Id`): forwards a client-supplied
  one only if, once trimmed, it is 1-64 characters of `A-Z a-z 0-9 . _ : -` (anything
  else, such as CR/LF, spaces, non-ASCII or an oversized value, is replaced), otherwise
  generates a UUID; propagates it downstream, echoes it on the response (an exposed CORS
  header, so the web app can read and show the id it did not send), and includes
  it as `traceId` in error bodies.
- keeps answers to signed-in requests out of every cache (`SignedInResponseCacheWebFilter`): an answer
  to an `/api/v1` request with a bearer token gets `Cache-Control: private, no-store`, errors included, unless the
  service or the gateway has already set a `Cache-Control`;
- passes the client `Idempotency-Key` header through unchanged. Parking
  create/claim/verify and media upload validate and persist idempotency in their
  owning service databases; the gateway holds no idempotency state.

It holds **no business state**. Its only database (`postgres-gateway`) belongs to the waitlist: the routes do not
use it, and while it cannot be used the gateway starts all the same and answers 503 on `/api/v1/waitlist/**`.

> **Trust boundary — downstream services must be private.** The `X-User-*` identity
> headers are an *internal trust* contract: they are believable only because the
> gateway is the sole ingress and downstream services are **not publicly reachable**.
> In every environment, bind service ports to the internal network only (Docker
> network / Kubernetes `ClusterIP`, never a public `LoadBalancer`/host port for a
> backend service) and expose **only** the gateway. The `X-Gateway-Auth` shared secret
> is a second line of defence (a directly-exposed service still rejects un-gatewayed
> calls with `401`), **not** a substitute for network isolation — anyone who obtains the
> secret could forge requests, so keep services private regardless. See `docker/README.md`.

## Account status enforcement

A JWT proves **identity**, but it stays valid until it expires — so a user suspended
or banned *after* their token was issued would otherwise keep access until expiry. To
close that gap, after JWT validation the gateway checks the caller's **current**
account status on every protected route:

1. JWT validated → `authUserId` (`sub`) extracted and injected as `X-User-Id`.
2. `AccountStatusGlobalFilter` calls user-service
   `GET /internal/users/{authUserId}/status` (non-blocking `WebClient`,
   `UserStatusClient`). That endpoint returns only `{ userId, status }` — no profile
   data — and is **internal-only** (the gateway routes only `/api/v1/**`, so
   `/internal/**` is never publicly reachable).
3. **Only `ACTIVE` is allowed through.** Any other status (`SUSPENDED`/`BANNED`/…) is
   rejected with a `403` `ApiError` (`code: ACCOUNT_NOT_ACTIVE`). A single code is used
   so the edge does not leak the account's exact moderation state. An account that
   has no profile (user-service `404`) is refused with `503`
   (`code: ACCOUNT_SETUP_PENDING`, `Retry-After: 2`), which the apps show as "your
   account is being prepared" instead of the suspended screen. That is the state of a
   new account for a moment: the profile is created from the registration event,
   after the account can already sign in. It is also the state of an erased account,
   whose profile row is deleted: the access tokens it still holds get this answer
   until the session-epoch check below refuses them. auth-service raises the epoch
   when the erasure starts, so that takes at most the epoch cache TTL.
4. **Fail closed.** If the status cannot be determined (user-service unreachable,
   timeout, or unexpected error) the request is rejected with `503`
   (`code: USER_STATUS_UNAVAILABLE`) rather than being let through on an unknown status.
5. **Brief cache.** Resolved statuses are cached in-memory for a small TTL (default
   `30s`, `UserStatusCache`) to keep the check cheap; `404`/unavailable results are
   never cached (so a freshly-provisioned account activates immediately and outages are
   re-checked next request). Trade-off: a status change takes effect within the TTL.

**Appeal session.** A suspended account can get a restricted access token from
`POST /api/v1/auth/appeal-session` (e-mail and password). Its audience is
`parkio.security.jwt.appeal-audience` (default `parkio-appeal`, env `PARKIO_JWT_APPEAL_AUDIENCE`;
empty = off, the token is then refused `401 INVALID_TOKEN` like any wrong audience), and it must
carry `scope=appeal`. The gateway accepts it only on `GET /api/v1/moderation/cases/me` and
`POST /api/v1/moderation/appeals` (any other route: `403 FORBIDDEN`, staff routes included),
forwards the user id with no roles and no e-mail, checks the session epoch as for any token, and
inverts the status rule: only a live `SUSPENDED` status passes; any other status or no profile
answers `401 TOKEN_REVOKED` (the client signs in again). A token naming both audiences is an
appeal session.

Public auth routes (`login`/`register`/`refresh-token`/`logout` and JWKS discovery)
and actuator carry no identity and are **never** status-checked. Config lives under
`parkio.gateway.user-status.*` (`base-url`, `cache-ttl`, `request-timeout`;
env-overridable via `PARKIO_USER_SERVICE_URI`, `PARKIO_USER_STATUS_CACHE_TTL`,
`PARKIO_USER_STATUS_TIMEOUT`).

> This is deliberately a lightweight status check, **not** a heavyweight token
> introspection service — it answers one question ("is this account active right now?")
> against the service that owns account status (user-service, ai-context/03).

## Access-token revocation (session epoch)

A valid JWT also stays valid until it expires (15m) even after the **session** behind it
is invalidated — logout-all, refresh-token reuse detection, or suspension. Account-status
enforcement (above) only catches `SUSPENDED`/`BANNED`; it does not revoke a still-`ACTIVE`
user's other access tokens after a logout-all or a detected theft. The session-epoch check
closes that gap and cuts the revocation lag from the token TTL down to a short cache TTL:

1. Every access token carries a `session_epoch` claim — the user's epoch at issue time.
2. After JWT validation, `AuthenticationGlobalFilter` stashes that claim as a trusted
   exchange attribute (never read from the client).
3. `SessionEpochGlobalFilter` calls auth-service
   `GET /internal/auth/users/{userId}/session-epoch` (non-blocking `WebClient`,
   `SessionEpochClient`) for the user's **current** epoch. That endpoint returns only
   `{ userId, sessionEpoch }` and is **internal-only** (the gateway routes only
   `/api/v1/**`, so `/internal/**` is never publicly reachable) and additionally guarded
   by the `X-Gateway-Auth` shared secret.
4. **Different epoch → revoked.** If the token's epoch is **not equal** to the current
   epoch the request is rejected with `401` (`code: TOKEN_REVOKED`). auth-service bumps the
   epoch on refresh-token reuse detection, logout-all and suspension, so all of that user's
   outstanding access tokens stop working within the cache TTL. A token can also carry a
   **higher** epoch than the current one: after the auth database was restored from a backup.
   Such a token is refused as well, and the person signs in again.
5. **Missing claim → epoch 0.** A legacy token issued before epochs existed has no claim;
   it is treated as epoch 0, so it keeps working until the user's first epoch bump (no
   forced logout on deploy). The epoch is never client-controlled — it comes from the
   signed claim.
6. **Fail closed.** If the current epoch cannot be determined (auth-service unreachable,
   timeout, unknown user) the request is rejected with `503`
   (`code: SESSION_EPOCH_UNAVAILABLE`) rather than let through — consistent with the
   account-status check.
7. **Brief cache.** Resolved epochs are cached in-memory for a small TTL (default `30s`,
   `SessionEpochCache`); unavailable lookups are never cached. This TTL **is** the
   access-token revocation window for a change the gateway does not relay (refresh-token
   reuse detection, a password reset, another gateway instance).
8. **Changes the gateway relays.** When logout-all, a password change, an account deletion,
   or an admin's suspension, session revocation or role change succeeds,
   `SessionEpochChangeGlobalFilter` drops the affected user's cached epoch before the answer
   reaches the client, so that user's other sessions are refused at their next request.

Public auth routes and actuator carry no identity and are **never** epoch-checked. Config
lives under `parkio.gateway.session-epoch.*` (`base-url`, `cache-ttl`, `request-timeout`;
env-overridable via `PARKIO_AUTH_SERVICE_URI`, `PARKIO_SESSION_EPOCH_CACHE_TTL`,
`PARKIO_SESSION_EPOCH_TIMEOUT`).

## Routes

| Path prefix                 | Target                  | Access            |
|-----------------------------|-------------------------|-------------------|
| `/api/v1/auth/**`           | `auth-service`          | mixed¹            |
| `/api/v1/account/**`        | `auth-service`          | authenticated     |
| `/api/v1/admin/**`          | `auth-service`          | `ADMIN`           |
| `/api/v1/users/**`          | `user-service`          | authenticated     |
| `/api/v1/places/**`         | `user-service`          | authenticated     |
| `/api/v1/parking/**`        | `parking-service`       | authenticated; `GET /review-queue` needs `MODERATOR`/`ADMIN` |
| `/api/v1/geocoding/**`      | `parking-service`       | authenticated     |
| `GET /api/v1/public/explore/facilities`, `GET /api/v1/public/geocoding/search` | `parking-service` | public while `PARKIO_PUBLIC_EXPLORE_ENABLED` is on (default off), else authenticated |
| `/api/v1/media/**`          | `media-service`         | authenticated     |
| `/api/v1/gamification/**`   | `gamification-service`  | authenticated     |
| `/api/v1/notifications/**`  | `notification-service`  | authenticated     |
| `/api/v1/moderation/**`     | `moderation-service`    | mixed²            |
| `/api/v1/ai-validations/**` | `ai-validation-service` | `MODERATOR`/`ADMIN`³ |
| `/api/v1/analytics/**`      | `analytics-service`     | mixed⁴            |
| `/api/v1/waitlist/**`       | the gateway itself      | `POST` to sign up, `confirm`, `withdraw` and `resend` public; `export` and `admin/**` `ADMIN` |

Wherever `ADMIN` or `MODERATOR` is named here and below, `SUPER_ADMIN` passes too.

¹ Public: `POST /api/v1/auth/register`, `login`, `verify-email`, `resend-verification`,
`forgot-password`, `reset-password`, `reset-password/check`, `appeal-session`, `refresh-token`,
`logout`; `GET /api/v1/auth/registration-mode`, `csrf` and `.well-known/jwks.json`. All of them
share the auth rate-limit tier. Any other auth path is protected.
Actuator `health`/`info` are public. `/actuator/prometheus` is for the internal scrape only.
Caddy blocks the path, and the gateway answers `404` to any request that the Caddy edge relayed:
Caddy sets `X-Parkio-Edge-Relay` on everything it forwards to the gateway. In production the
gateway runs with `SERVER_FORWARD_HEADERS_STRATEGY=framework`, which removes `Forwarded` and
`X-Forwarded-*` before the gateway's filters run, so that marker is the signal there; the
standard proxy headers are still refused for setups without that strategy.
² See the role matrix below: user-facing report/appeal endpoints need only an
authenticated user; case/appeal management requires `MODERATOR`/`ADMIN`. Account-level
actions (suspend/restore/trust/score, appeal resolution) are further restricted to
`ADMIN` inside moderation-service — the edge cannot see the request body, so downstream
layers tighten the coarse `MODERATOR` edge gate (defense in depth).
³ AI validation findings are advisory/moderation data; all reads and manual
validation require `MODERATOR`/`ADMIN`.
⁴ Platform analytics is `ADMIN`-only (separation of duties); a user's own analytics
(`GET /api/v1/analytics/users/**`) is allowed for any authenticated user (ownership
enforced in analytics-service).

Downstream URIs are externalized (`PARKIO_<SERVICE>_SERVICE_URI`), defaulting to
local dev ports.

### Edge role matrix

Authentication (a valid JWT) is enforced for every non-public route. On top of that,
the gateway role-gates privileged surfaces at the edge (`RouteAuthorizationRules` +
`AuthorizationGlobalFilter`) so an ordinary `USER` can never reach them — defense in
depth, independent of each service's own per-endpoint checks. Rules are first-match-wins:

| Method + path                          | Required role            |
|----------------------------------------|--------------------------|
| `POST /api/v1/moderation/reports`      | any authenticated user   |
| `GET  /api/v1/moderation/reports/me`   | any authenticated user   |
| `GET  /api/v1/moderation/cases/me`     | any authenticated user   |
| `POST /api/v1/moderation/appeals`      | any authenticated user   |
| `*    /api/v1/moderation/**` (else)    | `MODERATOR` or `ADMIN`⁵  |
| `GET  /api/v1/parking/review-queue`    | `MODERATOR` or `ADMIN`   |
| `GET  /api/v1/analytics/users/**`      | any authenticated user (owner) |
| `GET  /api/v1/waitlist/export`, `* /api/v1/waitlist/admin/**` | `ADMIN`⁶ |
| `*    /api/v1/admin/**`                | `ADMIN`                  |
| `*    /api/v1/analytics/**` (else)     | `ADMIN`                  |
| `*    /api/v1/ai-validations/**`       | `MODERATOR` or `ADMIN`   |
| everything else                        | any authenticated user   |

⁵ The coarse edge gate admits `MODERATOR`; account-level actions within moderation
(`resolveCase` with `SUSPEND_USER`/`RESTORE_USER`/`REDUCE_TRUST`/`DEDUCT_POINTS`, and
`resolveAppeal`) are gated `ADMIN`-only in moderation-service (controller + service),
because the edge cannot authorize on the request body. This is intentional
defense-in-depth, not a gap: no account-level effect is reachable by a `MODERATOR`.
⁶ The gateway serves the waitlist itself, outside the gateway filter chain:
`WaitlistAdminSecurityWebFilter` checks token, role, session epoch and account status there.

A request lacking the required role is rejected at the edge with a consistent `403`
`ApiError` (`code: FORBIDDEN`) carrying the correlation id as `traceId`; it never
reaches the downstream service.

## Security

- **JWT (RS256)** validated with auth-service public keys from
  `PARKIO_AUTH_JWKS_URI` (defaulting to auth-service's JWKS endpoint). Keys are
  cached for `PARKIO_AUTH_JWKS_CACHE_TTL` (default `15m`); an unknown `kid`
  triggers one immediate JWKS refresh before rejection. The gateway validates
  `alg=RS256`, `kid`, signature, issuer, audience and expiry and never receives
  the private signing key. There is no HS256 fallback.
- **Issuer vs audience.** `iss` (`PARKIO_JWT_ISSUER`, default `parkio-auth`)
  states who signed the token; `aud` (`PARKIO_JWT_AUDIENCE`, default
  `parkio-api`) states who it is intended for. The gateway rejects tokens whose
  `aud` is missing or does not contain its configured value. The defaults are
  for local/dev — production must set both env vars explicitly, with the same
  audience on auth-service and gateway. Blank values fail closed at startup.
- **Clock skew.** Time-based claim checks (`exp`, `nbf`) tolerate
  `PARKIO_JWT_CLOCK_SKEW_SECONDS` (default `30`) of drift between auth-service
  and gateway clocks: a token expired for less than the skew window is still
  accepted; one expired beyond it is rejected, as is an `nbf` further in the
  future than the skew. `iat` is informational and not independently validated.
- **CORS** is configured via `parkio.gateway.cors.*` (origins empty by default →
  no cross-origin browser access until configured per environment). Lock origins
  down per environment (env var `PARKIO_CORS_ALLOWED_ORIGINS`).
- **Rate limiting** runs at the edge on every route via Spring Cloud Gateway's
  `RequestRateLimiter` (a Redis token bucket). The bucket **key** is the authenticated
  `userId` when present (so a logged-in caller is limited as an individual across
  IPs), else the client IP for anonymous endpoints (`RateLimitConfig.userOrIpKeyResolver`).
  Limits are tiered and env-overridable (conservative defaults):

  | Tier (routes)                        | replenish/s | burst | env vars |
  |--------------------------------------|------------:|------:|----------|
  | auth login/register (`/auth/**`), account deletion (`/account/**`) | 5 | 10 | `PARKIO_RL_AUTH_REPLENISH` / `_BURST` |
  | media upload (`/media/**`)           | 2           | 5     | `PARKIO_RL_MEDIA_REPLENISH` / `_BURST` |
  | parking create/verify/claim (`/parking/**`) | 10   | 20    | `PARKIO_RL_PARKING_REPLENISH` / `_BURST` |
  | geocoding (`/geocoding/**`)          | 5           | 10    | `PARKIO_RL_GEOCODING_REPLENISH` / `_BURST` |
  | administration (`/admin/**`)         | 20          | 40    | `PARKIO_RL_ADMIN_REPLENISH` / `_BURST` |
  | places (`/places/**`)                | 30          | 40    | `PARKIO_RL_DEFAULT_REPLENISH` / `_BURST` |
  | public explore (`/public/explore/facilities`) | 1  | 5     | `PARKIO_RL_PUBLIC_EXPLORE_REPLENISH` / `_BURST` |
  | public place search (`/public/geocoding/search`) | 1 | 5   | `PARKIO_RL_PUBLIC_GEOCODING_REPLENISH` / `_BURST` |
  | general authenticated APIs           | 30          | 60    | `PARKIO_RL_DEFAULT_REPLENISH` / `_BURST` |

  **Redis dependency / failure behaviour.** Rate limiting requires Redis
  (`spring.data.redis.*`; in compose it is the health-gated `redis` service). In
  production, run Redis as a hard dependency and keep limiting **on** — i.e. *fail
  closed*: do not disable the limiter to "stay up" if Redis is down. For **local dev**,
  start Redis from `docker/docker-compose.yml` (`docker compose up -d redis`, exposed
  on `localhost:6379`); the `dev`/default config points there. Note: Spring Cloud
  Gateway's `RedisRateLimiter` itself fails *open* on a Redis error (it lets the
  request through rather than 500), so Redis must be treated as part of the edge's
  availability, not an optional add-on.

## Run locally

Start auth-service first under its `dev` profile, then run the gateway under
`dev`. The gateway retrieves the current ephemeral public key from JWKS:

```bash
SPRING_PROFILES_ACTIVE=dev ./gradlew :services:gateway-service:bootRun
```

## Build & test

```bash
./gradlew :services:gateway-service:build
```

## Docker

```bash
docker build -f services/gateway-service/Dockerfile -t parkio/gateway-service .
docker run -p 8080:8080 parkio/gateway-service
```
