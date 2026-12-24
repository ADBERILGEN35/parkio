# 07 — Security Guidelines

## Authentication & authorization

- `auth-service` signs access tokens with RS256 and exposes public keys through
  JWKS. `gateway-service` authenticates requests at the edge using JWKS and
  forwards verified identity downstream. The RSA private key remains only in
  auth-service.
- Downstream services **authorize** per endpoint using roles/claims; never trust
  unauthenticated input. Validate tokens (signature, expiry, audience).
- Service-to-service calls carry a service identity/token; do not expose internal
  endpoints publicly (only `gateway` is public).
- Object-level reads must enforce visibility/ownership server-side. Parking spot
  details are visible to the owner, `MODERATOR`/`ADMIN`, or unrelated users only
  while the spot is publicly visible; hidden resources must use not-found semantics
  instead of `403` so IDs cannot be probed.
- AI validation findings are advisory/moderation data. Expose validation reads only
  to `MODERATOR`/`ADMIN`; do not use them as owner-facing media/spot status APIs.
- Principle of least privilege for roles, DB users, and cloud credentials.

### Role model & RBAC matrix (separation of duties)

Four roles, enforced fail-closed at multiple layers (edge gateway → controller →
application service). `MODERATOR` and `ADMIN` are **not** equivalent: moderators handle
content; only admins touch user accounts.

- **USER** — own resources only (own profile, spots, reports, appeals, analytics).
- **MODERATOR** — review content: view non-public spots/media, read AI findings and
  create manual AI validations, work the moderation queue (list/assign cases), and
  resolve cases with **content** outcomes (`APPROVE`, `REJECT`; the retired `MARK_RISKY` is
  refused for new decisions). May read the appeal queue. **Cannot** suspend/restore
  accounts, adjust trust/points, resolve appeals, manage roles, or view platform analytics.
- **ADMIN** — everything a moderator can do, plus account-level / destructive actions:
  resolve cases with sanctions/overrides (`SUSPEND_USER`, `RESTORE_USER`,
  `REDUCE_TRUST`, `DEDUCT_POINTS`), resolve appeals (accepting one gives back what the
  decision cost, once, and restores an account whose current suspension it was), view platform analytics,
  act on accounts in the admin panel (suspend, reactivate, end sessions), and grant or revoke `MODERATOR`.
- **SUPER_ADMIN** — satisfies every check that asks for `ADMIN`. Only a SUPER_ADMIN grants or revokes `ADMIN`
  and `SUPER_ADMIN` and acts on the account of a SUPER_ADMIN; the last one is protected.

| Capability | USER | MODERATOR | ADMIN |
|---|---|---|---|
| Own profile / spots / reports / appeals / own analytics | ✅ | ✅ | ✅ |
| View non-public spot / others' media | ❌ | ✅ | ✅ |
| Read AI findings / create manual validation | ❌ | ✅ | ✅ |
| Moderation queue: list / assign cases | ❌ | ✅ | ✅ |
| Resolve case — content (`APPROVE`/`REJECT`; retired `MARK_RISKY` refused) | ❌ | ✅ | ✅ |
| Resolve case — account sanction/override (`SUSPEND`/`RESTORE`/`REDUCE_TRUST`/`DEDUCT_POINTS`) | ❌ | ❌ | ✅ |
| Open a case about the account that shared a spot | ❌ | ❌ | ✅ |
| Resolve appeals (reverse sanctions) | ❌ | ❌ | ✅ |
| Suspend / restore accounts | ❌ | ❌ | ✅ |
| Trust / point overrides | ❌ | ❌ | ✅ |
| Platform analytics (overview/daily/parking/metrics) | ❌ | ❌ | ✅ |
| Grant / revoke `MODERATOR` | ❌ | ❌ | ✅ |
| Grant / revoke `ADMIN` and `SUPER_ADMIN`; act on a SUPER_ADMIN's account | ❌ | ❌ | SUPER_ADMIN only |

Privilege boundaries / enforcement notes:

- **Defense in depth, fail closed.** The edge gateway role rules
  (`RouteAuthorizationRules`) are necessary but **not sufficient**: every privileged
  controller re-checks the gateway-injected `X-User-Roles`, and account-level rules are
  re-checked again in the application service. A missing/blank roles header denies.
  auth-service admin endpoints go further: they take the actor and roles only from the
  access token they verify themselves and ignore `X-User-Id`/`X-User-Roles`, because every
  internal service holds the shared gateway secret (CL-F16).
- Shared constants in `platform/parkio-platform` are transport names only. They
  do not make authorization decisions. Gateway and service filters must continue
  to strip, inject, verify, and authorize according to their own security rules.
- **Account measures have two ways in.** The admin panel's endpoints in auth-service
  (`POST /api/v1/admin/users/{id}/suspend`, `/reactivate`, `/revoke-sessions`; each needs a reason
  and leaves an audit row), and moderation `resolveCase` actions, which propagate via Kafka to
  auth/user/gamification. Trust and point changes have only the second. So there are two gates to
  keep: `AdminAuthority` in auth-service, and the action-level ADMIN gate in moderation-service
  (`ModerationAction.requiresAdmin()`), enforced in both controller and service.
- **Platform analytics is ADMIN-only** at the gateway (`/api/v1/analytics/**`) and in
  `AnalyticsController`; a user's own analytics (`/api/v1/analytics/users/{id}`) is
  carved out for the owner only.
- **Appeals**: moderators may read the queue, but *resolving* an appeal is ADMIN-only
  because acceptance reverses a sanction: moderation-service emits
  `ModerationDecisionReversed` once (gamification gives back the points and trust taken)
  and, for the suspension in force on moderation's record, `UserRestored` with the case id
  (auth-service lifts only the suspension that case caused); an older suspension's appeal
  lifts nothing. A moderator's `RESTORE_USER` sends the all-zero case id and lifts the
  suspension in force (D-A5).
- **`MARK_FILLED` is refused for every role** (`409 INVALID_CASE_STATE`): a filled spot
  is reported through community verification and claims. The clients offer each role
  only the actions it may apply (`moderationActionsFor` in `@parkio/types`).
- **A moderator never decides on a spot they submitted** (`403 OWN_SPOT_DECISION`, #808):
  moderation-service refuses a queue decision or a resolution of a case about the spot before
  it records anything. It checks a case that carries the spot owner's id locally; for every
  queue decision and any other spot case, it asks parking-service's internal submitter check and
  fails closed (`503 PARKING_UNAVAILABLE`) when parking-service cannot answer. parking-service
  also ignores such a decision, so approving one's own spot never publishes it or earns the
  upload reward. The disabled buttons in the web page are a courtesy, not the control.
- **Role management** is `POST /api/v1/admin/users/{id}/roles` in auth-service (new accounts get
  `USER`; the first SUPER_ADMIN comes from the bootstrap script). Who may grant what, and what is
  refused, is in [ADMIN-PANEL.md](../operations/ADMIN-PANEL.md#roles). For a new capability, prefer
  ADMIN whenever its tier is uncertain.
- Refresh tokens are opaque, stored only as hashes, rotated on use, and linked
  into token families. Reuse of an unexpired revoked token revokes the active
  family while returning only generic `401 INVALID_REFRESH_TOKEN` to the client.
  Families are also bounded by an absolute session lifetime cap
  (`refresh-absolute-ttl`, default 90 days, anchored at `family_started_at` and
  preserved across rotations) on top of the sliding per-token TTL. Past the cap,
  refresh is rejected with the same generic error and the family is revoked
  (`EXPIRED_CLEANUP`), forcing re-authentication; the client cannot tell which
  limit it hit, and natural absolute expiry never triggers reuse detection.
- Access tokens carry a per-user `session_epoch` claim. After JWT validation the
  gateway checks the user's current epoch (internal auth-service endpoint, briefly
  cached) and rejects any token whose epoch is stale with `401 TOKEN_REVOKED`,
  failing **closed** (`503`) if the epoch cannot be confirmed. auth-service bumps the
  epoch on refresh-token reuse detection, `logout-all`, suspension, password reset
  and change-password, so those events invalidate already-issued access tokens within the
  cache TTL instead of leaving them valid until expiry. The epoch comes only from the
  signed claim — never client input; a missing claim (legacy token) is treated as
  epoch 0. Single-device logout is intentionally per-device and does not bump the epoch.
- Public registration must not create a fully active session until email is
  verified. Store only hashed verification tokens, expire them, keep resend
  responses enumeration-safe, and never log raw verification links outside
  explicitly guarded dev/test configuration.
- Registration is enumeration-safe (D-D1): a registered address gets the answer of a
  new one (`201`, same shape, a random user id), and every path does one password
  hash, one password comparison (the account's hash or a fixed dummy) and sends one
  mail or none. The mail depends on the account: a verification link for a new
  account; for an unverified account registered again with its own password, a fresh
  link (live link) or a takeover with a new link (expired link, D-D3, same id); for an
  unverified account registered again with another password, no password is kept: the
  account is left without a usable password and the address gets a "choose a
  password" reset link (D-D3 amendment), so neither registrant's password ever lands
  on the mailbox owner's account. That first clear cancels the account's open links;
  "another password" again, for an account already without one, cancels nothing (the
  links already mailed stay valid until they expire, so repeating it locks nobody
  out) and only adds a fresh choose-a-password link when the cooldown allows; a
  completed reset spends every open link. Concurrent registrations of one address
  lock its row and both answer 201; an "you already have an account" notice (no link)
  for any other account; nothing for an account being erased. A verification resend
  for an account without a password sends the choose-a-password link instead, and
  sign-in refuses it like a wrong password, at the same pace. One registration mail
  per address per `parkio.auth.registration.notice-cooldown` (default `PT1H`), keyed
  by a keyed digest and given back when the mail provider refuses the mail. `parkio.auth.registration.enumeration-safe=false` restores
  `409 EMAIL_ALREADY_EXISTS`. One client address may send `parkio.auth.registration.client-hourly-limit`
  (20) registrations an hour; the next one is `429` before the e-mail address is looked up, so the refusal
  says nothing about it.
- Mails of auth-service are limited: `parkio.auth.mail.daily-limit-per-address` (5) in 24 hours to one
  address, all kinds together, and `parkio.auth.mail.hourly-limit` (60) an hour to all. Above either the
  answer stays the same and nothing is sent. Who knows an address must not be able to keep its owner out,
  so its last mail has a link that works until the next mail can go out. Every new kind of mail to an
  address that anybody can type in goes through `MailBudget`, and a reset link whose mail failed does not
  stay valid: it would count as the one that works and hold the next one back.
- Invites (D-D4): an invite is checked before anything about the address, reserved
  at registration for the account created or taken over, and spent when that account
  verifies its address; one invite admits at most one verified account. Registering
  an existing address leaves the invite unspent and not reserved for that account,
  and every registration with an invite takes it from the unverified account that
  held it, so the caller cannot tell which path ran. Accounts registered before
  reservations (no invite recorded) verify freely. An unverified account that another
  password registers again (D-D3 (b)) keeps its own live reservation; only an account
  whose invite was moved away takes the caller's invite, and one that never had an
  invite takes none, so an invite holder cannot take away the owner's way to finish.
  Residual: when the invite holder registered the address first, their invite is the
  account's own. Spending it elsewhere stops every way to finish: the mailed links are
  refused, and neither "forgot password" nor a resend sends a link that works. One
  registration with the owner's own invite restores them for good; if that invite has
  expired meanwhile the registration is refused, and only a new invite from an operator
  helps. An invite already reserved for the account keeps working past its expiry.
- Password reset must be enumeration-safe: `forgot-password` returns the same
  success response for known, unknown, unverified, inactive and cooldown-limited
  accounts. It and `resend-verification` take their cooldown before the answer and
  before the account is looked up; while the cooldown's store (Redis) is away, every
  address gets the same `503 EMAIL_DELIVERY_UNAVAILABLE`. An unverified account gets a reset link too, and completing the reset
  verifies its address (D-D3), unless a later registration took its invite. So does a
  verified suspended account, which stays suspended: its appeal needs the password. The current
  password is refused as the new one (`400 PASSWORD_UNCHANGED`) at most
  `parkio.security.password-reset.max-unchanged-answers` (3) times per link; the last
  such answer uses the link up (D-P22), so a link cannot test guesses of the current
  password without limit. `POST /api/v1/auth/reset-password/check` (public, token in
  the body) answers `204` for a link the reset would accept and `400 INVALID_RESET_TOKEN`
  otherwise (C12, C21: one shared test). Expired reset links and never-used invitations
  are cleaned up 30 days after expiry by jobs that start in dry run (D-P21); an
  invitation that admitted an account is kept. Store only a SHA-256 hash of 256-bit random reset tokens, expire them
  after 1 hour by default (at most 24 hours in the last mail an address gets for now),
  consume them on use, and revoke every refresh family plus
  bump `session_epoch` after a successful reset. Do not auto-login after reset.

## Secrets & config

- **No secrets in code, configs, or git.** Inject via environment variables /
  secret manager. `.env` is git-ignored (`.env.example` only for documentation).
- Separate config per environment; production secrets never in dev.
- CI secret scanning is mandatory and fails closed: a scanner or git error, or a
  scanned-commit count that does not fit the commit range, fails the check
  (`scripts/ci/secret-scan.sh`). `.gitleaks.toml` may allow only exact local-dev
  placeholders, documentation examples, and test-only fake values. Do not add broad
  path allowlists for env files or source trees. A finding in an existing commit may be excepted
  only by its fingerprint (`commit:file:rule:line`) in `.gitleaksignore`, only when it is
  independently proven synthetic and non-production, and only through a reviewed pull
  request; uncertain or real credentials stay findings (rotate or remove them). The
  scanner reads the exceptions from a pull request's base, so a pull request cannot
  exempt its own commits.
- If a real secret is committed, rotate/revoke it first and remove it from every
  runtime environment. Do not "fix" the pipeline by allowlisting the leaked value.
- Dependency and image vulnerability gates should start high-signal: fail on
  HIGH/CRITICAL dependency vulnerabilities and CRITICAL container-image
  vulnerabilities, then tighten as the baseline stays clean.
- CodeQL (SAST) and Trivy SARIF upload to GitHub Code Scanning are gated behind
  the `CODEQL_ENABLED` repository variable. On the current personal/private repo
  Code Scanning / GHAS is unavailable, so the gate stays off: the CodeQL job is
  skipped and scan results are kept as workflow artifacts. After the repo moves to
  an organization (or GHAS is enabled) and Code scanning is turned on, set
  `CODEQL_ENABLED=true` to activate CodeQL and SARIF upload — no workflow edits
  needed. Do not delete CodeQL to make CI green; gate it.
- Keep the official Trivy Docker image pinned by digest in
  `.github/actions/trivy-image/Dockerfile`, and use the workspace cache. Do not
  install Trivy on the runner or use wrapper/action defaults. Never give a scanner
  the Docker socket.
- Security CI image scanning must cover every runtime service Dockerfile. Keep
  `.github/workflows/security-ci.yml`'s image matrix aligned with the service
  Dockerfiles under `services/*/Dockerfile`.
- Dependabot must cover Gradle, the pnpm frontend workspace, GitHub Actions and
  Docker images. GitHub Actions currently use mutable major tags and rely on
  Dependabot for update PRs; full commit-SHA pinning is a production hardening
  follow-up requiring verified SHAs.

## Input & data protection

- Validate and sanitize all inbound data (`presentation` layer). Reject oversized
  payloads; constrain uploads (type, size) in `media-service`.
- Use parameterized queries / JPA — never string-concatenated SQL.
- TLS for all external traffic; encrypt sensitive data at rest where applicable.
- **PII** stays in `auth`/`user` services; other services keep only IDs. Apply data
  minimization and retention policies.

## Media security

- Validate image content type and size; confirm magic bytes match the declared type.
- **Malware scan before serving (implemented).** `media-service` scans uploaded
  bytes with ClamAV (`clamd` `INSTREAM` over TCP) **before** they are stored, and
  media is only `READY`/servable after a clean scan. The scan is **fail-closed**: a
  scan that cannot complete returns `503` and stores nothing; an infected file
  returns `422`. Signed URLs are issued only for `READY` media, and `parking-service`
  rejects spot creation that references non-`READY` media (also fail-closed).
- Serve media via **time-limited signed URLs**; do not expose bucket internals.
- Strip and normalize EXIF before storage. `media-service` scans original upload
  bytes first, then decodes and re-encodes accepted images to server-generated
  JPEG bytes. Stored objects must not contain original EXIF/GPS/device metadata or
  original untrusted image structure. **GPS for a spot comes from the app
  submission**, not implicitly trusted client EXIF.
- Bound decoded image dimensions and total pixels; corrupt images or images that
  exceed configured limits fail closed and are not stored.
- **Limitation:** malware scanning is **not** illegal/abusive-content classification
  (e.g. CSAM). That requires a managed content-safety provider and/or human
  moderation; AI image validation stays **advisory** unless explicitly enforced.
  Production should add a managed AV/content-safety provider.

## Abuse & rate limiting

- Rate-limit at `gateway-service` (per user/IP) and protect write/claim endpoints.
- Protect login in `auth-service` with Redis-backed failed-attempt counters keyed
  by (normalized email, client) with progressive per-client delays and an
  account-wide delay that applies only to clients not known for the account, never
  a hard account lock (CL-F15, policy v2; see `docs/architecture/login-throttling.md`).
  The e-mail and client in the Redis keys are HMAC-SHA256 digests under
  `PARKIO_LOGIN_THROTTLE_HMAC_KEY` (a secret generated for this purpose, managed
  separately from every other secret, rotated with a 14-day overlap through
  `PARKIO_LOGIN_THROTTLE_HMAC_KEY_PREVIOUS`); a client stays known for 14 days after
  its last successful authentication, and only a successful authentication (login or
  change-password with the right current password, completed reset, refresh-token
  rotation) writes that marker. The current-password check of change-password (H-06) and
  the password check of account deletion (#563) use the same counters as login, so all
  three share one budget.
  The client is the gateway-resolved IP in `X-Parkio-Client-Ip` (IPv6 by /64): the
  gateway strips any client-supplied copy, and auth-service reads it only on
  gateway-authenticated requests. A successful login or change-password clears that
  client's counter; a completed reset clears every client's counter. A throttled
  password check answers `429 RATE_LIMITED` with `Retry-After` (D-D2). The throttle
  never reveals whether an account exists (unknown addresses are counted and locked
  the same way); a wrong password and an unknown email stay indistinguishable.
  `parkio.auth.login.throttle.distinct-response=false` restores the answer of a wrong
  password for a throttled attempt.
- The two cookie-authenticated endpoints (`/api/v1/auth/refresh-token`, `/api/v1/auth/logout`)
  carry route-specific CSRF protection in addition to the Origin/Referer guard (CodeQL #7,
  2026-10-08): a browser-shaped request that presents the refresh cookie must repeat the
  HttpOnly same-site `XSRF-TOKEN` cookie's value in the `X-XSRF-TOKEN` header. The token is
  handed out in the web login/refresh body and on `GET /api/v1/auth/csrf` (the SPA cannot
  read an HttpOnly cookie, whichever origin the API is on); native clients send the refresh token in the
  body and need neither. Spring CSRF protection is never disabled; it is scoped by
  `CookieTransportCsrf`. Do not add a cookie-authenticated endpoint outside that scope.
- Registration passwords must be at least 12 characters, include lowercase,
  uppercase and a digit, and reject a maintainable common-password deny-list.
- Email verification resend is abuse-sensitive; throttle it in shared storage
  such as Redis rather than in-memory process state. Like the login throttle, the
  reset, resend and registration-mail cooldown keys hold a keyed digest of the
  address, never the address (AUTHAPI-16); logs carry a keyed pseudonym, never the
  address or `String.hashCode()` of it (AUTHINF-11).
- Password reset must be enumeration-safe: store only reset-token hashes, expire
  tokens quickly (default one hour), consume previous active tokens for the
  user when issuing a new one, and never log raw reset links outside explicit
  dev/test configuration. Successful reset/change-password revokes all refresh
  families and bumps `session_epoch`.
- Idempotency keys prevent duplicate-submission abuse (see `04`/`06`).
- Trust Score and moderation gate risky actions; suspended/banned users are blocked
  at auth/gateway.

## Operational security

- Log security-relevant events (auth failures, moderation actions) with `traceId`;
  **never log secrets, tokens, or full PII**.
- Cross-service infrastructure helpers may be shared only when they preserve
  fail-closed behavior and do not hide service-specific authorization decisions.
  Do not move gateway auth filters, route authorization, token validation, or
  object-level access rules into the platform module without a dedicated security
  design review.
- Keep dependencies patched (managed via the version catalog / BOM).
- Fail closed: on auth/permission uncertainty, deny.

## Privacy of locations

- A parking spot's location is community data, but treat **users' precise location
  history** as sensitive; do not expose one user's movement patterns to others.
