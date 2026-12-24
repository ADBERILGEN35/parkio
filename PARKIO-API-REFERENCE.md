# Parkio Live API — Integration Reference & Client

> Verified live on 2026-07-18 against the deployed hosted-beta gateway.
> Purpose: everything needed to generate a frontend (or any client) that connects to the
> **real** Parkio API.

## 1. The live environment (verified by probing, not assumed)

- **Base URL:** `https://api.parkio.dev/api/v1`
- `GET https://api.parkio.dev/actuator/health` → `200 {"status":"UP"}` — gateway is live.
- `GET /api/v1/auth/.well-known/jwks.json` → `200` public — RS256 JWKS published.
- `POST /api/v1/auth/login` with wrong credentials → `401 {"code":"INVALID_CREDENTIALS", ...}` — the full stack (gateway → auth-service → DB) is running.
- Every response carries `x-correlation-id`; errors use a stable JSON envelope (§5).
- HTTP/2 + HSTS enabled.

## 2. CORS — the critical constraint for browser clients

The gateway uses a **strict origin allow-list with credentialed CORS**. Verified live:

| Origin | Preflight result |
|---|---|
| `https://app.parkio.dev` | ✅ allowed (`access-control-allow-origin` echoed, credentials allowed, all methods) |
| `https://parkio.dev` | only `POST /waitlist`, `/waitlist/confirm` and `/waitlist/withdraw`, without credentials (`PARKIO_CORS_PUBLIC_ORIGINS`); ❌ 403 on everything else |
| anything else (e.g. localhost, sandboxes) | ❌ 403 |

Consequences:

- A **browser** app can call this API **only if served from `https://app.parkio.dev`** (today's allow-list).
- A web app on a **local dev server** (`http://localhost:5173`) cannot sign in against the real API: the deploy preflight refuses an origin that is not https in `PARKIO_CORS_ALLOWED_ORIGINS`, and a local reverse proxy passes the browser's `Origin` on, so only public reads get through (§9).
- **Non-browser clients are unaffected**: native mobile apps, curl, server-side code all work from anywhere (CORS is a browser-only mechanism).
- Credentialed mode is ON: browser clients that use the cookie refresh flow must send `credentials: 'include'` on `/auth/**` calls.

## 3. Auth model

- **Access token:** RS256 JWT, **~15 min TTL**, sent as `Authorization: Bearer <token>` on every non-public call. Validated at the edge against the JWKS; claims include `roles` and a `session_epoch`.
- **Refresh token:** opaque, rotated on every refresh (family revocation on reuse). Two transports, selected by the `X-Parkio-Client` header:
  - **Web transport (default):** HttpOnly refresh cookie set on login/refresh; the SPA calls the auth endpoints with `credentials: 'include'` and never sees the refresh token. `AuthResponse.refreshToken` is omitted. Refresh and logout also need the CSRF token in an `X-XSRF-TOKEN` header, or they answer `403 CSRF_TOKEN_REQUIRED`: take it from `csrfToken` in the login or refresh answer, or from `token` in `GET /auth/csrf`.
  - **Token transport (`X-Parkio-Client: mobile`):** `AuthResponse` includes the rotated `refreshToken`; the client stores it securely and sends it in the body of `/auth/refresh-token` and `/auth/logout`. Works from native apps, servers and scripts — this is the practical mode for prototypes. It does not work from a web page: auth-service ignores the header on a request that carries `Origin` or `Referer`, and answers as for the web transport.
- **Revocation is live, not just expiry:** after JWT validation the gateway checks (cached ~30 s) the account's **current status** (suspended/banned → `403 ACCOUNT_NOT_ACTIVE`) and the **session epoch** (logout-all / reuse detection / suspension bumps it → old access tokens die within ~30 s). Both checks fail closed with `503` if the backing service is down.
- **Registration flow:** `register` → account is `PENDING_VERIFICATION` → user clicks emailed link → `verify-email` → `login`. Unverified accounts cannot log in. No OAuth/social login exists.

### Public endpoints (no token required) — exact allow-list from the gateway

```
POST /api/v1/auth/register            POST /api/v1/auth/login
POST /api/v1/auth/verify-email        POST /api/v1/auth/resend-verification
POST /api/v1/auth/forgot-password     POST /api/v1/auth/reset-password
POST /api/v1/auth/refresh-token       POST /api/v1/auth/logout
POST /api/v1/auth/reset-password/check
POST /api/v1/auth/appeal-session
GET  /api/v1/auth/registration-mode   GET  /api/v1/auth/csrf
GET  /api/v1/auth/.well-known/jwks.json
POST /api/v1/waitlist                 POST /api/v1/waitlist/resend
POST /api/v1/waitlist/confirm         POST /api/v1/waitlist/withdraw
```

Only while the gateway runs with `PARKIO_PUBLIC_EXPLORE_ENABLED=true` (default off):

```
GET  /api/v1/public/explore/facilities
GET  /api/v1/public/geocoding/search
```

Everything else requires a valid Bearer token.

### Edge role gating (first match wins)

| Path | Access |
|---|---|
| `POST /moderation/reports`, `GET /moderation/reports/me`, `GET /moderation/cases/me`, `POST /moderation/appeals` | any authenticated user |
| `/moderation/**` (queue, cases, resolution) | MODERATOR / ADMIN / SUPER_ADMIN |
| `GET /parking/review-queue` | MODERATOR / ADMIN / SUPER_ADMIN |
| `GET /analytics/users/**` (own stats; ownership enforced downstream) | any authenticated user |
| `/analytics/**` (platform) | ADMIN / SUPER_ADMIN |
| `/admin/**` (user/session/role administration) | ADMIN / SUPER_ADMIN |
| `/ai-validations/**` | MODERATOR / ADMIN / SUPER_ADMIN |
| `GET /waitlist/export` (`lang=tr`: semicolon-separated CSV; otherwise commas) and `/waitlist/admin/**` | ADMIN / SUPER_ADMIN |
| everything else | any authenticated user; the service can still ask for a role (`/parking/admin/**` and `/parking/municipal/**`) |

## 4. Rate limits (Redis token bucket, keyed by userId, else client IP)

| Tier | Paths | Sustained/s | Burst |
|---|---|---|---|
| Auth | `/auth/**`; `/account/**` | 5 | 10 |
| Media upload | `/media/**` | 2 | 5 |
| Parking | `/parking/**` | 10 | 20 |
| Geocoding | `/geocoding/**` (each account also has a share of the requests to the place provider: three at once, then one every two seconds; a search waits for its turn, and a newer one of the same account takes its place, which answers the older one with `degraded: true`, not with a `429`) | 5 | 10 |
| Admin | `/admin/**` | 20 | 40 |
| Places (saved, favourite, recent) | `/places/**` | 30 | 40 |
| Default (users, gamification, notifications, moderation, AI validations, analytics) | rest | 30 | 60 |
| Public, per IP (off by default) | `GET /public/explore/facilities`; `GET /public/geocoding/search` (all callers without an account together also share one request to the place provider every two seconds; beyond it `degraded: true` without places, not a `429`) | 1 | 5 |
| Waitlist (extra) | `POST /waitlist`, `POST /waitlist/resend` (one count) | 60/hour per IP, 3/hour per email | — |
| Waitlist links | `POST /waitlist/confirm`, `POST /waitlist/withdraw` (one count) | 120/hour per IP | — |

Path prefixes are counted apart, also where they share a tier (`/users/**` and `/gamification/**`, for example).

Handle `429` with backoff; debounce typeahead against the geocoding tier. The edge limiter's `429` (`RATE_LIMITED`) carries `Retry-After` in whole seconds, at least 1: the time the route's bucket needs to refill what the request asked for (requested tokens divided by the replenish rate, rounded up), next to the limiter's `X-RateLimit-*` headers. The waitlist limits' `429` carries it too: the time until that hour's count starts afresh. So do the `429`s of the photo upload's own limits per account (see Media): the time until the next upload is taken. The claim limit of an account (`CLAIM_LIMIT_REACHED`) is not a rate tier; its `Retry-After` is the time until the account may claim again, up to a day.

## 5. Error envelope & headers

Every gateway/domain error returns:

```json
{ "code": "MACHINE_READABLE_CODE", "message": "Human message.", "traceId": "uuid", "timestamp": "ISO-8601",
  "fieldErrors": [ { "field": "email", "message": "..." } ] }
```

`fieldErrors` is optional (validation failures only). Codes to handle: `MISSING_TOKEN`, `INVALID_TOKEN`, `INVALID_CREDENTIALS`, `ACCOUNT_NOT_VERIFIED` (403), `ACCOUNT_NOT_ACTIVE` (403 — suspended/banned), `FORBIDDEN`, `USER_STATUS_UNAVAILABLE` (503), `SERVICE_UNAVAILABLE` (any 5xx the gateway answers itself: 503 when it cannot reach the service, 504 when the service does not answer in time, 500 for anything unexpected), `MEDIA_NOT_READY` / `MEDIA_INFECTED` / `MEDIA_SCAN_UNAVAILABLE`, `ILLEGAL_SPOT_REJECTED` (422 when creating a spot with `legalStatus: 'ILLEGAL_OR_RISKY'`), `DUPLICATE_REPORT` / `DUPLICATE_APPEAL` / `CASE_NOT_APPEALABLE` / `INVALID_CASE_STATE` / `INVALID_APPEAL_STATE` (409), `OWN_SPOT_DECISION` (403 — a moderator deciding on a spot they submitted), `SPOT_OWNER_UNKNOWN` (409 — an admin asked for a case about the person who shared a spot, and who that was is not known), `PARKING_UNAVAILABLE` (503 — moderation-service could not check who submitted a spot), `SPOT_ALREADY_GIVEN_BACK` (409 — the caller claimed this spot before and gave it back), `CLAIM_LIMIT_REACHED` (429 — the account claimed 6 spots within 60 minutes or 20 within 24 hours), `SPOT_NOT_WITHDRAWABLE` (409 — the caller's own spot was taken, rejected or failed its review), and `RATE_LIMITED` (429, including the edge rate limiter's answer on every route, which carries the standard body and `traceId`).

Headers:

- `x-correlation-id` — echoed on every response; clients may send their own for tracing (1–64 characters of `A-Z a-z 0-9 . _ : -`, such as a UUID; the gateway replaces anything else with a generated id); **always show/log it on errors** (the UI surfaces it as "trace id"). Every error body the gateway writes, its own 400/404/405/5xx included, carries it as `traceId`.
- `Idempotency-Key` — required on high-risk writes: spot create, verify and claim, media upload, and the start, complete and cancel calls of a parking session (`/parking/sessions`). 8 to 128 characters; send a UUID per logical attempt, and the same key again on a retry, so that the server deduplicates. Without it `400 IDEMPOTENCY_KEY_REQUIRED`, with a wrong length `400 IDEMPOTENCY_KEY_INVALID`, and `409 IDEMPOTENCY_KEY_CONFLICT` when the key was used for another request.
- `Cache-Control: private, no-store` — on every answer the gateway gives to an `/api/v1` request with a bearer token, errors included, unless the answer has a `Cache-Control` of its own.

## 6. Endpoint catalog

All paths are relative to the base URL (which already contains `/api/v1`). 🔑 = requires `Idempotency-Key` header. 🍪 = send credentials in web-cookie mode.

### Auth
| Call | Endpoint | Body → Response |
|---|---|---|
| Register | `POST /auth/register` 🍪 | `{email, password, locale?: 'tr'\|'en', displayName?, inviteToken?}` → `AuthResponse` (account starts `PENDING_VERIFICATION`); `password` as below, `displayName` 2-50, `inviteToken` while registration needs an invitation (`GET /auth/registration-mode`). More than 20 registrations from one client address in an hour → `429 RATE_LIMITED` with `Retry-After`, for a known and a new e-mail address alike |
| Login | `POST /auth/login` 🍪 | `{email, password}` → `AuthResponse` |
| Appeal session | `POST /auth/appeal-session` | `{email, password}` of a suspended account → `AuthResponse` with the access token only (no refresh token, cookie or CSRF token; 15 min; appeal routes only); an active account gets `409 ACCOUNT_NOT_SUSPENDED` |
| Refresh | `POST /auth/refresh-token` 🍪 | web: no body (cookie) / token mode: `{refreshToken}` → `AuthResponse` (rotated) |
| Logout | `POST /auth/logout` 🍪 | web: none / token mode: `{refreshToken}`; optional `expectedUserId` → void (`204`); ends the session of the token, also when a refresh has already replaced it; `200 {revoked: false}` when the session is another account's (nothing ended, cookie kept) |
| Logout everywhere | `POST /auth/logout-all` 🍪 | none → void (bumps session epoch; leaves the browser's refresh cookie for `logout` to drop) |
| Verify email | `POST /auth/verify-email` | `{token}` → `User` |
| Resend verification | `POST /auth/resend-verification` | `{email, locale?}` → void, the same for every address; `503 EMAIL_DELIVERY_UNAVAILABLE`, also for every address, while the server cannot check the waiting time between two mails (nothing is sent) |
| Forgot password | `POST /auth/forgot-password` | `{email, locale?}` → void, the same for every address; `503 EMAIL_DELIVERY_UNAVAILABLE` as for resend verification |
| Reset password | `POST /auth/reset-password` 🍪 | `{token, newPassword}` → void |
| Change password | `POST /auth/change-password` 🍪 | `{currentPassword, newPassword}` → void |
| Current identity | `GET /auth/me` | → `User` |
| Delete account | `DELETE /account` | `{password}` → `202 {erasureRequestId, status}`; ends every session (leaves the browser's refresh cookie for `logout` to drop); a wrong password is `400 CURRENT_PASSWORD_INCORRECT`; `409 LAST_SUPER_ADMIN` for the last active SUPER_ADMIN; `409 CONFLICT` if the password was changed meanwhile; `403 ACCOUNT_ERASURE_DISABLED` while the server switch is off (the default) |
| Deletion status | `GET /account/deletion-status` | → `{erasureRequestId, status}`, `status` is `NONE` when nothing was requested; `403 ACCOUNT_ERASURE_DISABLED` while the switch is off |

A new password (register, reset, change) has at least 12 characters, at most 72 bytes in UTF-8 (a Turkish letter such as `ş` counts as two), an upper-case letter, a lower-case letter and a digit. Too many bytes answer `400 PASSWORD_TOO_LONG`, everything else, common passwords included, `400 WEAK_PASSWORD`.

### Parking
| Call | Endpoint | Notes |
|---|---|---|
| Nearby search | `GET /parking/spots/nearby?lat&lng&radius&limit` | radius ≤ 50000 (default 1000 m), limit ≤ 50 (default 10); the same at every level → `PublicSpot[]` |
| Spot detail | `GET /parking/spots/{spotId}` | → `PublicSpot`; `viewerOwnsSpot` says whether the caller owns the spot (also in the nearby, verify and claim answers); the driver whose record claimed a taken spot gets it with `parkingSessionId` and `claimUndoableUntil`, everyone else 404; `endReason` is `WITHDRAWN_BY_OWNER` for a spot its owner withdrew (only the owner and moderators get that answer), else null |
| Spot photo URL | `GET /parking/spots/{spotId}/media-access-url?variant=small` | → `{spotId, mediaId, accessUrl, expiresAt, variant}` — short-lived signed URL (~5 min); re-fetch when expired. `variant` is `original` (default) or `small` (for lists and thumbnails); the answer names the copy served, and a photo without a small copy answers `original`. Any other `variant` → 400 `INVALID_REQUEST` |
| Create spot 🔑 | `POST /parking/spots` | `CreateSpotRequest` → `Spot`; 422 `MEDIA_NOT_READY` if photo not uploaded/clean yet; 422 `MEDIA_UNAVAILABLE` if there is no such photo of the caller (deleted, cleaned up): upload it again; 409 `MEDIA_ALREADY_USED` if a spot already uses the photo, unless that spot's review failed; 422 `ILLEGAL_SPOT_REJECTED` for illegal legalStatus |
| Verify spot 🔑 | `POST /parking/spots/{spotId}/verify` | `{result: 'AVAILABLE'\|'FILLED'\|'INVALID'\|'ILLEGAL_OR_RISKY'\|'WRONG_VEHICLE_SIZE'}` → `PublicSpot` (owners cannot verify own spot; once per user) |
| Claim spot 🔑 | `POST /parking/spots/{spotId}/claim` | body `null` → `PublicSpot` (`FILLED`) with the caller's new parking record `parkingSessionId` and `claimUndoableUntil` (5 minutes, never past the spot's expiry): ending the record before it gives the spot back. 409 `SPOT_NOT_CLAIMABLE` or `SPOT_EXPIRED` when it is taken or over; 409 `ACTIVE_PARKING_SESSION_EXISTS` while another record is open; 409 `SPOT_ALREADY_GIVEN_BACK` for a spot the caller gave back, for good; 429 `CLAIM_LIMIT_REACHED` with `Retry-After` for more than 6 claims in 60 minutes or 20 in 24 hours, whatever became of them |
| End parking record 🔑 | `POST /parking/sessions/{sessionId}/complete` · `POST /parking/sessions/{sessionId}/cancel` | no body → the record (`COMPLETED` or `CANCELLED`). For the record of a claim, either one before `claimUndoableUntil` gives the spot back: `status` `CANCELLED` and `claimUndoResult` `SPOT_REOPENED`, or `SPOT_STAYS_TAKEN` when the spot was rejected or its owner suspended meanwhile; `claimUndoResult` is null for every other record that was completed |
| My spots | `GET /parking/my-spots` · `GET /parking/my-spots/{spotId}` | → `Spot[]` / `Spot` (owner view with confidence/counters); `communityWarning` as in the public answer: `MAYBE_TAKEN` or `REPORTED_RISKY` while the spot is listed with one negative report, else null; `endReason` as in the spot detail |
| Withdraw own spot | `POST /parking/spots/{spotId}/withdraw` | no body → `Spot` with `status` `EXPIRED`, `endReason` `WITHDRAWN_BY_OWNER` and as `expiresAt` the time of the withdrawal (null if it was never listed). For a spot that waits for its review or is listed and that nobody has taken; a repeat gets the same answer. Points already given stay; everyone else gets `SPOT_NOT_FOUND` for the spot and its photo from then on. 404 `SPOT_NOT_FOUND` for an unknown spot or somebody else's; 409 `SPOT_NOT_WITHDRAWABLE` once it was taken, rejected or failed its review; 409 `SPOT_EXPIRED` when its time has run out |

### Car parks
| Call | Endpoint | Notes |
|---|---|---|
| Near a point | `GET /parking/facilities/nearby?lat&lng[&radiusMeters=1000][&limit=100]` | → `MunicipalFacility[]`, nearest first; `radiusMeters` 1-50000, `limit` at most 100 |
| One car park or street | `GET /parking/facilities/{id}` | → `MunicipalFacility`; a street with parking places has `facilityType: "ON_STREET"`, no occupancy and no reading time. Every row of the three lists has this detail. 404 without a body for an id that is unknown or not published |
| Streets with parking places | `GET /parking/roadside/nearby?lat&lng[&radiusMeters=1000][&limit=20]` | → `RoadsideSegment[]`, nearest first; `radiusMeters` 1-5000, `limit` 1-50. 404 while streets are not published: `GET /parking/facilities/nearby` answers with `X-Parkio-Roadside-Published: true` when they are |
| Near a point, no account | `GET /public/explore/facilities[?lat&lng][&radiusMeters=5000][&limit=6]` | → `{facilities: PublicExploreFacility[], municipalTotalInScope, municipalHiddenCount, communitySpotCountInScope: null, generatedAt}`; `lat` and `lng` together or not at all (then İzmir's centre), `radiusMeters` 1-5000, `limit` 1-6; any other parameter is 400. The nearest rows that tell something (a city's row, or a name of its own, a number of places, a known access) come first, then the nearest of the others: not the order of distance alone |

`openState` of a car park in all three answers: `OPEN` or `CLOSED` is what the city's feed says now. It is null while the reading is as old as the source's stale limit (900 s) or older, without a reading, and for sources that have no word for it (İZELMAN, OpenStreetMap). A closed car park has no `availableSpaces`; its freshness is `UNAVAILABLE`, and `STALE` once the reading is old.

`sourceListDate` (`YYYY-MM-DD`, also on streets) is the day of the city's list a row was copied from: İZELMAN's car parks and streets come from lists of November 2022, so show the date with them. It is null for İZUM and İSPARK, which are read live, and for OpenStreetMap. Streets have no reading time: their `updatedAt`, and `dataUpdatedAt` in the public answer, are null.

Hours and words about paying go out as the city gives them. `openingHours` (`{opens, closes}`, `HH:mm`, local time in Türkiye) is one pair of hours: the city names no other for any day it mentions. Do not add "every day" to it: only İZUM gives hours by weekday (sent when all seven agree), and nobody mentions holidays. `closes` is earlier than `opens` where a car park closes after midnight. `openAroundTheClock: true` means that the city says 24 hours (`openingHours` is null then); `false` with null hours: not 24 hours, and the hours differ by day or are not given. It is null as well where the city says 24 hours and last called the car park closed, however old that reading is: both cannot be right, and `openState` keeps "closed" for 900 s only. Streets have these two as well. `paid` is İZUM's word, `firstFreeMinutes` İSPARK's (0: none). Null says that the city does not tell: `paid: null` is not "free". None of it says whether a car park is open now, only `openState` does, and there is no amount of money.

`accessClassification` says who may use a car park: `PUBLIC`, `PERMISSIVE`, `CUSTOMERS`, `RESIDENTS`, `RESTRICTED`, `PRIVATE`, or `UNKNOWN`. İZELMAN's car parks for subscribers are `RESTRICTED`: those behind a barrier, and one whose note in the city's list says so. Never show those as open to the public.

`displayName` is written for people: İZELMAN's capitals become "Konak Katlı", a car park behind a barrier that the city lists as "H" is "Mustafa Kemal Sahil Bulvarı, H bloğu", and İZUM's running numbers ("14 Plevne Bul. …") are left out. Ids and `addressText` stay as the city gives them. `sourceLabel` is a key, not a text: translate it, and compare it after folding `İ` and `ı` to `I`.

One car park is one row, although up to three sources describe it: a row of İZELMAN's lists is left out where İZUM serves the same car park or street live, and an OpenStreetMap row where the city describes the car park. This holds for the three lists; `municipalTotalInScope` and `municipalHiddenCount` count without the rows left out. `GET /parking/facilities/{id}` still answers for their ids. A saved car park of İZELMAN's lists that is left out comes with the values of İZUM's row, its live places among them, and `id` is the one that was asked for; when İZUM no longer serves the car park, the values of the list are back. Streets and OpenStreetMap rows keep their own values.

### Media
| Call | Endpoint | Notes |
|---|---|---|
| Upload photo 🔑 | `POST /media/upload` | `multipart/form-data`, field name **`file`** → `{mediaId, status, contentType, fileSize, claimedRegion}` (`claimedRegion` is null unless the form names the free space with `claimedRegionX`, `claimedRegionY`, `claimedRegionWidth` and `claimedRegionHeight`, each a share of the picture from 0 to 1) (201; 200 with the owner's existing media when the same photo is uploaded again). The gateway waits up to 120 s for the answer; an upload waits up to 20 s for a free upload slot inside that. An account has one upload at a time: another one sent meanwhile is answered 503 `SERVICE_UNAVAILABLE` at once. 400 `MALFORMED_REQUEST` (no `file` part, not multipart), 400 `EMPTY_FILE`, 413 `FILE_TOO_LARGE`, 415 `UNSUPPORTED_MEDIA_TYPE`, 409 `DUPLICATE_MEDIA` (the same photo matches one of the owner's rejected files), 422 `INVALID_IMAGE` (cannot be decoded, or above 8000 px a side or 40 MP), 422 `IMAGE_TOO_SMALL` (the shorter side is below 480 px), 422 `MEDIA_INFECTED`, 422 `PROGRESSIVE_IMAGE_TOO_LARGE` (a JPEG stored in several scans that is too large to decode; a smaller or re-exported photo is accepted), 429 `MEDIA_QUOTA_EXCEEDED` (daily upload limit per account; `Retry-After` in seconds until a place comes free), 429 `RATE_LIMITED` (30 attempts per account in any hour, refused and repeated photos included; `Retry-After` in seconds until the next one, up to an hour), 403 `ACCOUNT_ERASED` (the account was deleted while its token was still valid), 503 `MEDIA_SCAN_UNAVAILABLE`, 503 `SERVICE_UNAVAILABLE` (every upload slot busy, the account's previous upload still in progress, or storage unreachable; `Retry-After`). Every media route answers an unknown path with 404 `NOT_FOUND` and a wrong method with 405 `METHOD_NOT_ALLOWED`. |
| Photo URL (owner, moderator) | `GET /media/{mediaId}/access-url?variant=small` | → `{mediaId, accessUrl, expiresAt, variant}`. `variant` is `original` (default) or `small` (longest edge at most 512 px, for lists and previews); the answer names the copy served, and photos without a small copy answer `original`. An empty `variant=` means `original`. URLs handed out within the same minute are identical and stay valid at least 4 minutes; the object store serves the photo with `Cache-Control: private, max-age=<URL lifetime>`. The path in the URL is random for every photo and names neither its owner nor their other photos; a photo stored by an earlier version keeps its path, which contains the owner's id. Any other `variant` → 400 `MALFORMED_REQUEST`; someone else's photo → 404 `MEDIA_NOT_FOUND`. Spot photos reach clients through parking-service (`GET /parking/spots/{spotId}/media-access-url`), which forwards `variant` (its answers are in the Parking table); a missing `variant` in an answer means `original` |

### Users & Smart Return
| Call | Endpoint |
|---|---|
| Profile | `GET /users/me` · `PATCH /users/me` `{displayName?, phoneNumber?, city?}` |
| Preferences | `GET /users/me/preferences` · `PATCH /users/me/preferences` `{preferredRadiusMeters?, notificationsEnabled?, preferredLocale?}`; `notificationsEnabled: false` stops every push |
| Stats | `GET /users/me/stats` → `{trustScore, trustBand, totalPoints, currentLevel}` |
| Vehicle | `GET /users/me/vehicle` · `PUT /users/me/vehicle` `{vehicleType?, plate?}` |
| Public profile | `GET /users/{userId}/public-profile` → `{userId, displayName, city, trustBand, currentLevel, memberSince}`; no email, phone, vehicle or account status (the owner reads `status` from `GET /users/me`) |
| Smart Return settings | `GET /users/me/smart-return` · `PUT /users/me/smart-return/settings` |
| Smart Return today | `POST .../today/left-by-car` `{expectedReturnAt}` · `POST .../today/not-by-car` · `PUT .../today/return-time` `{expectedReturnAt}` · `POST .../today/cancel` (all under `/users/me/smart-return`); `expectedReturnAt` must be in the future and at most 7 days ahead, otherwise 400 `INVALID_REQUEST` |

### Notifications
| Call | Endpoint |
|---|---|
| Inbox | `GET /notifications/me?limit&before&beforeId` → `AppNotification[]`, newest first by `createdAt`: when what it tells happened, so one that comes late stands at its own time, not on top. Without parameters the 50 most recent. `limit` 1-100 (default 50). For older ones send the last item's `createdAt` as `before` and its `id` as `beforeId`; one without the other is `400`. The body has no "more" mark: ask for one more than you show |
| Unread count | `GET /notifications/me/unread-count` → `{count}`: all of the caller's notifications with a status other than `READ`, whichever inbox pages are loaded. Use it for a badge rather than counting the inbox; it drops after a mark-read |
| Mark read | `PATCH /notifications/{id}/read` → `AppNotification` |
| Mark all read | `PATCH /notifications/me/read-all` → `{markedRead}`: marks every unread notification of the caller `READ` in one request, the ones on inbox pages not loaded included, so the unread count reaches 0. Idempotent: a second call marks `0` |
| Device tokens | `POST /notifications/device-token` `{token, platform: 'IOS'\|'ANDROID'\|'WEB'}` · `DELETE /notifications/device-token/{tokenId}` |

### Gamification
| Call | Endpoint |
|---|---|
| Progress | `GET /gamification/me/progress` → `{totalPoints, currentLevel, updatedAt}` |
| Points ledger | `GET /gamification/me/points` → totals + 50 recent transactions |
| Level standing | `GET /gamification/me/level` → current/next thresholds, points to next |
| Access policy | `GET /gamification/me/access-policy` → `{searchRadiusMeters, resultLimit, dailyViewLimit, verifiedSpotPriority, notificationPriority}` |
| Level table | `GET /gamification/levels` → `LevelRule[]` |
| Leaderboard | `GET /gamification/leaderboard?limit` (1–100, default 20) → `[{rank, userId, totalPoints, currentLevel, handle, isMe}]`; `userId` is the caller's own id on the row with `isMe: true` and a pseudonym on every other row, so it cannot be used in other calls |

### Geocoding
| Call | Endpoint |
|---|---|
| Place search | `GET /geocoding/search?q=<3–256 chars>&limit=<1–10>[&lat=<-90–90>&lng=<-180–180>]` → `{results: [{id, displayName, primary, secondary, lat, lng, province?, kind?, facilityId?}], degraded}` (debounce — tight rate tier). At most three car parks of the cities come first, when every word of the text stands in their name (any case, with or without Turkish letters, one slip in a word of five letters or more): `kind: "CAR_PARK"` with the `facilityId` for `GET /parking/facilities/{facilityId}`; a place has neither. The name of a district or quarter alone finds places only, and the whole name of a car park within 50 km of `lat`+`lng` that says it is one ("Bostanlı Katlı Otopark") finds car parks only. `degraded: true`: the place provider was not asked or did not answer, and `results` holds only the car parks found, if any; the same search may work a moment later. A text that finds nothing is looked up once more with the district or quarter it means ("Alsncak", "Taksim metro"). Optional `lat`+`lng` (both or neither, plain decimals, else 400): prefer places within ~50 km of that point, usually the visible map's centre; places elsewhere still return. The server uses the point rounded to 1 decimal (~10 km); clients send it rounded the same way. Pieces of railway lines are left out (stations stay); bus stops and fountains come last, and not at all beside a settlement of the same name and province. `primary` of a place without a name is the first part of its address, of a house its street and number. |

### Moderation (user-facing)
| Call | Endpoint |
|---|---|
| Report | `POST /moderation/reports` `{targetType: 'PARKING_SPOT'\|'USER'\|'MEDIA', targetId, reason, description?}` (409 `DUPLICATE_REPORT`) |
| My reports | `GET /moderation/reports/me` → the newest 100, newest first; older ones are not listed |
| Decisions about me | `GET /moderation/cases/me` → `[{id, reason, resolutionAction, resolvedAt, appealable, appealStatus, targetType, spotId, appealDeadline}]`, newest first, at most 50; `spotId` is null for a decision about the account, `appealDeadline` null when there is no appeal |
| Appeal | `POST /moderation/appeals` `{caseId, note?}` |

### Moderation (MODERATOR/ADMIN)
`GET /moderation/cases?status` · `GET /moderation/cases/{id}` · `POST /moderation/cases/{id}/assign` · `POST /moderation/cases/{id}/resolve` `{action, note?}` · `GET /moderation/appeals` · `POST /moderation/appeals/{id}/resolve` `{accepted, note?}` · `GET /parking/review-queue` (spots in review, oldest first; `submittedByYou` marks the reader's own; `approvalTooLate` and `reviewSecondsLeft` come from the server clock) · `POST /moderation/spot-reviews/{spotId}/decision` `{decision: 'APPROVE'|'REJECT', note?}`

ADMIN only: `POST /moderation/cases/{id}/sharer-cases` and `POST /moderation/spot-reviews/{spotId}/sharer-cases` `{reason}` open a case about the account that shared the spot (201 with the case, or 200 with the one the account already has open). Only that case names the account. 409 `SPOT_OWNER_UNKNOWN` when nobody knows any longer who shared the spot, 403 `OWN_SPOT_DECISION` for the caller's own spot. `GET /moderation/cases/{id}/sharer-cases` → `[{caseId, originCaseId, parkingSpotId, reason, openedBy, openedAt}]`: what led to a case about an account, or the cases a spot led to.

A moderator cannot decide on a spot they submitted: a queue decision or a resolution of a case about the spot answers 403 `OWN_SPOT_DECISION`, and 503 `PARKING_UNAVAILABLE` when moderation-service cannot check who submitted it (#808).

### Analytics (own stats: any user · platform: ADMIN)
`GET /analytics/users/{userId}` (self only) · `GET /analytics/overview` · `/daily` · `/parking` · `/points-refunds` · `/metrics`

### Admin (ADMIN/SUPER_ADMIN, Spring-style pagination `page`/`size`/`sort`, responses `{content, page, size, totalElements, totalPages}`)
`GET /admin/dashboard` · `GET /admin/users` (+filters) · `GET /admin/users/{id}` · `POST /admin/users/{id}/suspend|reactivate|revoke-sessions|resend-verification` `{reason}` · `GET /admin/users/{id}/sessions` · `DELETE /admin/users/{id}/sessions/{sessionId}` · `POST /admin/users/{id}/roles` `{role, action: 'GRANT'\|'REVOKE', reason}` (reason required) · `GET /admin/audit-events` (+filters) · `GET /admin/security/summary`

Every refused or failed admin action is an audit row too (`result: FAILURE`, `details.errorCode`). Audit rows carry `actorEmail`, `targetEmail` (null for a deleted account) and `details`; see `docs/operations/ADMIN-PANEL.md`. `resend-verification` within its cooldown, or above the mail limits (5 in 24 hours to one address, 60 an hour to all), answers `429 RATE_LIMITED` with `Retry-After`. Ending one session refuses every current access token of the account once (`401 TOKEN_REVOKED`); the other sessions renew with their refresh token.

### Waitlist (ADMIN/SUPER_ADMIN)
`POST /waitlist/admin/search` `{email}` → `{entry}`: the entry of the list that holds this address now, in any letter case, or `null`. Someone who left is not found: their address is deleted. The address goes in the body, never in a URL.

`POST /waitlist/admin/{entryId}/withdraw` (no body) → `{status: 'withdrawn'}`: takes the entry off the list as its owner's own link does (address and name deleted, counted as withdrawn, no mail) and leaves an audit row in the gateway's database. `409 WAITLIST_ENTRY_ALREADY_WITHDRAWN` when it had left before, `404 WAITLIST_ENTRY_NOT_FOUND` for an unknown id.

### Waitlist (public)
`POST /waitlist` `{email, fullName?, city?, role?: 'driver'|'tester'|'partner', consentTimestamp, consent: true, consentTextVersion: 'waitlist-consent-v1', source: 'parkio.dev-landing', locale?}` → `{status: 'accepted'}` (CL-F18: `consent` and a registered `consentTextVersion` are required unless the gateway runs `PARKIO_WAITLIST_CONSENT_REQUIRED=false`; 400 `WAITLIST_CONSENT_REQUIRED` / `WAITLIST_CONSENT_VERSION_INVALID`). The confirmation mail can take until a later day: all of the waitlist's mails share a daily number (`PARKIO_WAITLIST_MAIL_DAILY_LIMIT`, 40), and the answer is the same above it

`POST /waitlist/confirm` · `POST /waitlist/withdraw` `{token}` (from the mail's link) → `202 {status: 'confirmed'}` / `202 {status: 'withdrawn'}`; the same link sent again gets the same answer, and only the first withdrawal sends a notice. An unknown or replaced link, or an expired confirmation link: 400 `WAITLIST_TOKEN_INVALID` (a withdrawal link does not expire)

While the waitlist's database cannot be used, every address below `/waitlist` answers `503 SERVICE_UNAVAILABLE` (an admin address after the check of the token); the rest of the API does not need it

## 7. Key DTO shapes (exact field names)

```ts
interface User { id: string; email: string; status: string; roles: string[] }

interface AuthResponse {
  accessToken: string | null;            // null until email is verified
  tokenType: string;                     // "Bearer"
  accessTokenExpiresAt: string | null;   // ISO
  refreshTokenExpiresAt: string | null;
  refreshToken?: string | null;          // ONLY in token mode (X-Parkio-Client: mobile, no Origin or Referer)
  csrfToken?: string;                    // ONLY for web clients, at login and refresh: send it as X-XSRF-TOKEN (§3)
  user: User;
}

type ParkingStatus = 'PENDING_VALIDATION'|'PENDING_REVIEW'|'ACTIVE'|'VERIFIED'|'SUSPICIOUS'|'FILLED'|'EXPIRED'|'REJECTED'|'REVIEW_FAILED';
type SpotVehicleType = 'SEDAN'|'HATCHBACK'|'SUV'|'VAN'|'MOTORCYCLE'|'ANY';
type LegalStatus = 'LEGAL'|'UNCERTAIN'|'ILLEGAL_OR_RISKY';
type ParkingContext = 'STREET_PARKING'|'OPEN_PARKING_LOT'|'INDOOR_PARKING'|'MALL_PARKING'|'RESIDENTIAL_AREA'|'OFFICE_AREA'|'UNKNOWN';
type ViolationReason = 'NO_PARKING_SIGN'|'GARAGE_ENTRANCE'|'BUS_STOP'|'PEDESTRIAN_CROSSING'|'FIRE_HYDRANT'|'SIDEWALK'|'TRAFFIC_FLOW_BLOCKING'|'PRIVATE_PROPERTY'|'OTHER';

interface PublicSpot {
  id: string; mediaId: string;
  latitude: number; longitude: number;
  addressText: string | null; description: string | null;
  manualLocationEdited: boolean;
  suitableVehicleTypes: SpotVehicleType[];
  parkingContext: ParkingContext;
  legalStatus: LegalStatus;
  violationReasons: string[];
  status: ParkingStatus;
  expiresAt: string | null;              // null while pending, then it drives the countdown (§10, 4)
  createdAt: string; updatedAt: string;
  viewerOwnsSpot: boolean | null;        // whether the caller owns the spot
  communityWarning: 'MAYBE_TAKEN'|'REPORTED_RISKY' | null;
  rejection: SpotRejection | null;       // only for a rejected spot
  endReason: string | null;              // 'WITHDRAWN_BY_OWNER' on an EXPIRED spot its owner took back; an open string
  parkingSessionId: string | null;       // only for the driver whose record claimed the spot
  claimUndoableUntil: string | null;     // ISO; until then cancelling that record re-opens the spot
}
interface SpotRejection {
  code: string; message: string | null; source: string;
  rejectedAt: string; rejectedBy: string | null;
  policyVersion: string | null; moderatorNote: string | null;
}
// the owner's view: these extras, without the three fields that only the public answer has
interface Spot extends Omit<PublicSpot, 'viewerOwnsSpot'|'parkingSessionId'|'claimUndoableUntil'> {
  ownerUserId: string; confidenceScore: number;
  verificationCount: number; filledReportCount: number;
}
interface CreateSpotRequest {
  mediaId: string; latitude: number; longitude: number;
  addressText?: string; description?: string; manualLocationEdited?: boolean;
  suitableVehicleTypes: SpotVehicleType[];
  parkingContext: ParkingContext;
  legalStatus: LegalStatus;
  violationReasons?: ViolationReason[];
}

interface UserStats { trustScore: number; trustBand: string; totalPoints: number; currentLevel: number }

interface SmartReturnSettings {
  enabled: boolean;
  homeLatitude: number | null; homeLongitude: number | null; homeLabel: string | null;
  defaultReturnTime: string | null; reminderLeadMinutes: number;
  lastPromptDate: string | null;
  todayStatus: 'UNKNOWN'|'LEFT_BY_CAR'|'RETURN_CHECK_IN_PROGRESS'|'NOT_BY_CAR'|'CANCELLED';
  todayExpectedReturnAt: string | null;
  // completed more than 60 min after the expected return, without a notification: too late to look for spots
  todayReturnCheckCompletedAt: string | null; todayNotificationSentAt: string | null;
  todayDate: string | null; // local day (YYYY-MM-DD) of today's answer or plan; null when not answered today
}

interface AppNotification {
  id: string;
  type: 'NEARBY_PARKING'|'LEVEL_UP'|'POINT_EARNED'|'WARNING'|'SYSTEM'|'SMART_RETURN_PROMPT'|'SMART_RETURN_AVAILABLE';
  channel: 'PUSH'|'EMAIL'|'IN_APP';
  title: string; body: string; metadata?: Record<string,string>;
  status: 'PENDING'|'SENT'|'FAILED'|'READ';
  createdAt: string; // when what it tells happened; the list's order and cursor
  readAt: string | null;
}

interface UnreadNotificationCountResponse {
  count: number; // every status but READ, all of them (the inbox answers page by page)
}

interface MarkAllNotificationsReadResponse {
  markedRead: number; // how many PATCH /notifications/me/read-all marked; 0 when all were read
}

interface GamificationAccessPolicy {
  userId: string; currentLevel: number; searchRadiusMeters: number; resultLimit: number;
  dailyViewLimit: number; verifiedSpotPriority: boolean; notificationPriority: boolean;
}
interface LeaderboardEntry { rank: number; userId: string; totalPoints: number; currentLevel: number; handle: string; isMe: boolean }
```

(Vehicle profile note: the user-service vehicle enum is `MOTORCYCLE|SMALL_CAR|SEDAN|SUV|VAN|TRUCK` — it is a different enum from the spot's `suitableVehicleTypes`.)

## 8. Ready-to-use standalone client (zero dependencies, fetch-based)

Works in Node 18+ and React Native. Uses the **token transport** (`X-Parkio-Client: mobile`), so the client itself holds and refreshes the session. Not for web pages, even on an allowed origin: the browser adds `Origin`, so `login` returns no `refreshToken`, the session ends with the access token (~15 min) and `logout` is refused. A web app uses the web transport (§3). Trade-off vs the cookie flow: the refresh token is held in client memory — acceptable for a prototype, not for a production app.

```ts
// parkio-api.ts — standalone client for the live Parkio API.
export const API_BASE = 'https://api.parkio.dev/api/v1';

export interface ApiErrorBody {
  code: string; message: string; traceId: string; timestamp: string;
  fieldErrors?: { field: string; message: string }[];
}
export class ParkioApiError extends Error {
  constructor(public status: number, public body: ApiErrorBody) { super(body.message); }
  get code() { return this.body.code; }
  get traceId() { return this.body.traceId; }
}

const uuid = () => globalThis.crypto?.randomUUID?.() ??
  `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}`;
// Exact paths: /auth/logout-all needs the access token, so its 401 refreshes like any other call.
const REFRESH_EXEMPT = ['/auth/login', '/auth/register', '/auth/refresh-token', '/auth/logout'];

export class ParkioClient {
  private accessToken: string | null = null;
  private refreshToken: string | null = null;
  private refreshing: Promise<void> | null = null;

  constructor(private base: string = API_BASE) {}

  // ---------- core ----------
  private async send<T>(method: string, path: string, opts: {
    body?: unknown; form?: FormData; credentials?: boolean; idemKey?: string; retried?: boolean;
  } = {}): Promise<T> {
    const headers: Record<string, string> = {
      'X-Correlation-Id': uuid(),
      'X-Parkio-Client': 'mobile',                       // token transport
    };
    if (this.accessToken) headers.Authorization = `Bearer ${this.accessToken}`;
    if (opts.idemKey) headers['Idempotency-Key'] = opts.idemKey;
    if (!opts.form && opts.body !== undefined) headers['Content-Type'] = 'application/json';

    const res = await fetch(this.base + path, {
      method, headers,
      body: opts.form ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined),
    });

    // A 401 INVALID_CREDENTIALS is a wrong password (appeal-session), not an ended token: a refresh cannot
    // help, and a resend would count the same password twice on the login throttle. Only the gateway's token
    // 401s (MISSING_TOKEN, INVALID_TOKEN, TOKEN_REVOKED) refresh. A wrong password on change-password or
    // account deletion is 400 CURRENT_PASSWORD_INCORRECT and never gets here.
    if (res.status === 401 && !opts.retried && !REFRESH_EXEMPT.includes(path)
        && (await res.clone().json().catch(() => null))?.code !== 'INVALID_CREDENTIALS') {
      await this.refresh();                              // single-flight
      return this.send(method, path, { ...opts, retried: true }); // same idemKey on retry
    }
    if (!res.ok) {
      let body: ApiErrorBody;
      try { body = await res.json(); }
      catch { body = { code: 'UNKNOWN_ERROR', message: res.statusText, traceId: '', timestamp: new Date().toISOString() }; }
      throw new ParkioApiError(res.status, body);
    }
    return res.status === 204 ? (undefined as T) : ((await res.json().catch(() => undefined)) as T);
  }

  private refresh(): Promise<void> {
    this.refreshing ??= (async () => {
      if (!this.refreshToken) throw new ParkioApiError(401,
        { code: 'MISSING_TOKEN', message: 'No refresh token.', traceId: '', timestamp: new Date().toISOString() });
      const res = await fetch(`${this.base}/auth/refresh-token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Correlation-Id': uuid(), 'X-Parkio-Client': 'mobile' },
        body: JSON.stringify({ refreshToken: this.refreshToken }),
      });
      if (!res.ok) {
        this.accessToken = this.refreshToken = null;     // session dead → re-login
        throw new ParkioApiError(res.status, await res.json().catch(() => ({
          code: 'INVALID_TOKEN', message: 'Refresh failed.', traceId: '', timestamp: new Date().toISOString() })));
      }
      this.storeAuth(await res.json());
    })().finally(() => { this.refreshing = null; });
    return this.refreshing;
  }

  private storeAuth(a: any) {
    this.accessToken = a.accessToken ?? null;
    if (a.refreshToken) this.refreshToken = a.refreshToken;
    return a;
  }
  get isAuthenticated() { return this.accessToken !== null; }

  // ---------- auth ----------
  register = (email: string, password: string, locale: 'tr' | 'en' = 'tr') =>
    this.send<any>('POST', '/auth/register', { body: { email, password, locale } }).then(a => this.storeAuth(a));
  login = (email: string, password: string) =>
    this.send<any>('POST', '/auth/login', { body: { email, password } }).then(a => this.storeAuth(a));
  me = () => this.send<any>('GET', '/auth/me');
  verifyEmail = (token: string) => this.send<any>('POST', '/auth/verify-email', { body: { token } });
  resendVerification = (email: string, locale: 'tr' | 'en' = 'tr') =>
    this.send<void>('POST', '/auth/resend-verification', { body: { email, locale } });
  forgotPassword = (email: string, locale: 'tr' | 'en' = 'tr') =>
    this.send<void>('POST', '/auth/forgot-password', { body: { email, locale } });
  resetPassword = (token: string, newPassword: string) =>
    this.send<void>('POST', '/auth/reset-password', { body: { token, newPassword } });
  changePassword = (currentPassword: string, newPassword: string) =>
    this.send<void>('POST', '/auth/change-password', { body: { currentPassword, newPassword } });
  logout = async () => {
    try { await this.send<void>('POST', '/auth/logout', { body: { refreshToken: this.refreshToken } }); }
    finally { this.accessToken = this.refreshToken = null; }
  };
  logoutAll = () => this.send<void>('POST', '/auth/logout-all');

  // ---------- parking ----------
  nearbySpots = (p: { lat: number; lng: number; radius?: number; limit?: number }) => {
    const q = new URLSearchParams({ lat: String(p.lat), lng: String(p.lng) });
    if (p.radius != null) q.set('radius', String(p.radius));
    if (p.limit != null) q.set('limit', String(p.limit));
    return this.send<any[]>('GET', `/parking/spots/nearby?${q}`);
  };
  getSpot = (spotId: string) => this.send<any>('GET', `/parking/spots/${spotId}`);
  getSpotPhotoUrl = (spotId: string) =>
    this.send<{ accessUrl: string; expiresAt: string }>('GET', `/parking/spots/${spotId}/media-access-url`);
  createSpot = (req: object) => this.send<any>('POST', '/parking/spots', { body: req, idemKey: uuid() });
  verifySpot = (spotId: string, result: 'AVAILABLE'|'FILLED'|'INVALID'|'ILLEGAL_OR_RISKY'|'WRONG_VEHICLE_SIZE') =>
    this.send<any>('POST', `/parking/spots/${spotId}/verify`, { body: { result }, idemKey: uuid() });
  claimSpot = (spotId: string) =>
    this.send<any>('POST', `/parking/spots/${spotId}/claim`, { body: null, idemKey: uuid() });
  mySpots = () => this.send<any[]>('GET', '/parking/my-spots');
  mySpot = (spotId: string) => this.send<any>('GET', `/parking/my-spots/${spotId}`);

  // ---------- media ----------
  /** file: File/Blob, or RN { uri, name, type } */
  uploadPhoto = (file: any) => {
    const form = new FormData();
    form.append('file', file);
    return this.send<{ mediaId: string; status: string }>('POST', '/media/upload', { form, idemKey: uuid() });
  };

  // ---------- users & smart return ----------
  myProfile = () => this.send<any>('GET', '/users/me');
  updateMyProfile = (b: { displayName?: string; phoneNumber?: string; city?: string }) =>
    this.send<any>('PATCH', '/users/me', { body: b });
  myStats = () => this.send<any>('GET', '/users/me/stats');
  myPreferences = () => this.send<any>('GET', '/users/me/preferences');
  updateMyPreferences = (b: object) => this.send<any>('PATCH', '/users/me/preferences', { body: b });
  myVehicle = () => this.send<any>('GET', '/users/me/vehicle');
  upsertMyVehicle = (b: { vehicleType?: string | null; plate?: string | null }) =>
    this.send<any>('PUT', '/users/me/vehicle', { body: b });
  publicProfile = (userId: string) => this.send<any>('GET', `/users/${userId}/public-profile`);
  smartReturn = () => this.send<any>('GET', '/users/me/smart-return');
  updateSmartReturnSettings = (b: object) => this.send<any>('PUT', '/users/me/smart-return/settings', { body: b });
  smartReturnLeftByCar = (expectedReturnAt: string) =>
    this.send<any>('POST', '/users/me/smart-return/today/left-by-car', { body: { expectedReturnAt } });
  smartReturnNotByCar = () => this.send<any>('POST', '/users/me/smart-return/today/not-by-car');
  smartReturnCancelToday = () => this.send<any>('POST', '/users/me/smart-return/today/cancel');

  // ---------- notifications ----------
  /** The 50 most recent, or the ones older than `after`, the last one shown. */
  myNotifications = (after?: { createdAt: string; id: string }) =>
    this.send<any[]>('GET', `/notifications/me${after ? `?${new URLSearchParams({ before: after.createdAt, beforeId: after.id })}` : ''}`);
  myUnreadNotificationCount = () => this.send<{ count: number }>('GET', '/notifications/me/unread-count');
  markNotificationRead = (id: string) => this.send<any>('PATCH', `/notifications/${id}/read`);
  markAllNotificationsRead = () => this.send<{ markedRead: number }>('PATCH', '/notifications/me/read-all');

  // ---------- gamification ----------
  myProgress = () => this.send<any>('GET', '/gamification/me/progress');
  myPoints = () => this.send<any>('GET', '/gamification/me/points');
  myLevel = () => this.send<any>('GET', '/gamification/me/level');
  myAccessPolicy = () => this.send<any>('GET', '/gamification/me/access-policy');
  levels = () => this.send<any[]>('GET', '/gamification/levels');
  leaderboard = (limit = 20) => this.send<any[]>('GET', `/gamification/leaderboard?limit=${limit}`);

  // ---------- geocoding ----------
  searchPlaces = (q: string, limit = 5) =>
    this.send<{ results: any[] }>('GET', `/geocoding/search?${new URLSearchParams({ q, limit: String(limit) })}`)
      .then(r => r.results);

  // ---------- moderation (user-facing) ----------
  report = (b: { targetType: 'PARKING_SPOT'|'USER'|'MEDIA'; targetId: string; reason: string; description?: string }) =>
    this.send<any>('POST', '/moderation/reports', { body: b });
  myReports = () => this.send<any[]>('GET', '/moderation/reports/me');
  appeal = (caseId: string, note?: string) => this.send<any>('POST', '/moderation/appeals', { body: { caseId, note } });

  // ---------- waitlist (public) ----------
  joinWaitlist = (email: string, city?: string, role?: 'driver'|'tester'|'partner') =>
    this.send<{ status: string }>('POST', '/waitlist', {
      body: { email, city, role, consentTimestamp: new Date().toISOString(), consent: true, consentTextVersion: 'waitlist-consent-v1', source: 'parkio.dev-landing' },
    });
}

// ---------------- usage ----------------
// const api = new ParkioClient();
// await api.login('you@example.com', 'YourPassword1!');
// const spots = await api.nearbySpots({ lat: 38.4192, lng: 27.1287, radius: 1500, limit: 10 }); // İzmir
// const { mediaId } = await api.uploadPhoto(file);
// const spot = await api.createSpot({
//   mediaId, latitude: 38.4192, longitude: 27.1287,
//   suitableVehicleTypes: ['ANY'], parkingContext: 'STREET_PARKING', legalStatus: 'LEGAL',
// });
// // spot.status === 'PENDING_VALIDATION' → poll api.mySpot(spot.id) until
// // ACTIVE / PENDING_REVIEW / REJECTED / REVIEW_FAILED
```

## 9. Pointing the EXISTING apps at the live API

- **Web** (`frontend/apps/web`): release builds use `VITE_API_BASE_URL=https://app.parkio.dev/api/v1`, the same API on the web app's own origin (`docs/operations/web-same-origin-api.md`). To run the app elsewhere against the live API, set `VITE_API_BASE_URL=https://api.parkio.dev/api/v1` (env or `.env`). Production builds fail fast if it's unset. Remember §2: the deployed CORS allow-list only admits `https://app.parkio.dev`. On a local dev server, a Vite proxy gets the public reads through (for example `/explore`, with `VITE_PUBLIC_EXPLORE_ENABLED=true`), but not sign-in:
  ```ts
  // vite.config.ts — local only, do not commit
  server: { proxy: { '/api': { target: 'https://api.parkio.dev', changeOrigin: true } } }
  // then VITE_API_BASE_URL=http://localhost:5173/api/v1 (the app does not start with a relative /api/v1)
  ```
  The proxy passes the browser's `Origin: http://localhost:5173` on, so the gateway answers `403` to every POST, PUT, PATCH and DELETE, sign-in and token refresh included. To work signed in, run the backend locally: its gateway allows `http://localhost:5173` with the `dev` profile and in the Compose stack, and `VITE_API_BASE_URL` defaults to `http://localhost:8080/api/v1`.
- **Mobile** (`frontend/apps/mobile-v2`): `EXPO_PUBLIC_API_BASE_URL=https://api.parkio.dev/api/v1` — this is already the production value in `eas.json`, and the release-artifact check asserts exactly this URL. Native apps have no CORS constraint.

## 10. Practical integration notes

1. **No public demo account exists.** To get data flowing you must register a real account and complete email verification — which depends on the deployed email provider actually sending. If verification mail doesn't arrive in the hosted env, that's an operator/provider configuration issue (an administrator can send the mail again, `POST /admin/users/{id}/resend-verification`; nobody can verify an address for its owner).
2. **A fresh account starts at Level 1:** that limits nothing on the server. No service applies the radius, result and daily view limits of a level; nearby search answers every level the same way. Both apps search the same distance at every level.
3. **The İzmir default center** (`lat 38.4192, lng 27.1287`) is where beta spots will cluster; searching elsewhere will legitimately return empty.
4. **Spot creation is asynchronous:** `POST /parking/spots` returns `PENDING_VALIDATION`; the photo check (`PARKIO_AI_VISION_PROVIDER`: `claude`, `gemini`, or `heuristic`, which sends every photo to a person) flips it to `ACTIVE` / `PENDING_REVIEW` / `REJECTED` seconds later. Poll `GET /parking/my-spots/{id}` and design for every outcome, including the terminal `REVIEW_FAILED` (moderation never reached a verdict within its deadline, retries were exhausted, or the approval arrived after `maxPublishableAge` — show a retry/failure message, never an indefinite "pending").
   **`expiresAt` is null while pending and is only a countdown once the spot is published.** Do not render a remaining-time value for `PENDING_VALIDATION` / `PENDING_REVIEW` or a null `expiresAt`. On a still-fresh approval the spot receives its full advertised window measured from the approval instant. Approvals past `max-publishable-age` (default 30m from creation) become `REVIEW_FAILED` rather than publishing a stale availability report.
   **Compatibility note:** `REVIEW_FAILED` is a new public enum value. Clients that deserialize `status` with a closed enum will need an update (or a tolerant fallback). First-party web/mobile clients and Zod contracts include it; external strict clients should treat unknown statuses as non-discoverable.
5. **Photos expire:** `accessUrl` from `media-access-url` is short-lived (~5 min). Re-request instead of caching; non-owners can fetch it only while the spot is publicly visible.
6. **Idempotency:** generate one `Idempotency-Key` per logical attempt of create/verify/claim/upload and REUSE it on retries of that same attempt (the §8 client does this on its internal 401-retry; do the same for your own network-failure retries).
7. **Show `traceId`** from error bodies (and `x-correlation-id`) in error UI — it's how the operator debugs reports.
8. **Respect the rate tiers** (§4): debounce geocoding typeahead ≥300 ms, throttle media upload retries, and back off on 429.
9. **Locale:** pass `locale: 'tr' | 'en'` on register/resend/forgot so emails arrive in the right language; set `preferredLocale` in preferences for notification language. There is no `Accept-Language` mechanism.
10. **Never send `legalStatus: 'ILLEGAL_OR_RISKY'`** on create — the API rejects it (422); that value only appears via community verification results.
