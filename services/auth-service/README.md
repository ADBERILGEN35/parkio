# auth-service

Authentication, authorization and token issuance

- **Package:** `com.parkio.auth`
- **Default port:** `8081` (override with `SERVER_PORT`)

## Architecture

This service follows clean architecture. Source lives under
`src/main/java/com/parkio/auth`:

| Layer            | Responsibility                                                        |
|------------------|-----------------------------------------------------------------------|
| `domain`         | Enterprise rules: entities, value objects, domain services, ports.    |
| `application`    | Use cases / orchestration of domain logic.                            |
| `infrastructure` | Adapters: persistence, messaging, external clients, configuration.    |
| `presentation`   | Inbound adapters: REST controllers, request/response models.          |
| `shared`         | Cross-cutting helpers scoped to this service only.                    |

> This service owns its own models. Domain models are **not** shared across services.

## Run locally

From the repository root:

```bash
./gradlew :services:auth-service:bootRun
```

## Build & test

```bash
./gradlew :services:auth-service:build
```

## Docker

```bash
docker build -f services/auth-service/Dockerfile -t parkio/auth-service .
docker run -p 8081:8081 parkio/auth-service
```

## Roles

Roles are stored and carried in the JWT `roles` claim by their **unprefixed**
names — `USER`, `MODERATOR`, `ADMIN`, `SUPER_ADMIN` (the `RoleName` domain enum). The Spring
Security `ROLE_` prefix is applied only when building authorities in
`JwtAuthenticationFilter`, so `hasRole("USER")` works downstream while tokens
stay clean.

## Registration fields

`email` is the **sole login identifier** — required, validated and unique.
auth-service stores no profile data; a phone number is **not** collected or
stored here (it belongs to user-service, per ai-context/03).

Registration passwords must be 12-100 characters, include at least one lowercase
letter, one uppercase letter and one digit, and must not match the service-local
common-password deny-list. Symbols are allowed but not required. The policy is
implemented in `PasswordPolicy` so future password-reset hooks can reuse the
same server-side validation.

## Login brute-force protection

auth-service slows down repeated password checks of an account, per client and, for
clients it does not know, per account. This complements the gateway's Redis token-bucket
rate limits, which remain per authenticated user or anonymous client IP. The policy, its
waits, the Redis keys and the answers are described in one place:
`docs/architecture/login-throttling.md`.

The counters live in Redis, so the policy works across multiple auth-service
instances. Their keys hold keyed digests, not e-mail addresses, so nobody's entries can
be found by name. Configure Redis with `SPRING_DATA_REDIS_HOST` and
`SPRING_DATA_REDIS_PORT`; production Redis should use network isolation plus
AUTH/TLS where the provider supports it.

A wrong password and an unknown email return the same generic `401 INVALID_CREDENTIALS`,
and a throttled attempt returns `429 RATE_LIMITED` with `Retry-After`, whether the
address has an account or not. Internally, logs record throttled attempts without raw
email addresses, and Micrometer exposes:

- `login_failures_total`
- `login_lockouts_total`
- `login_success_total`

## Local development

Access tokens are signed with RS256. The private key has **no production
default**, and auth-service fails to start without it. Supply a PKCS#8 PEM through
`PARKIO_JWT_PRIVATE_KEY_PEM`; optionally set `PARKIO_JWT_KEY_ID` (default
`parkio-auth-rs256-1`). The private key is never returned by an API.

The login throttle keys its Redis entries with HMAC-SHA256 digests under
`PARKIO_LOGIN_THROTTLE_HMAC_KEY` (32+ characters, `openssl rand -base64 48`, managed
separately from every other secret; no default, no fallback: auth-service fails to
start without it outside the `dev` profile). During a rotation the old secret goes to
`PARKIO_LOGIN_THROTTLE_HMAC_KEY_PREVIOUS` for 14 days; see
`docs/architecture/login-throttling.md`.

For local development, run
`SPRING_PROFILES_ACTIVE=dev ./gradlew :services:auth-service:bootRun`. The dev
profile explicitly generates an ephemeral 2048-bit RSA key on startup, so tokens
become invalid after a restart. Tests use the same ephemeral-only mechanism and
do not commit a static private key.

The public key is exposed at
`GET /api/v1/auth/.well-known/jwks.json` with `kty=RSA`, `alg=RS256`,
`use=sig`, `kid`, modulus (`n`) and exponent (`e`) only.

## Token claims: issuer and audience

Issued access tokens carry `iss`, `aud`, `sub` (user id), `email`, `roles`,
`status`, `session_epoch`, `sid` (the session, see below), `iat` and `exp`.

- **Issuer (`iss`)** identifies *who signed* the token: `PARKIO_JWT_ISSUER`
  (default `parkio-auth`).
- **Audience (`aud`)** identifies *who the token is for*: `PARKIO_JWT_AUDIENCE`
  (default `parkio-api`, intended for local/dev only). The gateway validates the
  audience and rejects tokens whose `aud` is missing or different, so both
  services must be configured with the **same** value — set it explicitly per
  environment in production. A blank audience fails closed at startup.

Clock-skew tolerance for `exp` validation is applied by the *consumer* of the
token (the gateway, `PARKIO_JWT_CLOCK_SKEW_SECONDS`, default 30s) — auth-service
issues exact `iat`/`exp` timestamps from its own clock. Refresh tokens are
unaffected (opaque, validated against the database, not JWTs).

## Refresh tokens

Refresh tokens are opaque 256-bit random values. Only their SHA-256 hash is
persisted (`refresh_tokens.token_hash`). Web clients receive the raw value only
as an HttpOnly cookie and never in JSON. Native mobile clients opt in with
`X-Parkio-Client: mobile` on requests that do not carry browser `Origin` or
`Referer` headers; for those requests only, login/refresh responses carry the raw
refresh token in the JSON body so the app can store it in SecureStore and send it
back in refresh/logout bodies. On `POST /api/v1/auth/refresh-token` the
presented token is **rotated**: the old row is revoked and a brand-new token is
issued, atomically in one transaction. The replacement keeps the same
`token_family_id` and points to its predecessor through `parent_token_id`.

**Two expiry limits bound a session.** Each token carries a *sliding* per-token TTL
(`parkio.security.jwt.refresh-token-ttl`, default **30 days**) — every rotation issues
a fresh token valid that long from issue. On top of that, each family records when it
started (`refresh_tokens.family_started_at`, preserved unchanged across rotations) and
is subject to an *absolute* session lifetime cap
(`parkio.security.jwt.refresh-absolute-ttl`, default **90 days**). Refresh is allowed
only while `now <= family_started_at + refresh-absolute-ttl`. Past the cap, even a
still-valid current token is rejected: the family's active tokens are revoked with
reason `EXPIRED_CLEANUP` and the client receives the **same generic
`401 INVALID_REFRESH_TOKEN`** as a sliding-expired token — a client cannot tell which
limit it hit. This stops a single login from being silently rotated forever and forces
a fresh authentication after the maximum session age. Absolute expiry is a *natural*
expiry and never triggers reuse detection.

Presenting an unexpired token that was already rotated away is treated as refresh-token
reuse. auth-service marks the replayed token, revokes every active token in that
family with reason `REUSE_DETECTED`, and writes a security warning containing only
the user ID and family ID. The client still receives the generic
`401 INVALID_REFRESH_TOKEN` response; token theft or family state is not disclosed.
Expired or unknown tokens, and tokens ended by sign-out, a password change, an
operator or an earlier reuse detection, receive the same generic response without
triggering family revocation or a new session epoch. A refused cookie refresh also
expires the refresh cookies, so the browser does not present the token again; only a
refresh that lost the race for its token to another one leaves them (see the grace replay).

**Grace replay.** A rotated token presented again within
`parkio.security.jwt.refresh-reuse-grace` (default `PT10S`, `PT0S` turns it off, more than `PT60S`
stops the start) while its successor is unused is answered once with that same successor and a new
access token: a lost answer, an immediate retry or a second tab does not end the session. A second
replay, a replay after the window, after the successor was used or ended, or of a token whose account can
no longer sign in is reuse as above. Two rotations of one token at the same moment end the same way: the
second gets the first one's successor through this replay. With the window off, or as a third one at the
same moment, it gets the plain `401 INVALID_REFRESH_TOKEN` and the cookie stays, because the browser may
already hold the first one's. The successor is derived from the presented token with
HMAC-SHA256 under a key derived from the JWT signing key (HKDF-SHA256), so every instance finds the same
one. During a signing-key rollout an honest replay that reaches an instance holding the other key derives
another successor and ends the family as reuse: it fails closed. The grace is one replay per token: if a
client that already got it presents the same old token again, or the winner of a race loses its own answer
and retries with the old token, the grace is spent, so that is reuse and the family ends. This is the
intended limit of the one-replay rule. Each granted replay counts in
`auth_refresh_grace_replay_total` at `/actuator/prometheus`; the log line names only the user and family ID.

A rotated token of a family that has no active token any more (its owner signed out, it already ended as
reuse, it expired) is refused like an ended token, with nothing written: replaying an old token cannot end
the account's other sessions again and again.

Optimistic locking prevents two concurrent refreshes of the same token from
creating two valid children. `logout` is idempotent and ends one session (per-device):
the family of the presented token, with reason `LOGOUT`. It does so with a token that a
refresh has already replaced as well, because the client may never have received the
refresh's answer, or somebody else may have refreshed first; it is no reuse, so no other
session ends. Only a replaced token past its own expiry ends nothing. `logout-all` (below)
revokes every family and immediately invalidates outstanding access tokens.

## Session epoch (access-token revocation)

Access tokens are stateless RS256 JWTs valid until they expire (15 min by default), so
without help a logout, logout-all, reuse detection or suspension would leave an
already-issued access token usable for up to that window. Each `auth_users` row carries a
`session_epoch` (a token version, default `0`), and every issued access token includes it
as a `session_epoch` claim. The gateway compares the token's epoch against the user's
current epoch and rejects a token whose epoch is stale, cutting the revocation lag from
the 15-minute token TTL down to the gateway's short cache TTL (default 30 s).

The epoch is **bumped** (incremented, same write/transaction as the related state change)
on security-sensitive session invalidation:

- **refresh-token reuse detection** — a compromised family also invalidates its
  outstanding access tokens (in addition to revoking the refresh family);
- **`logout-all`** — see below;
- **suspension** (`UserSuspended`) — alongside revoking every refresh family;
- **password reset/change** — every credential rotation revokes all refresh
  families and invalidates outstanding access tokens;
- **account deletion** — when it is requested, alongside revoking every refresh family.

Single-device `logout` deliberately does **not** bump the epoch: revoking one device must
not log the user out of their other devices. The bump is monotonic and never reset, so a
restore after suspension does not resurrect old access tokens.

`POST /api/v1/auth/logout-all` (authenticated; identified by the access token, not the
refresh cookie/body token) revokes every active refresh-token family for the caller with reason
`LOGOUT` and bumps the session epoch. It is idempotent.

`logout-all`, `change-password`, `reset-password` and the account deletion (`DELETE /api/v1/account`) leave
the browser's refresh cookie in place. A browser never sends them the cookie (its paths are `refresh-token`
and `logout`), and their answer can arrive after another account has signed in there, whose cookie it would
expire. The cookie left behind holds a revoked token: the next `refresh-token` answers
`401 INVALID_REFRESH_TOKEN` and the next `logout` `204`, both clear it, and neither ends another session.
After a `logout-all` or a `change-password` the web app sends that `logout` at once.

`POST /api/v1/auth/logout` takes an optional `expectedUserId` in its body: when the presented
refresh token belongs to a live session of another account, it ends nothing, keeps the cookie and
answers `200 {"revoked": false}`; otherwise it works as before (`204`). Every access token of a
session carries `sid`, the session's refresh-token family id; sign-out everywhere, password
change and reset, operator session ends and refresh-token reuse publish `UserSessionsRevoked`
(see `docs/architecture/event-contracts.md`).

The gateway reads the current epoch from an **internal** endpoint,
`GET /internal/auth/users/{userId}/session-epoch`, which returns only
`{ userId, sessionEpoch }`. Like other `/internal/**` routes it is never routed publicly
and is guarded by the `X-Gateway-Auth` shared secret (Spring Security permits
`/internal/**` precisely because that filter already authenticates it). See the
gateway-service README for the edge enforcement and fail-closed behavior.

## Account recovery and credential rotation

`POST /api/v1/auth/forgot-password` accepts an email address and returns `200 OK`
whatever the account. Unknown users, accounts that may not reset and cooldown-limited
requests are indistinguishable to the caller. These accounts may reset: verified active ones;
those still pending verification (see below); and verified suspended ones, because an
appeal needs the password. A suspended account stays suspended: sign-in is refused as
before, and only the appeal session opens with the new password. Banned accounts and
those deleted or being deleted get no mail. Outside the cooldown window auth-service
generates a new secure random token, sends it through the password reset email sender,
and once the provider has taken the mail consumes the user's previous active reset
tokens and stores the new one's one-way hash in `password_reset_tokens`. Reset tokens expire after
`parkio.security.password-reset.token-ttl` (1 hour by default); the last one that an address gets
for now lives longer (see [the limits](#limits-of-mails-and-registrations)). Request
cooldown is Redis-backed through `parkio.security.password-reset.request-cooldown`
(5 minutes by default), keyed by normalized email. It is taken before the answer and
before the account is looked up: while Redis is away or refuses writes, every address
gets the same `503 EMAIL_DELIVERY_UNAVAILABLE` and no mail goes out. A new verification
link (below) follows the same rule.

### Limits of mails and registrations

| Setting | Default | Above it |
|---|---|---|
| `parkio.auth.mail.daily-limit-per-address` | 5 mails to one address in any 24 hours, all kinds together | nothing is sent and the answer stays the same; the mailbox has a link that works, see below |
| `parkio.auth.mail.hourly-limit` | 60 mails to all addresses in any hour, of which registrations may use 40, see below | nothing is sent and the answer stays the same |
| `parkio.auth.registration.client-hourly-limit` | 20 registrations of one client address (an IPv6 /64) in any hour | `429 RATE_LIMITED` with `Retry-After`, before the address is looked up |

`0` is no limit. The counts are rolling windows in Redis, shared by all instances and kept under keyed
digests, so no count starts afresh at midnight. A mail counts from the moment it is handed to the provider;
it is taken back when the provider refuses it or cannot be reached, not when its answer is missing, because
the mail may have gone out then. A request whose mail was withheld starts no cooldown, and an
account registered meanwhile gets its link by registering or asking again. An administrator who resends a
verification mail does see the limit: `429 RATE_LIMITED` with `Retry-After`. Each withheld mail is one log line
with a pseudonym of the address and one count in `email_withheld_total` (`limit="address"`, or for the hour
`"registrations"`, `"unverified"` or `"all"`); refused registrations count in `registration_client_limited_total`.

Whoever makes up addresses can register them and then ask for more mails to each. That does not use up the hour
for the others. How many mails may have gone out in the last hour, of all kinds together, for one more to go:

| Asked for by | Fewer than | With the default |
|---|---|---|
| a registration, whatever it mails | two thirds of the limit | 40 |
| an account whose address nobody has verified (a new verification link, a reset) | five sixths | 50 |
| an account with a verified address (a reset), or an administrator who resends a verification mail | the limit | 60 |

Whoever knows an address can use up its mails. That does not keep its owner out:

- The last mail an address gets for now has a link that works until the next mail can go out, at most 24 hours,
  and the mail names that time.
- A notice without a link ("you already have an account") goes out at most twice in 24 hours and never as the
  last mail.
- An address without a reset link that works gets one above its five, at most two more in 24 hours: when another
  password has just ended the links of an unverified account, and when somebody asks for a reset. The hourly
  limit holds for these too. A link whose mail failed is ended, so it does not count as one that works.

While Redis is away, nothing is limited: a registration goes on and mails its link (as without its cooldown),
the other two mails are refused already by their cooldown (`503`).

`POST /api/v1/auth/reset-password` accepts the raw reset token and a new password.
The token is hashed before lookup, must be unexpired and unused, and is marked
consumed in the same credential-rotation flow. The existing `PasswordPolicy` is
enforced, so reset cannot weaken registration rules. On success, auth-service
updates the password hash, revokes every active refresh-token family with reason
`PASSWORD_CHANGED` and bumps `session_epoch`. Old
access tokens are rejected by the gateway once its epoch cache refreshes. Reusing
or presenting an expired reset token returns the generic `INVALID_RESET_TOKEN`;
the raw token and hash are not included in responses or production logs.

`POST /api/v1/auth/change-password` is authenticated. It verifies the current
password through the login throttle (the same per-client and per-account budget as
login; a wrong current password is answered `400 CURRENT_PASSWORD_INCORRECT`, not
the login's 401 that clients read as an ended session, and a throttled attempt
`429 RATE_LIMITED` with `Retry-After`, see
`docs/architecture/login-throttling.md`), applies the same password policy to the
new password, refuses one equal to the current password (`400 PASSWORD_UNCHANGED`,
nothing is revoked), then performs the
same session invalidation as reset-password: all refresh families are revoked and
`session_epoch` is bumped. The current browser
must sign in again after a successful change; this intentionally avoids leaving a
possibly compromised current session alive.

Pending-verification accounts receive a reset email as well: the link went to the
address, so completing the reset also verifies the account. One that registered with an
invite can do so only while the invite is still reserved for it.

Transactional email is provider-backed in hosted beta/production. Local/dev uses
the logging fallback by default and logs only an email hash unless
`parkio.security.password-reset.log-token=true` is explicitly enabled for local
testing. Hosted beta and production must use `PARKIO_EMAIL_PROVIDER=resend`,
`PARKIO_RESEND_API_KEY`, `PARKIO_EMAIL_FROM`, and keep raw-token logging disabled.

## Email verification lifecycle

Public registration creates an auth user in `PENDING_VERIFICATION` with
`email_verified=false`. The raw verification token is generated once, hashed with
the same one-way token hasher used for refresh tokens, and only the hash plus
expiry metadata are stored. Tokens expire after
`parkio.security.email-verification.token-ttl` (24 hours by default).

`POST /api/v1/auth/register` returns the existing auth response envelope, but for
pending accounts the token fields are `null` and no refresh cookie is set. The
user cannot log in until email verification succeeds; attempted login returns
`403 ACCOUNT_NOT_VERIFIED` without issuing access or refresh tokens.

`POST /api/v1/auth/verify-email` accepts the raw token, hashes it, checks the
stored hash and expiry, then marks the account verified and, when it was pending,
`ACTIVE`. A link works once: a used, invalid or expired one returns the safe
`400 INVALID_VERIFICATION_TOKEN` error.

`POST /api/v1/auth/resend-verification` accepts an email address and returns
`202 Accepted` whatever the account. It is enumeration-safe: unknown, already verified and
cooldown-limited requests are not distinguishable to the caller. For pending
accounts outside the cooldown window, the old verification hash is replaced with
a newly generated token hash.

The sender is selected by `parkio.email.provider`:

- `logging` (default/local dev): logs only an email hash unless raw-token logging
  is explicitly enabled for local testing.
- `resend`: sends verification and reset emails through Resend via the existing
  sender ports. Auth logic does not depend on a Resend SDK.

Required hosted-beta/production variables:

```dotenv
PARKIO_EMAIL_PROVIDER=resend
PARKIO_RESEND_API_KEY=...
PARKIO_EMAIL_FROM="Parkio <verify@example.com>"
PARKIO_EMAIL_REPLY_TO=support@example.com
PARKIO_EMAIL_VERIFICATION_URL=https://app.example.com/verify-email
PARKIO_PASSWORD_RESET_URL=https://app.example.com/reset-password
PARKIO_EMAIL_VERIFICATION_LOG_TOKEN=false
PARKIO_PASSWORD_RESET_LOG_TOKEN=false
```

With `PARKIO_EMAIL_PROVIDER=resend`, missing API key or from address fails
startup. With the `prod` or `hosted-beta` profile active, auth-service also fails startup if the
logging provider is selected or raw-token logging is enabled. Delivery counters
are exported at `/actuator/prometheus` as `email_sent_total`,
`email_failed_total`, and `email_verification_sent_total`; `email_withheld_total` counts
the mails that a limit kept back.

**Send failure / ambiguous acceptance semantics:** Auth sends transactional email
synchronously, outside any database transaction, so no pooled connection is held during
the provider call. There is **no** application
retry loop (avoids duplicate sends). `ResendEmailSender` sets Resend's
`Idempotency-Key` header (`auth/<template>/<tokenFingerprint>`, ≤256 chars,
24h retention per Resend docs). That key only deduplicates **retries of the same**
template + raw token. A new registration or resend that mints a **new**
token intentionally uses a new key and is a distinct send. Provider HTTP acceptance
(`email_sent`) is **not** inbox delivery proof.

Finite Resend HTTP timeouts default to connect **2s** and read **5s**
(`parkio.email.resend.connect-timeout` / `read-timeout`).

Public `POST /resend-verification` and `POST /forgot-password` look the account up and
send **after** the answer (`202` / `200`), so a failed delivery is only logged and
eligible, unknown and ineligible accounts stay indistinguishable. Only the request
cooldown is asked before the answer; without its store both return `503` for every
address. Both send first and store the new token only once the provider has
taken the message. The request cooldown is given back only when it is certain that nothing
went out: the provider answered with an error status, which says it did not take the
message, or there was no connection to it (refused, unknown host). After a time-out, a
broken connection or a `502`, `504` or `524` (sent by a proxy in front of the provider)
the message may still have gone out, so the cooldown stays and a repeated request
cannot send a second one.
Admin resend still maps delivery failure to `503 EMAIL_DELIVERY_UNAVAILABLE`.
Register commits the account first and sends afterwards: a failed delivery is logged,
the answer stays `201`, and the link can be requested again. The registration cooldown
(one mail per address and hour) is given back under the same rule, so registering again
after a refusal mails a new link.

| Outcome | Account / token state |
|---|---|
| Provider 4xx/5xx or transport error | Resend keeps the previous verification hash; forgot-password keeps the prior active reset token; register keeps the committed account and outbox row, whose first link was not delivered; the reset link of a "choose a password" mail is ended |
| Provider HTTP 2xx | Token hash is stored (on register it was committed with the new pending account before the send); inbox delivery is separate |
| Ambiguous timeout after provider may have accepted | Resend / forgot-password store no new token: a delivered message, if any, carries a token that was never stored and cannot verify; treat as a failed send and use a fresh resend. Register: the committed verification link works if the message arrived; the reset link of a "choose a password" mail is ended, and the owner asks for another one |

**Retry / outbox plan (R5.4):** If delivery volume or reliability requirements grow,
introduce an `email_outbox` table (same pattern as notification-service push attempts):
persist the template + recipient hash + idempotency key, drain with a scheduled worker,
bounded backoff, and DLQ after `max-attempts`. Do not add unbounded retries or signed
delivery webhooks without a separate decision. Until then `email_failed_total` is the only
sign; the alert `EmailDeliveryFailing` reads it.

## Refresh-token transport and CSRF boundary

The raw refresh token is generated and rotated by the application service. For
web requests, the controller sets it as an HttpOnly `Secure` `SameSite=Strict`
cookie named `parkio_refresh`, scoped to `/api/v1/auth/refresh-token` and
`/api/v1/auth/logout`; web JSON responses return only the access token, expiry
metadata and user/session shape. Registration for pending accounts returns no
session tokens and does not set the refresh cookie.

For native mobile requests (`X-Parkio-Client: mobile` with no browser
`Origin`/`Referer`), the controller does not set refresh cookies. Login and
refresh include the raw refresh token in the JSON body, and refresh/logout read
the presented token from the JSON body. Refresh rotation keeps the same
reuse-detection semantics: the presented token is revoked and the child token is
issued. Logout ends the session that the body token belongs to.

Because web refresh/logout use an ambient cookie, the presentation layer
validates `Origin` or `Referer` against
`parkio.security.refresh-cookie.allowed-origins` (wired from
`PARKIO_CORS_ALLOWED_ORIGINS` in compose). Cross-site refresh/logout requests are
rejected before the cookie token is used. SameSite=Strict and the narrow cookie
paths are defense-in-depth, not the only CSRF control. Native mobile does not use
ambient cookies; it must explicitly opt in with `X-Parkio-Client: mobile`, send
no browser `Origin`/`Referer`, and present the refresh token in the request body.

Local development can set `PARKIO_REFRESH_COOKIE_SECURE=false` via the `dev`
profile so browsers send the cookie over local HTTP. Hosted beta and production
must keep `PARKIO_REFRESH_COOKIE_SECURE=true`.

## Moderation status sync (suspend / restore)

auth-service consumes `UserSuspended` / `UserRestored` from
`parkio.moderation.action` (group `parkio.auth`, local payload DTOs — no shared
domain/event-payload models, inbox idempotency by `eventId`, manual ack after
the transaction commits, poison records → `parkio.dlt.auth`):

- **`UserSuspended`** sets `auth_users.status = SUSPENDED` and revokes **every
  active refresh token across all of the user's families** with reason
  `ADMIN_REVOKED`, in the same transaction. Login and refresh both call
  `ensureCanAuthenticate()`, so a suspended user can neither log in nor mint new
  access tokens by refreshing.
- **`UserRestored`** lifts the suspension: the status is `ACTIVE` again, or
  `PENDING_VERIFICATION` when the address was never verified.
  Tokens revoked during the suspension stay revoked — restoration never
  resurrects old sessions.
- **Ordering:** `auth_users.status_changed_at` records the `occurredAt` of the
  last applied status event; an event is applied only when
  `occurredAt >= status_changed_at`, so a stale out-of-order restore cannot lift
  a newer suspension. Other moderation action types (e.g.
  `ParkingSpotRejectedByModerator`) are ignored and acked.

This complements (does not replace) the gateway's per-request status check
against user-service: the gateway blocks tokens already issued, while auth-service
prevents suspended users from obtaining new tokens at all.

## Security hardening backlog

Known, intentionally-deferred gaps — documented so they are not mistaken for
finished work. None is implemented yet.

- ~~**Global "log out everywhere".**~~ **Done.** `POST /api/v1/auth/logout-all` revokes
  every active refresh-token family for the caller and bumps the session epoch, so
  outstanding access tokens are also invalidated at the gateway (see _Session epoch_
  above). Single-device `logout` remains per-device by design.
