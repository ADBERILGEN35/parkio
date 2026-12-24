# Parkio Frontend

pnpm monorepo for the Parkio web client. Sibling to `services/`, `docs/`, `docker/`, and `infra/` — **never** place frontend code under `services/`.

## Structure

```
frontend/
  apps/web/          Vite + React application
  packages/
    api-client/      Axios client (gateway-only)
    types/           Shared TypeScript types
    validation/      Zod schemas
    ui/              Minimal shared components
    config/          Shared TS + ESLint config
  docs/
```

## Frontend data architecture (WP-04)

Web server state is owned by a single runtime `QueryClient`, canonical key
factories in `apps/web/src/data/keys.ts`, injected `useParkioSdk()`, and
`SessionQueryCacheSync` for logout/user-switch cache isolation. See
`architecture/sprint-2.4/WP-04-FRONTEND-DATA-ARCHITECTURE.md`. Product pages
below that mention query keys should be read as describing those canonical
factories (for example `gamificationKeys.level()` rather than ad hoc arrays).

## Core parking flows (WP-05)

Parking lifecycle mutations (verify/claim/create/report/Smart Return) and cache
sync helpers live under `apps/web/src/data/`. See
`architecture/sprint-2.5/WP-05-CORE-PARKING-FLOWS.md`. WP-03 routing and WP-04
data ownership stay frozen.

## Production hardening (WP-06)

AbortSignal forwarding, cancel/timeout/network error mapping, and cancel-safe
Query retries are documented in
`architecture/sprint-3/WP-06-PRODUCTION-HARDENING.md`. WP-03/WP-04/WP-05 stay
frozen.

## Mobile foundation (WP-07)

Canonical Mobile app is `apps/mobile-v2` (legacy `apps/mobile` is not the
production target). Composition, SecureStore session, QueryClient/keys,
signal forwarding, and core-flow wiring are documented in
`architecture/sprint-3/WP-07-MOBILE.md`.

## Prerequisites

- Node.js 24.15 or newer; `.node-version` in the repository root names the version of CI
- pnpm 11.18.0 via Corepack (`corepack enable` recommended; `corepack pnpm -v`
  should print `11.18.0`)
- Parkio backend running locally (gateway on port **8080**)

## Install

```bash
cd frontend
corepack pnpm install
```

Copy the web app env template:

```bash
cp apps/web/.env.example apps/web/.env
```

## Development

```bash
pnpm dev
```

Opens the web app at [http://localhost:5173](http://localhost:5173).

## Build & quality

```bash
pnpm build       # all packages + production web bundle
pnpm typecheck   # TypeScript across the workspace
pnpm lint        # ESLint across packages that define it
pnpm test        # Vitest across packages that define it
```

`vite build` writes a Brotli copy (`*.br`, highest level) beside each script, stylesheet and SVG in
`dist/assets/` (`apps/web/vite-plugins/brotliAssets.ts`). The web image's nginx has no Brotli module,
so `apps/web/nginx.conf` sends the copy to a browser that accepts Brotli and the file itself to any other.

## Supported browsers

The web app supports **Chromium 93, Safari 15.4 and Firefox 114** and newer (Chrome, Edge,
Samsung Internet and other Chromium browsers by their Chromium version; Safari on iOS and iPadOS
by its Safari version).

- MapLibre 6 draws with WebGL 2 and uses `Object.hasOwn`: Chromium 93, Safari 15.4, Firefox 92.
- The map's worker is a module worker that imports the code it shares with the map library
  (`apps/web/vite-plugins/mapWorker.ts`): Chromium 80, Safari 15, Firefox 114.

Browsers below that floor are not supported. Two cases are checked, because MapLibre would leave
its map empty there without a word:

- a browser that cannot start a module worker, such as Firefox 92 to 113;
- a browser that gives the map no WebGL 2 context, such as a supported browser with WebGL turned off
  or a GPU that it refuses.

Each map first asks (`mapUnsupportedReason` in `apps/web/src/components/map/maplibreSetup.ts`). Such
a browser is told that the map could not load: the Map and Explore pages keep their lists and the
locate button, and a spot's map and the location picker show their own box with a retry. Chromium 80
to 92 and Safari 15 to 15.3, without `Object.hasOwn`, are not checked.

The built map is checked in Chromium, Firefox and WebKit by
`.github/workflows/web-map-engines.yml` (`pnpm --filter @parkio/web e2e:map-engines` after a
production build; see `apps/web/playwright.map-engines.config.ts`). Firefox runs there under a
virtual display with software WebGL. Where it still gives no WebGL 2 on the runner, which has no GPU,
the run checks its "could not load" notice and that its module worker check said yes, and says that
Firefox's drawing, worker and tiles are not proven: without a map nothing starts the worker.

## Design system

The visual foundation implements the **Parkio V2** tokens documented in
[`DESIGN_SYSTEM.md`](./DESIGN_SYSTEM.md) (extracted from the Stitch mockups).

- **V2 tokens are canonical** (Electric Blue primary `#0050cb`, emerald
  secondary/success, amber tertiary/warning, M3-style surface scale). The
  Stitch "Parkio v1" auth-screen tokens (indigo secondary, h1–h4 type scale)
  are **deprecated and no longer used** — the auth screens now render with V2
  primitives; do not reintroduce v1 values.
- **Tailwind CSS** is set up in `apps/web` (`tailwind.config.js` mirrors
  DESIGN_SYSTEM.md §3). Colors resolve through CSS variables defined in
  `apps/web/src/styles/index.css` (RGB triplets, so alpha modifiers like
  `bg-secondary/10` work). Variable naming is dark-mode-ready (`darkMode:
  'class'`), but no dark screens exist yet.
- **UI primitives live in `packages/ui`** (`@parkio/ui`): `Button`, `Input`,
  `Card`, `Surface`, `PageShell`, `SectionHeader`, `Icon`, `IconButton`,
  `Badge`, `SoftBadge`, `StatusBadge`, `MetricCard`, `EmptyState`,
  `LoadingState`, `ErrorMessage`, plus the `cn` class helper. They emit
  Tailwind classes; the app's Tailwind `content` globs include
  `packages/ui/src` so the classes are generated.
- **Status visuals are centralized** in `packages/ui/src/status.ts`:
  `getSpotStatusVisual()` maps `ACTIVE`/`VERIFIED`/`SUSPICIOUS`/`FILLED`/
  `EXPIRED`/`REJECTED` to label/icon/classes (soft-badge recipe), and
  `trustFreshnessFromMinutes()` / `getTrustFreshnessVisual()` bucket
  verification age (fresh 0–10 min, recent 10–30, aging 30–60, stale 1 h+).
  These return labels/classes only — no backend coupling.
- **Icons** are Material Symbols Outlined (variable font, loaded in
  `index.html` together with Inter). Use the `Icon` component (decorative by
  default).
- The legacy `colors`/`spacing`/`radius` exports from `@parkio/ui` are
  **deprecated** and no longer referenced by any page; they remain exported only
  for backwards compatibility. All app pages use Tailwind classes — new code
  should too.

### Design-system coverage

Every authenticated and public route now uses the V2 design system end to end —
there is no remaining "legacy inline-styled" page:

- **Auth:** `/login`, `/register` (branded centered card, `Surface` + `Input` +
  `Button` + `ErrorMessage`, `traceId` preserved) and the **Account suspended**
  screen.
- **Core:** Map, Spot detail, Upload/Create, Profile/Impact Hub.
- **Engagement:** Notifications, Gamification, Leaderboard.
- **Lists:** My spots (`StatusBadge` + `SoftBadge` + `EmptyState`), My reports
  (cards + appeal form + `EmptyState`).
- **Staff:** Moderation, Analytics.
- **Shell:** `AppNav` collapses to a hamburger/overflow menu below `md`
  (keyboard-accessible toggle, role-gated links and the unread badge preserved).

### Reduced motion (accessibility)

The UI honors the OS **"reduce motion"** preference:

- A global fallback in `apps/web/src/styles/index.css`
  (`@media (prefers-reduced-motion: reduce)`) drops transition/animation
  durations to near-zero, stops looping effects (`pulse-glow`, `float`,
  slide/fade-in) and the skeleton shimmer. The loading spinner
  is intentionally preserved (at a calmer speed) so it still reads as busy.
- Button/IconButton press-scale uses Tailwind `motion-safe:` so it only animates
  for users who haven't opted out.
- Users **without** the preference keep the normal motion design unchanged.

## Tests

Stack: **Vitest** + **React Testing Library** + `@testing-library/user-event` +
`@testing-library/jest-dom` + **MSW** for unit/component tests (gateway responses are
mocked at the network layer — tests never hit a real backend), plus mocked
**Playwright** browser critical-flow tests (see [E2E coverage](#e2e-coverage)).

### Installing test dependencies (Windows pnpm only)

The `node_modules` tree is installed by **Windows** pnpm; never run
`pnpm install`/`pnpm add` from WSL (store mismatch — `ERR_PNPM_UNEXPECTED_STORE`).
The test dependencies are already declared in the relevant `package.json` files,
so from a **Windows** shell in `frontend/` simply run:

```powershell
pnpm install
```

Prefer the project-pinned pnpm through Corepack:

```powershell
corepack pnpm install --frozen-lockfile
```

A global pnpm install different from the project pin can leave a mismatched Windows `node_modules` layout for
optional native packages. Symptoms include Jest failing before tests execute with
`string-length` / `charRegex is not a function`, Vitest/Rollup failing to load
`@rollup/rollup-win32-x64-msvc`, or ESLint failing to load the `unrs-resolver`
native binding. The recovery is:

```powershell
cd frontend
$env:CI = 'true'
corepack pnpm install --frozen-lockfile
```

This recreates `node_modules` and installs the platform-specific optional
dependencies already recorded in `pnpm-lock.yaml`; no lockfile deletion or package
upgrade is required.

### Running

```bash
pnpm test                                  # whole workspace (root)
pnpm --filter @parkio/api-client test      # one package
pnpm --filter @parkio/web test:watch       # watch mode
```

### E2E coverage

**Playwright** tests (`apps/web/e2e/smoke.spec.ts`) exercise critical flows in a
real browser with deterministic network mocks:

- Auth: register → check email → verify email → login.
- Auth: forgot password → reset password → login with the new password.
- Parking: upload image → create spot → success redirect.
- Map: search overlay → advanced coordinates → nearby results sheet.
- Map: focused WEB-MUNI flag-default smoke specs, including URL-state canonicalization / no-leak behavior.
- Parking: open spot details → claim spot.
- Parking: verify spot and report spot.
- Moderation: moderator login → open queue → assign/review/resolve a case.

- **The backend is fully mocked** with Playwright `page.route` — no real services
  are contacted. `VITE_API_BASE_URL` is pointed at the dev-server origin so calls
  stay same-origin; map tiles and web fonts are aborted to keep the run offline
  and deterministic.
- It runs against the Vite **dev server** (started automatically by Playwright's
  `webServer`) across desktop Chromium and three phone sizes (360 px, iPhone 14
  and Pixel 8). Specs that need a server of their own (marketing site, service
  worker upgrade, Y04A analytics, WEB-MUNI-09 with municipal discovery on) are
  excluded there and run from their own configs.
- It is **not** part of `pnpm test`. Vitest is scoped to `src/**`, so it never
  picks up the `.spec.ts` in `e2e/`.
- Frontend CI runs every mocked spec in `e2e/`, each suite as its own step of
  the *Browser regression (e2e, …)* job. The job has three parts that run side by
  side: `desktop` (`e2e:regression:desktop`, `e2e:muni09:desktop`,
  `e2e:map-unavailable`, `e2e:y04a`), `360px` (`e2e:regression:360`,
  `e2e:muni09:360`) and `acceptance` (marketing site, accessibility, routing,
  profile ownership, CX-F11, service-worker upgrade, auth link language).
  Skipped, flaky or missing tests fail most suites
  (`scripts/assert-playwright-report.mjs`), and a failing part uploads
  `test-results/`. A pull request that changes only phone app files skips the job.

Run it explicitly (one-time browser install on a fresh machine):

```bash
pnpm exec playwright install chromium      # once, in apps/web (or via --filter)
pnpm e2e                                    # headless smoke run (root)
pnpm e2e:ui                                 # interactive UI mode (debugging)
```

### Real-stack E2E

Q5 adds a separate Playwright config and project for validating a real Parkio
environment. It does **not** replace the mocked smoke suite above.

- Config: `apps/web/playwright.real.config.ts`
- Project: `real-e2e`
- Specs: `apps/web/e2e-real/*.real.spec.ts`
- Command: `pnpm e2e:real`
- Gate: all real tests are skipped unless `PARKIO_REAL_E2E=true`.
- Reporting: HTML report in `apps/web/playwright-report/real-e2e`, screenshots,
  videos and `trace.zip` retained on failure under `apps/web/test-results`.

#### Seeding test accounts

Most real-stack scenarios need ACTIVE, email-verified accounts with specific roles.
Production exposes no API to verify an email or elevate a role, so
[`scripts/seed-real-e2e.sh`](../scripts/seed-real-e2e.sh) does that setup directly in the
database (auth owns credentials/roles/verification, user owns the profile) via
`docker exec psql`. It is **idempotent**: re-running never duplicates a user or role,
always ensures `email_verified=TRUE` + `status=ACTIVE`, and sets the exact role set
(`USER`, `USER+MODERATOR`, `USER+ADMIN`). The password is set on first creation and
changed on re-run only with `--update-passwords`.

Security: passwords are never printed and never passed on a command line — the value is
read inside psql via `\getenv` from the container's inherited environment, and BCrypt
hashing happens in-DB (pgcrypto `gen_salt('bf', 10)`, matching Spring's encoder). There is
**no** seed HTTP endpoint; the script needs shell access to the box that already controls
the data plane, so it adds no new attack surface. Use dedicated test emails (default
domain `real-e2e.parkio.local`) — pointing the vars at a real account overwrites it.

```bash
# Local Docker (from repo root, with the stack already up):
export PARKIO_REAL_USER_EMAIL=user@real-e2e.parkio.local
export PARKIO_REAL_USER_PASSWORD='<unique-password-from-your-secret-store>'
export PARKIO_REAL_MODERATOR_EMAIL=moderator@real-e2e.parkio.local
export PARKIO_REAL_MODERATOR_PASSWORD='<unique-password-from-your-secret-store>'
export PARKIO_REAL_ADMIN_EMAIL=admin@real-e2e.parkio.local
export PARKIO_REAL_ADMIN_PASSWORD='<unique-password-from-your-secret-store>'
PARKIO_ENV_FILE=docker/.env ./scripts/seed-real-e2e.sh            # --target local (default)

# Hosted-beta: SSH to the VPS first, then run there (containers are not published):
#   ssh deploy@beta-host && cd /opt/parkio
#   export PARKIO_REAL_USER_EMAIL=... PARKIO_REAL_USER_PASSWORD=...
#   PARKIO_ENV_FILE=docker/.env ./scripts/seed-real-e2e.sh --target hosted-beta
```

After a role change, sign out/in (or wait for the 15-minute access-token expiry) so the
new roles are minted into a fresh JWT.

Local Docker/localhost example:

```bash
# Terminal 1: backend stack (from repo root, requires Docker/WSL integration)
docker compose -f docker/docker-compose.yml -f docker/docker-compose.apps.yml up -d --build

# Terminal 2: seed the accounts (see "Seeding test accounts" above), then run the suite —
# Playwright starts Vite itself against the real gateway:
cd frontend
PARKIO_REAL_E2E=true \
PARKIO_REAL_E2E_START_WEB=true \
PARKIO_REAL_BASE_URL=http://localhost:5173 \
PARKIO_REAL_API_BASE_URL=http://localhost:8080/api/v1 \
PARKIO_REAL_USER_EMAIL=user@real-e2e.parkio.local \
PARKIO_REAL_USER_PASSWORD='<unique-password-from-your-secret-store>' \
PARKIO_REAL_MODERATOR_EMAIL=moderator@real-e2e.parkio.local \
PARKIO_REAL_MODERATOR_PASSWORD='<unique-password-from-your-secret-store>' \
PARKIO_REAL_ADMIN_EMAIL=admin@real-e2e.parkio.local \
PARKIO_REAL_ADMIN_PASSWORD='<unique-password-from-your-secret-store>' \
pnpm e2e:real
```

After a run, optionally remove the generated data (spots/media/reports/notifications),
scoped strictly to the seeded accounts and the test address marker:

```bash
# from repo root; add --accounts to also drop the seeded users, --dry-run to preview
PARKIO_ENV_FILE=docker/.env \
PARKIO_REAL_USER_EMAIL=user@real-e2e.parkio.local \
PARKIO_REAL_MODERATOR_EMAIL=moderator@real-e2e.parkio.local \
PARKIO_REAL_ADMIN_EMAIL=admin@real-e2e.parkio.local \
./scripts/cleanup-real-e2e.sh
```

Hosted-beta example:

```bash
cd frontend
PARKIO_REAL_E2E=true \
PARKIO_REAL_BASE_URL=https://app.example.com \
PARKIO_REAL_API_BASE_URL=https://api.example.com/api/v1 \
PARKIO_REAL_USER_EMAIL=user@example.com \
PARKIO_REAL_USER_PASSWORD='<unique-password-from-your-secret-store>' \
PARKIO_REAL_MODERATOR_EMAIL=moderator@example.com \
PARKIO_REAL_MODERATOR_PASSWORD='<unique-password-from-your-secret-store>' \
PARKIO_REAL_ADMIN_EMAIL=admin@example.com \
PARKIO_REAL_ADMIN_PASSWORD='<unique-password-from-your-secret-store>' \
pnpm e2e:real
```

Environment variables:

| Variable | Required | Purpose |
| --- | --- | --- |
| `PARKIO_REAL_E2E=true` | yes | Enables the real-stack suite. Without it, tests skip. |
| `PARKIO_REAL_BASE_URL` | local default | Frontend URL under test. Defaults to `http://localhost:5173` to match the gateway's local CORS allow-list. |
| `PARKIO_REAL_API_BASE_URL` | local default | Gateway API base. Defaults to `http://localhost:8080/api/v1`. |
| `PARKIO_REAL_E2E_START_WEB=true` | local only | Lets Playwright start Vite with `VITE_API_BASE_URL` pointed at the real gateway. |
| `PARKIO_REAL_USER_EMAIL/PASSWORD` | for auth/upload/map | ACTIVE USER account used for login, refresh, logout-all, upload and map validation. |
| `PARKIO_REAL_MODERATOR_EMAIL/PASSWORD` | optional | Enables moderation queue access validation. |
| `PARKIO_REAL_ADMIN_EMAIL/PASSWORD` | optional | Enables admin-only analytics validation. |
| `PARKIO_REAL_E2E_VERIFICATION_TOKEN` | optional | Enables the real `/verify-email` UI assertion when a raw dev/test token is available. |
| `PARKIO_REAL_REFRESH_COOKIE_NAME` | optional | Override refresh cookie name; defaults to `parkio_refresh`. |
| `PARKIO_REAL_E2E_EMAIL_DOMAIN` | optional | Email domain for register/seed test accounts; defaults to `real-e2e.parkio.local`. |

The `PARKIO_REAL_USER/MODERATOR/ADMIN_EMAIL` + `..._PASSWORD` pairs are consumed by both
the suite (to log in) and `scripts/seed-real-e2e.sh` (to create the accounts), so the same
exported values seed and then test. The MODERATOR/ADMIN tests skip when their credentials
are absent, but a present-but-invalid credential fails the run rather than skipping.

Real-stack scenarios currently cover:

- Gateway public JWKS route.
- Anonymous protected-route redirect.
- Register → `/check-email` against the real gateway.
- Optional email verification when a real token is supplied. Production/hosted beta
  should not expose raw tokens; local dev can enable auth-service token logging.
- Login, HttpOnly refresh cookie, no legacy localStorage tokens, refresh bootstrap
  after reload, per-device logout and logout-all stale-session behavior.
- Real image upload, malware-scan success path (`/media/upload` returns `READY`),
  spot creation, map nearby search for that real spot, marker selection and detail
  navigation.
- USER denied from moderator UI; optional MODERATOR and ADMIN seeded-account checks.

Troubleshooting:

- If every test is skipped, `PARKIO_REAL_E2E` is not `true`.
- Use `http://localhost:5173` for local real-stack runs. The gateway's local
  credentials CORS allow-list expects that origin; `127.0.0.1:5173` is a
  different browser origin.
- If auth tests skip, provide `PARKIO_REAL_USER_EMAIL/PASSWORD` for an ACTIVE user — run
  `scripts/seed-real-e2e.sh` to create one (see "Seeding test accounts").
- If login fails for a provided account, the account is likely not ACTIVE/verified or the
  password drifted; re-run the seed with `--update-passwords`.
- If verification skips, provide a real `PARKIO_REAL_E2E_VERIFICATION_TOKEN`; this is
  intentionally not discoverable from the browser in production. (Seeded accounts are
  pre-verified, so this test is only about exercising the `/verify-email` UI.)
- If upload fails with scanner errors, check `media-service` and `clamav` health.
- If map returns no results, the upload scenario must pass first; the map test uses
  the spot it just created rather than seeded/fake map data.
- If moderator/admin tests skip, set `PARKIO_REAL_MODERATOR_EMAIL/PASSWORD` and
  `PARKIO_REAL_ADMIN_EMAIL/PASSWORD` and run the seed script, then log out/in so new JWT
  roles are minted.
- If the seed script errors on `CREATE EXTENSION pgcrypto`, the DB role lacks superuser;
  on the official `postgres` image `POSTGRES_USER` is a superuser, so check you are
  pointing at the `parkio-postgres-auth` container.

### What is covered

| Area | Files | Focus |
|------|-------|-------|
| `packages/api-client` | `src/*.test.ts` | Authorization/`X-Correlation-Id` interceptors, 401 → single shared refresh → retry → hard logout, refresh-exempt auth paths, no refresh or resend for `401 INVALID_CREDENTIALS`, `toParkioError` mapping (401/403/`ACCOUNT_NOT_ACTIVE`/429/503/unknown), `Idempotency-Key` on create/verify/claim/upload |
| `packages/validation` | `src/*.test.ts` | login/register, nearby-search boundaries (lat ±90, lng ±180, radius ≤ 50 000, limit 1–50), media type/size limits, create-spot vehicle/violation rules, profile/preferences/vehicle constraints |
| `apps/web` | `src/**/*.test.tsx` | Login success (session + redirect) and 401 (friendly message + traceId), manifest-driven `RoutePolicyBoundary` lifecycle/role policy, route title/focus management, Sonner toast helpers/dedupe, jest-axe checks for login/register/map shell, PWA manifest/service-worker cache policy, offline banner, 404 CTA routing, notifications list/empty/mark-as-read cache update, spot detail 404 / 409 `ALREADY_VERIFIED` / claim success, upload validation/media-reuse/create, profile stats + section-tab switching + vehicle empty/current + profile/preferences save + logout, gamification "Your Impact" header + level hero + recent activity/benefits + activity empty state + roadmap current-level highlight, leaderboard podium + public-profile enrichment/fallback + your-standing highlight + not-in-top-N + show-more + empty, moderation case queue/detail-assign/appeal-resolve controls, analytics overview KPIs + daily empty state + own-id-only 403 message, register extended-form validation (display name / password match / terms) + sends only email+password + captured name/phone PATCHed after provisioning + profile-save failure is non-fatal, register success → preparing → /map and register → preparing (not suspended), post-register provisioning grace (retry on `ACCOUNT_NOT_ACTIVE`, timeout → retry/sign-out) + store guard (suspended only outside the grace window), my-spots empty/list, reports list + appeal form, AppNav mobile menu toggle + role-gated links |
| `apps/web` (E2E) | `e2e/smoke.spec.ts`, `e2e/wp03-routing.spec.ts` | Frontend-controlled Playwright coverage for critical product flows and the canonical WP-03 runtime/router/policy composition. The focused WP-03 Chromium suite is the required CI routing gate; no backend or seeded account is used. |

Notes:

- Vitest and Playwright strip types without checking them, so `typecheck`
  checks the tests too:
  - In `apps/web`, `typecheck` (`tsc -b --noEmit`) builds every referenced
    config. `tsconfig.test.json` covers the unit tests (`src/**/*.test.*`),
    `apps/web/src/test/` and `vitest.config.ts`, and `tsconfig.e2e.json` the
    Playwright specs, suites and configs. `build` checks only
    `tsconfig.app.json` and `tsconfig.node.json`, so it stays green even before
    the test dependencies are installed.
  - In `packages/api-client`, `packages/validation`, `packages/geo` and
    `packages/product-analytics`, `typecheck` runs `tsc --noEmit` twice: on
    `tsconfig.json`, which covers the source only, and on `tsconfig.test.json`,
    which adds the unit tests (`src/**/*.test.ts`) with the same compiler
    options. `api-client`'s `build` runs its `typecheck`, so it checks the tests
    too; the other packages' `build` checks the source only.
- Tests are behavior-focused: MSW fakes the gateway contract; backend business
  rules are not re-implemented in tests.

## Environment variables

| Variable | Default | Description |
|----------|---------|-------------|
| `VITE_APP_ENV` | derived from Vite mode | `development`, `test`, `hosted-beta`, `invite-production`, or `production`. `hosted-beta`, `invite-production`, and `production` are production-like and fail loudly on missing required config. |
| `VITE_API_BASE_URL` | `http://localhost:8080/api/v1` in dev/test only | **Gateway-only** API base. Required in `hosted-beta`/`invite-production`/`production`; never point at service ports (8081–8089). |
| `VITE_FRONTEND_ERROR_REPORTING` | `disabled` | Client-side reporting adapter. `disabled` is a safe no-op; `console` logs sanitized diagnostics for hosted debugging until a provider adapter is added. |
| `VITE_SMART_RETURN_ENABLED` | `true` in dev/test, `false` in hosted-beta/invite-production/production unless set | Build-time Smart Return UI gate. Set to `true` only for the controlled beta cohort. |

Set in `apps/web/.env` (not committed).

`apps/web/src/config/env.ts` is the single source of truth for browser build-time
configuration. Production-like builds must not silently fall back to localhost.

## Gateway-only rule

All HTTP calls go through the **gateway** (`VITE_API_BASE_URL`). The gateway validates JWTs, enforces account status, applies rate limits, and stamps internal headers. Direct service URLs are for local debugging and OpenAPI browsing only — see `docs/architecture/openapi.md`.

## CORS

The browser dev origin must be allowed by the gateway. Local docker-apps defaults to:

```
PARKIO_CORS_ALLOWED_ORIGINS=http://localhost:5173
```

If CORS errors appear, confirm this value is set in `docker/.env` and restart the gateway.

## Authentication & refresh

All auth calls go through the gateway (`VITE_API_BASE_URL`, **required** — defaults to
`http://localhost:8080/api/v1`): `POST /auth/register`, `POST /auth/login`,
`POST /auth/verify-email`, `POST /auth/resend-verification`,
`POST /auth/forgot-password`, `POST /auth/reset-password`,
`POST /auth/change-password`, `POST /auth/refresh-token`, `POST /auth/logout`,
`POST /auth/logout-all`, `GET /auth/me`.

### Auth flow

- Login for verified accounts returns `accessToken` + expiry timestamps + `user`
  (`id`, `email`, `roles`, `status`). The refresh token is set by auth-service as
  an HttpOnly `Secure` `SameSite=Strict` cookie and is not exposed to JavaScript.
- Registration creates a `PENDING_VERIFICATION` account and returns the same
  response envelope with `null` token fields. It does not authenticate the SPA or
  set a refresh cookie. The user lands on `/check-email` and signs in only after
  email verification succeeds.
- The SPA keeps the access token in memory only via `MemoryOnlyTokenStorage`.
  No access or refresh token is persisted in `localStorage`; `clearSession()` also
  removes legacy `parkio.accessToken` / `parkio.refreshToken` keys from older builds.
- The API client attaches `Authorization: Bearer <accessToken>` and a fresh `X-Correlation-Id` per request.
- **Refresh is single-flight.** A shared coordinator (`refreshSession` in
  `@parkio/api-client`) ensures only one `POST /auth/refresh-token` is in flight at
  a time; all callers — `AuthBootstrap`, the API client's 401 retry interceptor, and
  any manual refresh — await the same promise, then it is cleared once settled. This
  is essential because refresh tokens are rotated and reuse-detected server-side:
  replaying the same rotated cookie (e.g. React StrictMode invoking the bootstrap
  effect twice, two tabs, a bootstrap racing a 401, or network retries) would revoke
  the whole token family. Do not bypass the coordinator by calling `authApi.refresh()`
  directly.
- A logout (or session clear) that happens while a refresh is in flight will **not**
  be resurrected by the refresh's late success — the store tracks a `sessionEpoch`
  that the handler re-checks before applying a restored session.
- Cookie-backed auth calls use browser credentials (`withCredentials: true`). CORS
  must allow credentials only for the trusted frontend origin; wildcard origins are
  invalid for this flow.
- Bootstrap is route-policy selected (`AuthBootstrap` + manifest `bootstrap`):
  **protected-await** entry (authenticated surfaces) calls
  `POST /auth/refresh-token` with the HttpOnly cookie **through the single-flight
  coordinator**. Success restores access-token memory state and the user profile;
  failure clears local auth state. While that protected-entry refresh is pending,
  the manifest-driven `RoutePolicyBoundary` shows the shared route fallback
  instead of redirecting, so a session being restored from the cookie does not
  flash `/login`. **public-immediate** initial routes (login, register, legal,
  and other public auth surfaces) settle without that protected-entry refresh;
  they do not require every app start to call refresh. **public-restore** initial
  routes (public Explore and the not-found page, which offer sign-in or the way
  into the app) restore the same way, through the same coordinator, but render at
  once and never redirect (#811). While that restore runs they offer neither
  sign-in nor the app (`usePublicAuthState`); if it finds no session, or waits for
  the server after a transient failure, they offer sign-in. Unlike a protected
  entry, which retries a transient failure until the server answers, a
  public-restore entry retries three times (after 2, 4 and 8 s) and then settles
  signed out, so open anonymous tabs do not spend the shared per-IP auth budget
  during an outage. A sign-in gate opened during the restore closes when the
  session comes back.
- Logout calls `POST /auth/logout` with the HttpOnly refresh cookie, then **always**
  clears local auth state — even if the backend call fails — and lands on `/login`.
- **Multi-tab:** single-flight refresh is **per-tab** (it cannot stop a second tab
  from presenting the cookie). Logout is coordinated across tabs via a
  `BroadcastChannel` (`parkio.auth`): signing out in one tab clears the in-memory
  session in the others. Only a "logged out" signal crosses tabs — never an access
  or refresh token. Tabs still refresh independently; rapid simultaneous refreshes
  in *different* tabs remain a (rare) possibility the backend rotation tolerates per
  request.
- Profile includes **Sign out of all devices**, which calls `POST /auth/logout-all`
  after confirmation, clears local auth state, and lands on `/login`.
- Roles/status come from the backend `user` object only; the JWT is never decoded client-side.
- **Real-stack E2E:** the `e2e-real` suite (`PARKIO_REAL_E2E=true pnpm e2e:real`) exercises
  this flow against live services, including post-reload refresh bootstrap. With
  single-flight in place, the bootstrap reload no longer trips backend refresh-token
  reuse detection, the refresh cookie stays HttpOnly, and no access/refresh token
  appears in `localStorage`.
- Registration shows live password guidance that mirrors auth-service policy:
  12+ characters, lowercase, uppercase, digit and not an obvious common password.
  Login failures and account lockouts use the same generic invalid-credentials
  copy; the frontend does not expose lock state details. Login for an unverified
  account shows the friendly `Please verify your email before signing in.` copy
  and still does not store any token.
- When the visitor will land on the map, its files are fetched ahead once the sign-in form is there
  and the browser is idle (`pages/auth/useMapFilesAhead.ts`), unless the browser reports data saving.
  Files only: no code of the map runs and nothing asks for a list before the sign-in.

### Account recovery and password changes

- `/forgot-password` posts the email to `POST /auth/forgot-password` and always
  shows the same success copy: "If an account exists, we sent password reset
  instructions." The UI must not reveal account existence, verification state or
  cooldown state. Reset links expire after 1 hour by default.
- `/reset-password?token=...` posts `{ token, newPassword }` to
  `POST /auth/reset-password`. The page validates confirmation and shows the same
  password requirements as registration. Success clears any local session state
  and redirects to `/login`.
- The Profile / Account section includes a change-password form backed by
  `POST /auth/change-password`. Success clears local session state and redirects
  to `/login` because auth-service revokes all refresh-token families and bumps
  the session epoch.
- Local development can use auth-service's guarded reset-link logger
  (`parkio.security.password-reset.log-token=true`). Hosted beta and production
  need a real email provider; raw reset tokens must stay out of production logs.

### Email verification UX

- `/check-email` is shown after registration and supports a resend action through
  `POST /auth/resend-verification`. The response is intentionally generic so the
  UI cannot reveal whether an email exists, is verified, or is rate-limited.
- `/verify-email?token=...` submits the token to `POST /auth/verify-email` and
  displays success or failure. A successful verification does not create a
  browser session; the user signs in normally so auth-service can issue the
  access token and HttpOnly refresh cookie.
- Local development uses auth-service's guarded logging sender
  (`parkio.security.email-verification.log-token=true`) to print verification
  links. Hosted beta and production must use a real email provider or keep
  registration closed to tester-controlled accounts.

### Refresh behavior

- On a `401` from a protected request, the interceptor calls `POST /auth/refresh-token`
  once (single in-flight refresh shared across concurrent 401s), stores the new
  access token in memory and retries the original request once. The rotated refresh
  token is delivered only as a replacement HttpOnly cookie.
- 401s from `/auth/login`, `/auth/register`, `/auth/refresh-token` and `/auth/logout`
  never trigger a refresh (invalid credentials / invalid refresh token — retrying would loop).
- A `401 INVALID_CREDENTIALS` never triggers a refresh or a resend, on any path. It is
  auth-service's answer to a failed password check behind an accepted access token (a
  wrong current password on change-password, a wrong password on account deletion, or
  an attempt the login throttle refused). Resending would check the same password again
  and count it twice on the throttle budget shared with login (#557). The gateway's
  token 401s (`MISSING_TOKEN`, `INVALID_TOKEN`, `TOKEN_REVOKED`) still refresh and retry
  once.

### Hard logout conditions

The session is cleared (tokens removed, state reset) when:

- the silent refresh fails for any reason — the backend rotates refresh tokens and
  revokes the whole family on reuse, so any refresh failure is unrecoverable;
- cookie-backed bootstrap refresh fails;
- the user signs out.

### Local dev cookie behavior

Production uses `Secure` refresh cookies. The auth-service `dev` profile sets
`PARKIO_REFRESH_COOKIE_SECURE=false` by default so the local Vite app can exercise
the cookie flow over `http://localhost:5173`. Hosted beta and production must keep
`PARKIO_REFRESH_COOKIE_SECURE=true`.

### Suspended accounts

- Any API response of `403 ACCOUNT_NOT_ACTIVE` flips the auth store to `suspended` and
  the app renders a dedicated **Account suspended** screen instead of the router.
- No automatic retries are made; the only available action is sign out (which clears
  the suspended state and returns to `/login`).

### Post-verification provisioning grace

The backend emits the user-service provisioning event when `POST /auth/register`
creates the pending auth user, but the SPA has no session until the user verifies
email and signs in. On the first successful login after a registration started in
this browser, the app may still need to wait for user-service profile/status
projection. For a few seconds a protected call can return `403 ACCOUNT_NOT_ACTIVE`
even though the account is not actually suspended.

To avoid flashing the **Account suspended** screen at newly verified users, the
first verified login after local registration hands off to a short-lived
**"Preparing your account"** screen (`/preparing`) instead of going straight to
`/map`:

- The auth store enters a scoped `provisioning` grace window (`beginProvisioning()`), during
  which `markSuspended()` is a **no-op** — so `403 ACCOUNT_NOT_ACTIVE` does not flip the
  global suspended state.
- `AccountPreparingPage` polls `/auth/me` once per second for ~12 s. On success it persists
  any registration-captured profile fields (see below) and forwards to `/map`, ending the
  grace window; on timeout it offers **Try again** and **Sign out**.
- The grace is **strictly scoped** to this flow: it is cleared on success, on sign-out, and
  on any `setSession`/`clearSession`. `ACCOUNT_NOT_ACTIVE` is **not** globally ignored — a
  genuinely suspended account hitting login/session still flips `suspended` and sees the
  **Account suspended** screen as before. `ACCOUNT_NOT_VERIFIED` is handled separately as
  a sign-in guidance message, not as suspension.

### Extended registration profile capture (beta)

`POST /auth/register` accepts **only** `email` + `password`, so that is all `RegisterPage`
sends. To improve onboarding, the register form additionally collects a **Display name**,
**Phone number (optional)**, **Confirm password** and a **Terms** checkbox
(`registerProfileSchema`: displayName 2–50, phone ≤32, passwords must match, terms required).

- The extra fields are **never** sent to `/auth/register`. After registration succeeds, the
  display name is kept in `localStorage`, bound to the `user.id` the registration returned
  (`auth/pendingProfile.ts`). The sign-in after verification can therefore happen in another tab,
  where the email link usually opens. The phone stays in the registering tab's memory only;
  another tab, or a reload, asks the owner to add it again from Profile.
- The record expires 24 hours after registration, the verification link's default lifetime. Every
  page load drops an expired record, so it does not stay on a browser where nobody signs in again.
- Once provisioning completes, `AccountPreparingPage` shows **"Saving your profile details…"**
  and persists them via `PATCH /users/me` (`displayName`, `phoneNumber`).
- A failed profile save is **non-fatal**: the pending data is cleared and a soft
  *"Your account is ready, but we couldn't save some profile details…"* notice is shown with a
  **Continue to Parkio** button — the account still works and details can be edited later from
  Profile.
- Pending profile data is cleared on success, on the failure path, and when a session ends
  (sign-out, or a session reset). Another account's sign-in on this browser discards it. An
  anonymous tab whose bootstrap finds no session leaves it for its owner.
- **Phone is captured only — it is NOT SMS-verified.** The helper copy ("We'll use this later
  for account recovery and verification") does not imply verification. SMS verification is
  future backend/provider work. The **Continue with Google** button is disabled and labelled
  **coming soon** until a real OAuth backend flow exists.

## Frontend safety & client diagnostics

- `App` is wrapped in a global React `ErrorBoundary`. Runtime render failures show a
  Parkio-branded fallback with **Reload app**, **Go to login/map**, and a diagnostic id.
  Production-like builds do not expose stack traces in the UI.
- Lazy route chunk failures matching common browser/Vite messages trigger exactly one
  `sessionStorage`-guarded reload (`parkio.chunk-reload-attempted`). If the reload does
  not recover the app, the normal fallback renders instead of looping.
- `initFrontendErrorReporting()`, `reportFrontendError(...)`, and
  `reportFrontendMessage(...)` live in `apps/web/src/observability/errorReporting.ts`.
  The default provider is a no-op; `VITE_FRONTEND_ERROR_REPORTING=console` emits sanitized
  route/auth/browser diagnostics. The adapter deliberately redacts access/refresh/reset/
  verification tokens, passwords, authorization values, secrets, and API keys.
- Source maps are disabled by default. `apps/web/vite.config.ts` switches to hidden source
  maps only when `VITE_FRONTEND_ERROR_REPORTING` is not `disabled`, so a future hosted
  provider can symbolicate without publishing source maps to browsers.
- Product controls that do not have backend support must be hidden or disabled with a
  visible **coming soon** explanation. This currently applies to Google OAuth and bulk
  notification **Mark all as read**.

## UX feedback, accessibility, and errors

- Toasts use **Sonner** through the app-level `AppToaster`. Call only the shared
  helpers in `apps/web/src/lib/toast.ts`: `showSuccess`, `showError`, `showWarning`,
  and `showInfo`. Helpers use stable ids (`kind:message`) so repeated submissions
  update/dedupe instead of stacking excessive duplicate toasts. The helpers also set how long
  a toast stays: 2 s plus 60 ms for each character, at least 4 s, and an error at least 10 s.
- Durable state still belongs inline. For example, a form may keep its success
  panel while also emitting a toast for immediate feedback.
- A failure is told once, inline, beside the control that was pressed
  (`FriendlyApiErrorMessage`, with a sentence for the action as its `fallback`). With a
  toast next to it a screen reader says it twice, and on a phone the toast covers the form.
  A toast is for a user who has left the form by then (`lib/useOnPage.ts`), and for a failure
  that has no place on the page.
- Route titles are centralized in `RouteAccessibility`: every route should resolve
  to `Parkio — <Page>`. Add new routes there when adding route entries.
- After route navigation, focus moves to `[data-route-focus]`, the first `h1`, or
  the `main` landmark. New pages should render one meaningful `h1`; use
  `data-route-focus` only when the heading is not the right focus target.
- Landmark policy: authenticated pages render inside `AppShell` (`header`/`nav` +
  app-level `main`); public auth pages render their own `main`. Avoid nested
  `<main>` landmarks inside `PageShell` content.
- Forms must use real labels, expose required/disabled states, and pass validation
  messages through the shared `Input` primitive or a `role="alert"` error element.
  Icon-only controls require `aria-label`.
- Municipal discovery map accessibility is intentionally contract-based rather than
  canvas-perfect: the map surface exposes a named region, localized instructions,
  focusable DOM markers, bounded selection announcements, and inert collapsed mobile
  sheet content. See `docs/web-muni-09-accessibility.md` for the supported keyboard
  path and the remaining MapLibre limitations.
- API errors should render through `ApiErrorAlert`/`FriendlyApiErrorMessage` so
  network/401/403/404/409/422/429/5xx states get consistent wording, code, and
  `traceId` display.
- Until the first script has drawn a page, `index.html` itself shows a small turning mark in the
  empty `#root` (style only, still with reduced motion). The start-up notice takes its place when the
  app has not started after ten seconds.
- Unknown routes render a real 404 page. Anonymous users get a login CTA;
  authenticated users get a map CTA. A direct load restores the session first
  (`public-restore`, #811); while that runs the page shows neither CTA. Do not
  silently redirect unknown paths.

## PWA and offline behavior

- `apps/web/public/manifest.webmanifest` makes the hosted web app installable
  with standalone display, Parkio theme/background colors, and SVG app icons
  including a maskable icon entry.
- `apps/web/public/sw.js` is a minimal app-shell service worker registered only
  in production builds. It precaches `/`, `/offline.html`, the manifest, and app
  icons, then runtime-caches same-origin static Vite assets under `/assets/`.
- The service worker must never cache authenticated API data: non-GET requests,
  paths matching API/auth/login/logout/refresh/reset/verify, and requests with
  an `Authorization` header are network-only. Map tiles and provider APIs are not
  cached, so there is no fake offline map support.
- Navigations that fail offline fall back to `offline.html`. In-app network loss
  is surfaced by `OfflineBanner`, which listens to `navigator.onLine` and shows a
  non-blocking accessible status message.
- Update policy: `vite build` stamps a release version into `dist/sw.js`
  (`apps/web/vite-plugins/serviceWorkerVersion.ts`, a digest of the name and
  content of every other file in `dist/`). Each release therefore installs a new
  worker with its own cache; it claims clients and deletes every other app-shell
  cache on activate, so hashed assets from earlier releases do not accumulate.
  Only plain `/assets/` and `/icons/` paths are cached (no query-string
  variants), so one cache holds at most one release's files. The build fails if
  `public/sw.js` loses the `__PARKIO_SW_VERSION__` placeholder; do not hard-code
  a cache name. The manifest is not content-hashed, so it is network-first with
  the cached copy as the offline fallback. `pnpm --filter @parkio/web
  e2e:sw-upgrade` checks an upgrade between two releases in Chromium.

### Other error statuses

- `403 FORBIDDEN` — insufficient role (for example, moderation without
  `MODERATOR`/`ADMIN` or analytics without `ADMIN`).
- `429` — gateway rate limit; surfaced as a friendly "too many attempts" message.
- `503 USER_STATUS_UNAVAILABLE` — transient; surfaced as "service unavailable, try again".

## Profile — Settings & Preferences

`/profile` uses the V2 design system (see `DESIGN_SYSTEM.md`) as a **Stitch-style
Settings & Preferences** experience. A persistent **impact summary** (initials avatar,
display name / email, status, roles + the four trust/level/points metrics) sits above a
**section selector** that toggles between four areas. The selector is a sticky vertical
rail on desktop (`col-span-3`) and a horizontal scrollable tab strip on mobile — it is
**frontend-only** (`useState`, `role="tablist"`/`tab`/`tabpanel`); there are **no route
changes**. Each section is backed by its own TanStack Query key and gateway endpoint (all
via `usersApi` in `@parkio/api-client`); data and mutations are unchanged — only the
presentation and section layout are new.

| Section (tab) | Endpoints | Notes |
|---------------|-----------|-------|
| Impact summary (always visible) | `GET /users/me`, `GET /users/me/stats`, auth store | initials avatar, display name (falls back to email prefix), city, status, roles + four stat metrics |
| Profile & Account | `GET /users/me`, `PATCH /users/me`, auth store | editable `displayName` (2–50), `phoneNumber` (≤32), `city` (≤100); read-only email/status/roles; `authUserId` technical detail; sign out |
| Vehicle | `GET /users/me/vehicle`, `PUT /users/me/vehicle` | `vehicleType` (MOTORCYCLE/SMALL_CAR/SEDAN/SUV/VAN/TRUCK) selection cards + `plate` (≤16, private); "None" + empty plate clears the vehicle (PUT replaces wholesale) |
| Notifications | `GET /users/me/preferences`, `PATCH /users/me/preferences` | `preferredRadiusMeters` (100–50000) via slider + number, `notificationsEnabled` toggle: off stops every push, Smart Return included (user-service publishes each change; notification-service gates every push on it) |
| Trust & Progress | `GET /users/me/stats` | read-only points/level/trust score/trust band + link to `/gamification` |

`GET /users/{userId}/public-profile` is also available as `usersApi.getPublicProfile`
(privacy-safe view, used by the leaderboard, not on `/profile` itself).

**Backend limitations (intentionally not shown — nothing invented):** no profile photo /
avatar image upload, no multiple vehicles, no privacy/security settings, no email editing or
first/last-name split, and no streaks / achievements / activity heatmaps (an honest note is
shown in Trust & Progress instead). Notifications is a single boolean — no push/email split is
faked.

### Available stats (read-only)

From `GET /users/me/stats` only, rendered as `MetricCard`s with `SoftBadge`/`StatusBadge`
accents: **total points**, **current level**, **trust score**, and **trust band** (the band
string is shown verbatim with a heuristic colour — no invented thresholds). While the query
is pending a `LoadingState` shows; on error a `FriendlyApiErrorMessage` shows.

### Unavailable gamification / community data

The hub shows **no streaks, achievements, contribution heatmap, or "helped drivers"**
counts — the backend exposes none of these, so they are intentionally omitted (no invented
trust scores or activity). Deeper points/level history lives on `/gamification`, linked from
the page; `/profile` does not duplicate those calls.

### Behavior notes

- **PATCH semantics (profile/preferences):** empty form fields are omitted from the
  request body — the backend treats absent/null as "leave unchanged". A value can
  therefore not be cleared from this UI once set (helper text states this).
- **PUT semantics (vehicle):** the vehicle is replaced wholesale; selecting the **None**
  type and clearing the plate removes the vehicle. An empty state is shown when no vehicle
  is configured (`GET /users/me/vehicle` returns `{ vehicleType: null, plate: null }`).
- Successful profile, preferences, and vehicle mutations write the returned DTO into
  the matching TanStack Query cache and show a "Saved." confirmation; errors render the
  backend `ApiError` message with its `code` and `traceId`.
- Auth concerns are not duplicated here: 401s go through the silent-refresh interceptor and
  `403 ACCOUNT_NOT_ACTIVE` flips the global suspended state. Sign-out reads identity from the
  auth session, so it never depends on a network call succeeding.

### Product cards and mutation UX policy

Product-level list rows use the app card components in `apps/web/src/components/product`:
`ProductCard` for shared surfaces, `SpotResultCard` for map/my-spots rows,
`NotificationItemCard` for notification rows, `LeaderboardRow` for leaderboard lists, and
`SettingsSectionCard` for profile/settings panels. These components keep padding, radius,
hover/focus, selected state, unread accents, and owner/public spot field boundaries consistent
without changing backend contracts.

Mutation UX follows three rules:

- If the mutation response is the full DTO used by an existing query, write it with
  `queryClient.setQueryData` (notifications mark-read — the list; the unread count, an
  aggregate, is fetched again — profile/preferences/vehicle updates, and spot detail/nearby
  rows after verify or claim).
- If related cached data may contain owner-only or aggregate fields not returned by the
  mutation, update only the safe overlapping shape and keep invalidation for source-of-truth
  refresh (for example `/my-spots` after spot verify/claim).
- If the response does not include enough data, do not fake server state. Keep a disabled or
  pending control state and invalidate the relevant query after success.

## Parking browsing flow

Core flow: **nearby search → spot list → spot detail → signed photo URL.** All via the
gateway through `parkingApi` in `@parkio/api-client`:

| Page | Endpoints | Notes |
|------|-----------|-------|
| `/map` | `GET /parking/spots/nearby?lat=&lng=&radius=&limit=` | interactive map + manual lat/lng inputs; radius ≤ 50 000 m (backend default 1000), limit ≤ 50 (default 10) |
| `/spots/:spotId` | `GET /parking/spots/{spotId}` + `GET /parking/spots/{spotId}/media-access-url` | photo URL fetched on demand after the spot loads; read-only map centered on the spot |
| `/my-spots` | `GET /parking/my-spots` | owner view (`SpotResponse` incl. confidence/verification counts); items link to `/spots/:spotId` |

Behavior notes:

- `/map` shows an **interactive map** for choosing the search center (browser
  geolocation, a map click, or the manual lat/lng inputs) and renders nearby spots as
  markers — see [Map integration](#map-integration). The manual coordinate inputs are
  always available; the search API contract is unchanged.
- Spot detail `404` (expired/filled/removed spots) renders a friendly "spot not found"
  message instead of an error box.
- `503 MEDIA_ACCESS_UNAVAILABLE` on the photo URL keeps the spot details visible and
  shows a "photo temporarily unavailable" state with a retry button.
- The signed photo URL is never cached by TanStack Query (`staleTime: 0, gcTime: 0`). A photo
  that does not load any more, usually because its link expired (~5 minutes), is asked for again
  once by itself, then through the retry button of the "photo unavailable" state.
- Parking enums used in the UI (`ParkingStatus`, `SpotVehicleType`, `LegalStatus`,
  `ParkingContext`) mirror parking-service values exactly. Note the parking
  `SpotVehicleType` (incl. `HATCHBACK`, `ANY`) is a **different enum** from the
  user-service vehicle profile `VehicleType`. The one mapping between them is
  `SPOT_VEHICLE_TYPES_FOR_VEHICLE` / `spotFitsVehicle` in `@parkio/types`
  (`packages/types/src/vehicle-fit.ts`), documented in
  [`docs/ai-context/02-domain-rules.md`](../docs/ai-context/02-domain-rules.md#vehicle-types-vehicle-fit).

## Map integration

The browsing flow uses an interactive map built on **MapLibre GL JS** through
`react-map-gl/maplibre`.

### Map Experience Beta (`/map` layout)

`/map` implements the Stitch **Production Beta** map design as the flagship
product surface:

- **Desktop:** map-dominant layout — a floating glass search overlay
  (address/place search, *Use my location*, and an "Advanced coordinates"
  disclosure with manual lat/lng + radius/limit) and a slide-in results sidebar
  (result count, sort, filter chips, spot cards) over the map, which fills the
  viewport.
- **Mobile / tablet:** the map remains full-bleed behind a compact floating search
  pill (search input, current-location button, and filter/options button). Manual
  coordinate search, radius, limit, and the result-filter shortcut live behind the
  secondary options panel so the first viewport stays map-first. Results use a
  **draggable bottom sheet** (`components/map/BottomSheet.tsx`) with three snap
  points — **collapsed** (default before search; map-first summary peek only),
  **half** (automatic after search; list + map), and **expanded** (near-full
  list). Selecting a marker/result preserves the current sheet state. The sheet is
  drag- *and* keyboard-operated (the handle responds to ↑/↓/Home/End and
  tap-to-cycle, with `aria-expanded`), and is safe-area aware. Drag updates
  `transform` imperatively (no React state per pointer-move) so the map never
  janks. Desktop sidebar vs. mobile sheet is chosen by a `useMediaQuery` hook so
  the discovery panel renders exactly once. The sheet, preview card, and floating
  controls all sit above the fixed bottom nav + safe-area inset; the layout is
  verified at 360 / 390 / 430 px.
- **Result cards** show public fields only: status badge, **real distance chip**
  (great-circle from the search center to the spot — both real coordinates),
  trust freshness, remaining validity/expiry, description snippet,
  vehicle-type/context chips, a color-coded legal-status badge, a strong "View
  details" CTA, and a "Show on map" select control. When the caller already has
  a saved vehicle profile (`GET /users/me/vehicle`), the card also shows a
  compatibility chip derived only from that `vehicleType` and the spot's
  `suitableVehicleTypes` (including `ANY`). `PublicSpotResponse` exposes
  **no price, confidenceScore or verificationCount** — those are owner-only
  (`SpotResponse`) or nonexistent, so the cards/markers deliberately render none
  of them (no invented data).
- **Discovery (sort + filters), real-data only** — `lib/spotDiscovery.ts`:
  - **Sort** maps each mode to a single real field: *Nearest* (computed distance,
    offered only when a search center exists), *Newest* (`createdAt`), *Recently
    updated* (`updatedAt`). There is **no fabricated ranking** (no best-match
    score, popularity, or ETA).
  - **Filters are client-side presentation only and clearly labelled as such.**
    The `GET /parking/spots/nearby` endpoint accepts only `lat/lng/radius/limit`
    (no server faceting), so the **status** chips and **Legal only** toggle narrow
    the already-fetched result set in the browser; they never hit the backend.
- **Selected-spot preview** (`SelectedSpotPreview.tsx`) — tapping a marker or a
  card's "Show on map" raises a Google-Maps / Uber-style preview card (address,
  status, distance, freshness, remaining validity, and a primary detail CTA).
  Selection is shared state across the map, the preview, and the list, and
  survives filter/sort changes. **Photo caveat:** `PublicSpot` exposes only a
  private `mediaId` that needs a separate short-lived signed-URL fetch — there is
  no thumbnail on the nearby payload — so the preview shows a status glyph rather
  than fabricating an image.
- **Trust freshness limitation:** freshness (fresh 0–10 min / recent 10–30 /
  aging 30–60 / stale 1 h+) is derived from the record's **`updatedAt`** — the
  backend does not expose a `lastVerifiedAt` yet. Aging/stale markers are dimmed
  on the map. A spot still in review (`PENDING_VALIDATION`/`PENDING_REVIEW`, seen
  only by its owner) gets no freshness badge: its card and detail page say when it
  was submitted (`createdAt`), so an old spot never looks new (#808).
- **Markers** use premium status-aware React controls via the central
  `getSpotStatusVisual()` mapping. The selected marker gets `aria-pressed`, a
  subtle pulse/glow, and stronger focus/hover treatment. Aging/stale markers are
  visually dimmed.
- **Popups** use Parkio surface styling instead of the stock MapLibre card. They
  show only `PublicSpot` fields: address/coordinates, status, trust freshness,
  parking context, legal status, expiry, vehicle chips, and a clear detail CTA.

- **Tile provider** — defaults to **OpenStreetMap**, which is fine for local/dev. The
  provider is configurable via env so a production provider can be swapped in later
  without code changes (see below). No paid provider or API key is hardcoded.
- **Reusable components** live in `apps/web/src/components/map/`:
  - `NearbySpotsMap` — `/map`: search-center marker, click-to-set-center, spot markers
    with popups (status, expiry, vehicle types, link to the spot).
  - `MapPicker` — `/upload`: click the map to drop a pin and set latitude/longitude.
  - `SpotMap` — `/spots/:spotId`: read-only map with a single marker.
  - `mapConfig.ts` (centralized MapLibre style resolver — MapTiler vector tiles with an
    OSM raster fallback — plus default center/zoom) and `maplibreSetup.ts` (MapLibre CSS
    import) are shared by all three. The map stack is **MapLibre GL JS** via the thin
    `react-map-gl/maplibre` binding (keeps markers/popups as idiomatic React).
- **Geolocation** — on mount `/map` attempts browser geolocation **once**. If the
  user allows it, the map centers on their location and runs a nearby search; if it
  is denied/unavailable/times out, the map searches around the **İzmir** beta center
  (`38.4237, 27.1428`, zoom 12) and says so until the next search. A *Use my location*
  button repeats the lookup and the search on demand. It is **never required**. Only the
  user's last question counts: a position, or its failure, that comes after a newer search
  changes nothing. A position known no better than 1 km is searched too, but the map shows
  the city (zoom 12) instead of the street, and the page says that it is approximate.
- **Default center policy:** all map surfaces share the same explicit İzmir
  hosted-beta fallback from `mapConfig.ts`; only zoom differs by surface. Keep
  future city changes in that module instead of hardcoding per-page defaults.
- **Location search (typeahead geocoding)** — the primary search box on **both
  `/map` and `/upload`** accepts an **address, street, neighborhood, or place name**
  (e.g. `155 Sokak`, `Bostanlı`, `Konak Pier`, `İzmir Katip Çelebi Üniversitesi`). As
  the user types it shows a Google-Maps-style **autocomplete dropdown** of up to 5
  candidates. The search control is a single shared component —
  `apps/web/src/components/map/PlaceSearch.tsx` — wired to a callback so each page
  reacts differently:
  - **`/map`:** selecting a suggestion forward-geocodes to coordinates and runs the
    existing `GET /parking/spots/nearby` call with the result — **no backend or
    parking API change**. The resolved center is surfaced as *"Near Konak, İzmir"*
    on mobile and *"Searching near Konak, İzmir"* on desktop.
  - **`/upload` (Step 2 — Location):** selecting a suggestion **fills the
    latitude/longitude fields, centers the map picker, sets `manualLocationEdited =
    true`, and fills the optional address only when it is empty** (the user's own
    text is never overwritten). It surfaces *"Selected location: Konak, İzmir"* and
    **does not create the spot** — publishing still happens from the Review step.
    There is **no reverse geocoding**: clicking the map updates coordinates only and
    shows *"Selected map point"*.
  - **Typeahead behavior** (`apps/web/src/lib/usePlaceAutocomplete.ts`): suggestions
    fire only at **≥ 3 characters** and are **debounced ~350 ms** so Nominatim is not
    hit on every keystroke. Each row shows a primary label (short name) and a
    secondary label (district/city, or the full display name). The dropdown is
    keyboard accessible — **↑/↓** move the highlight, **Enter** selects the
    highlighted item, **Esc** closes it and drops a lookup still on its way, and mouse
    click selects. Dropdown states:
    *Searching…* (loading), *No places found* (empty), *Could not load suggestions*
    (error).
  - **Stale-response safety:** a monotonic request-id guard ignores out-of-order
    responses, so a slow earlier query can never overwrite a newer one.
  - **Submit fallback:** pressing **Enter with nothing highlighted** (or the Search
    button) runs an immediate geocode of the typed text; a single unambiguous match
    is auto-selected, unless the user has asked the page for something else meanwhile.
  - **Provider:** OpenStreetMap **Nominatim**, called directly from the browser via
    `apps/web/src/lib/geocoding.ts`. Requests are biased to Turkey
    (`countrycodes=tr`, `accept-language=tr`, `limit=5`). No API key is stored and no
    paid provider is hardcoded.
  - **Local-beta only:** Nominatim's public endpoint has a strict usage policy and
    no SLA — the debounce + min-length gating keeps usage polite, but typeahead still
    multiplies request volume. **For production, move geocoding behind the backend or
    a provider with an SLA/key** and point `VITE_GEOCODING_BASE_URL` at it.
  - **Errors are isolated:** a geocoding network/HTTP failure shows a friendly
    suggestion error and never breaks the parking search, which keeps its own
    `FriendlyApiErrorMessage` handling.
- **Manual coordinate fallback** — kept on both `/map` and `/upload`, behind an
  **"Advanced coordinates"** disclosure so address search is the primary UI. On
  `/map` the raw **latitude/longitude (+ radius/limit)** inputs sit there;
  click-to-set-center and *Use my location* still update the same center. On
  `/upload`, the raw **latitude/longitude** inputs (and the *"I adjusted the location
  manually"* checkbox) sit there too; editing a coordinate field *or* clicking the
  map sets `manualLocationEdited = true`. The upload picker defaults to the İzmir beta
  center (`38.4237, 27.1428`) so the map never opens on empty ocean; `/upload` does
  **not** auto-prompt for browser geolocation.
- **Bundle** — MapLibre/react-map-gl are loaded through lazy map components and Vite
  manual chunks (`maplibre`, `react-vendor`, `app-vendor`) so large map/vendor code stays
  split from the entry bundle where possible.
- **Explore's first list** — the build writes a preload for it into `explore/index.html`
  (`vite-plugins/exploreList.ts`), so its request leaves with the page and not after the scripts.
  Its address has to be the one the page asks for: the numbers are in `lib/publicExploreScope.ts`.
- **Labels** — drawn with the device's own fonts: `components/map/maplibreSetup.ts` takes the
  provider's fonts out of its style, because they come without a cache header and each new map
  would download them again, and sets the letters as close as the provider's, so that no street
  loses its name. A browser that hides what is drawn on a canvas keeps the provider's.
- **Icons** — on a sharp screen the provider's icon sheet of double size; the single one, a third
  of the bytes, when the browser reports data saving or a connection slower than 4G.
- **Performance policy:** markers remain plain React markers while visible result
  counts are beta-sized. Add clustering once typical visible result sets exceed
  roughly 75 markers or map interaction shows measurable frame drops; do not add
  clustering before the product needs it.

### Map environment variables

The map renders with **MapLibre GL JS**. The basemap is **MapTiler vector tiles** when a
key is set, otherwise it falls back to **OpenStreetMap raster tiles** so the map always works.

| Variable | Default | Description |
|----------|---------|-------------|
| `VITE_MAPTILER_KEY` | _(unset → OSM raster fallback in dev/test)_ | MapTiler API key. Enables production-grade vector tiles (HiDPI/Retina, vector typography, dark-mode-ready). Required in `hosted-beta`/`invite-production`/`production`. Free key at <https://cloud.maptiler.com/account/keys/>. Injected at build time — never commit it. |
| `VITE_MAPTILER_STYLE` | `streets-v2` | MapTiler vector style id (e.g. `streets-v2-dark`). Prepared for style switching. |
| `VITE_MAP_TILE_URL` | `https://tile.openstreetmap.org/{z}/{x}/{y}.png` | Raster fallback tile template (used **only** when no MapTiler key is set). `{s}` subdomains are expanded automatically. |
| `VITE_MAP_TILE_ATTRIBUTION` | OpenStreetMap attribution | Raster fallback attribution HTML. |
| `VITE_GEOCODING_BASE_URL` | `https://nominatim.openstreetmap.org` in dev/test only | Forward-geocoding base URL for `/map` location search. Required in `hosted-beta`/`invite-production`/`production`; point at the backend or an SLA provider for production. |

MapTiler/geocoding are optional only in dev/test. **Production:** set `VITE_MAPTILER_KEY`
(OSM's public tile servers are not intended for production traffic) and allow the tile host in the SPA's CSP via
`PARKIO_MAP_CONNECT_SRC` (Caddy; defaults to `https://api.maptiler.com`). The same origins go into `connect-src`
and `img-src`; `img-src` has no `https:` wildcard (CL-F39.2). Inject the key at build/deploy time; do not
commit production keys.

`VITE_MAPTILER_KEY` is public client configuration, not a server secret: Vite embeds every
`VITE_*` value in JavaScript downloaded by the browser. Storing it in GitHub Actions secrets
keeps it out of source and routine logs, but does not make it confidential. Restrict the key
in MapTiler to Parkio's approved production/invite-production/hosted-beta domains and preview origins, apply
provider-side usage limits, and rotate it if those restrictions or allowed origins change.

### Spot Detail Beta (`/spots/:spotId` layout)

`/spots/:spotId` implements the Stitch **Production Beta** spot-detail design
(trust-first, image-forward, solid fills + 1px borders — no glassmorphism):

- **Layout:** a trust/status summary header above the fold (status badge,
  freshness, remaining validity, legal-status badge, address), then a
  two-column desktop layout — main column with the photo hero, Overview,
  Parking attributes (+ vehicle suitability), Validity window and Location
  map sections; a sticky 360px right sidebar groups the actions. On mobile
  everything stacks (photo → summary sections → actions); verify/claim/report
  are never hidden.
- **Action grouping:** the sidebar has **Community actions** ("Verify
  availability" form + "Claim as filled" button) and **Report issue** (reason
  + optional description). Behavior is unchanged: per-click `Idempotency-Key`,
  the same query invalidations, friendly 404/409 messages, and actions
  disabled for terminal statuses (`FILLED`/`EXPIRED`/`REJECTED`). Owner
  restrictions stay backend-enforced.
- **Signed photo URL:** unchanged flow via
  `GET /parking/spots/{id}/media-access-url` only (never media-service
  directly, no constructed storage URLs). The section shows a loading state
  and — if media access fails (e.g. 503 `MEDIA_ACCESS_UNAVAILABLE`) — a
  "photo unavailable" state with retry **without hiding the spot details**.
- **Trust/freshness limitation:** same as `/map` — freshness derives from
  `updatedAt` (no `lastVerifiedAt` from the backend).
  `confidenceScore`/`verificationCount`/`filledReportCount` exist
  only on the owner view (`SpotResponse`), so the public detail page renders
  none of them — no invented trust data, no verification timeline, no price.

## Upload & Create Spot Beta

`/upload` implements: **choose photo → upload media → create spot → confirm → redirect to
`/spots/:spotId`.** The page uses the V2 design system (see `DESIGN_SYSTEM.md`); the flow,
endpoints, validation, media reuse and idempotency are unchanged from earlier — only the
presentation is the "Beta" treatment.

**Layout** — two columns on desktop, single column on mobile (no hidden actions):

- Left: the upload flow (photo hero → location → spot details → error/retry → submit), or
  the success confirmation once the spot is created.
- Right: a **live progress** panel (the stepper below) plus a backend-independent
  **contribution & trust** panel (why verification matters, community trust, freshness,
  contribution impact — no invented user scores).

**Upload hero** — drag & drop or click to select; once chosen it shows an image preview,
file name and file size, plus inline validation. Replacing the file clears the kept
`mediaId`.

**Progress experience** — a five-state stepper using `LoadingState` / `StatusBadge` /
`SoftBadge`, with no fake percentages:
`Select photo → Uploading photo → Photo uploaded → Creating spot → Spot created`.

### Calls

1. `POST /media/upload` (multipart, field `file`, fresh `Idempotency-Key`) → returns
   `UploadMediaResponse` (`mediaId`, `status`, `contentType`, `fileSize`).
2. `POST /parking/spots` (JSON body incl. the returned `mediaId`, a **separate** fresh
   `Idempotency-Key`) → returns the owner `SpotResponse`.

### Validation constraints

Media upload (mirrors media-service config), checked client-side before upload and enforced
by the backend:

- JPEG or PNG only (`image/jpeg`, `image/png`); WebP is refused before upload because
  media-service cannot decode it (the mobile apps re-encode every source photo to JPEG)
- max **10MB**

Create-spot fields: `mediaId` (UUID, from step 1), `latitude` (−90..90), `longitude`
(−180..180), `addressText` (≤512, optional), `description` (≤1000, optional),
`manualLocationEdited`, `suitableVehicleTypes` (≥1 of the parking `SpotVehicleType` enum),
`parkingContext`, `legalStatus`, `violationReasons` (required by the form when legal
status is ILLEGAL_OR_RISKY). Vehicle types render as multi-select selection cards, legal
status as single-choice cards, violation reasons as selectable chips — the underlying
validation rules are unchanged.

### Media reuse behavior

- If the upload succeeds but create-spot fails, the `mediaId` is kept in page state —
  resubmitting retries only the create step without re-uploading the photo (the error
  panel says so).
- Choosing a different file clears the kept `mediaId` (a new upload will run).

### Idempotency strategy

- Each step uses its **own** fresh `Idempotency-Key` (UUID via `createIdempotencyKey()`):
  one for the media upload, a separate one for create-spot.
- A retried create after a failure generates a new key; an idempotent replay returns the
  normal response shape and is handled like any success.

### Other behavior

- **Success state**: on create the page shows a success confirmation (with the new spot's
  `StatusBadge`) and then redirects to `/spots/:spotId` (a "View your spot now" link is also
  shown).
- **Illegal/risky spots cannot be created**: the backend rejects
  `legalStatus: ILLEGAL_OR_RISKY` with `422 ILLEGAL_SPOT_REJECTED`. The form warns about
  this before submit.
- The signed photo viewing URL is not part of this flow — it is generated on demand on the
  spot detail page.

## Verify & claim flow

The spot detail page (`/spots/:spotId`) has an **Actions** card for non-owner users:

| Action | Endpoint | Request body |
|--------|----------|--------------|
| Verify | `POST /parking/spots/{spotId}/verify` | `{ "result": <VerificationResult> }` |
| Claim | `POST /parking/spots/{spotId}/claim` | none |

- **Verify**: the user reports what they observed at the spot. `VerificationResult`
  mirrors parking-service exactly: `AVAILABLE`, `FILLED`, `INVALID`,
  `ILLEGAL_OR_RISKY`, `WRONG_VEHICLE_SIZE`. The request carries **only** the result —
  the backend `VerifySpotRequest` has no note/description or vehicle-mismatch fields.
- **Claim**: the user takes the spot; the backend marks it `FILLED`. On success the UI
  shows "Spot claimed — it is now marked as filled."
- Both calls require a fresh **`Idempotency-Key`** (UUID via `createIdempotencyKey()`),
  generated **per submit/click** — a retry of the same network call replays
  idempotently on the backend, while a new user action gets a new key.
- On success the app invalidates the spot detail, nearby search and my-spots queries so
  status/verification changes appear everywhere.

Business rules are **backend-enforced**, not duplicated client-side:

- Owners cannot verify or claim their own spot (`403 OWNER_CANNOT_VERIFY` /
  `OWNER_CANNOT_CLAIM`). The public spot view doesn't expose the owner, so the UI can't
  pre-detect this — the backend error is surfaced instead.
- Duplicate verification → `409 ALREADY_VERIFIED` ("you already verified this spot").
- Non-actionable states → `409 SPOT_NOT_VERIFIABLE` / `SPOT_NOT_CLAIMABLE` /
  `SPOT_EXPIRED`, surfaced as "no longer available". `404 SPOT_NOT_FOUND` is shown as
  hidden/expired/not found.
- The only client-side gating: actions are disabled while a call is pending and when
  the spot is already in a terminal status (`FILLED`, `EXPIRED`, `REJECTED`).

## Media signed URL flow

Spot photos are **not** served from `/media/{id}/access-url` for regular users. Use the parking-mediated endpoint:

```
GET /parking/spots/{spotId}/media-access-url
```

Response: `{ spotId, mediaId, accessUrl, expiresAt }`.

**Signed URLs expire** (default ~5 minutes). Fetch on demand when rendering a photo; do not cache long. Re-request when `expiresAt` has passed.

Typical upload → spot flow:

1. `POST /media/upload` (multipart `file`, `Idempotency-Key`)
2. `POST /parking/spots` with returned `mediaId` (`Idempotency-Key`)
3. On detail view: `GET /parking/spots/{id}/media-access-url` → load `accessUrl` in `<img>`

## Idempotency

Send `Idempotency-Key` (UUID) on:

- `POST /parking/spots`
- `POST /parking/spots/{id}/verify`
- `POST /parking/spots/{id}/claim`
- `POST /media/upload`

Use `createIdempotencyKey()` from `@parkio/api-client`.

## Notifications Beta

`/notifications` lists the current user's in-app notifications via `notificationsApi`,
using the V2 design system (see `DESIGN_SYSTEM.md`). Data and behavior are unchanged — only
the presentation is the "Beta" treatment.

| Action | Endpoint | Notes |
|--------|----------|-------|
| List | `GET /notifications/me` | returns the most recent **50** notifications — the backend has **no pagination params** |
| Unread count | `GET /notifications/me/unread-count` | `{count}`: every unread notification (status other than `READ`), not capped at 50 |
| Mark read | `PATCH /notifications/{notificationId}/read` | idempotent; returns the updated notification |
| Mark all read | `PATCH /notifications/me/read-all` | `{markedRead}`: every unread notification, the ones older than the list's 50 included; idempotent |

Design:

- **Grouped-looking list** derived purely from existing data: unread items appear under a
  "New" header, read items under "Earlier" — no new fields or backend calls.
- **Type-aware icon/badge** from the backend `NotificationType` (`NEARBY_PARKING`,
  `LEVEL_UP`, `POINT_EARNED`, `WARNING`, `SYSTEM`) — no invented categories.
- **Unread/read visual states**: unread rows get a left primary accent + dot and an
  "Unread" `SoftBadge`; read rows are tonal/dimmed with a "Read" badge.
- A per-item **Mark as read** button; `EmptyState` / `LoadingState` /
  `FriendlyApiErrorMessage` for the empty/loading/error states.

Behavior preserved:

- Mark-as-read updates the `['notifications']` list from the PATCH response, without
  fetching the list again, and fetches the nav badge's count again.
- **Mark all as read** (page header): one `PATCH /notifications/me/read-all`, which marks
  every unread notification, the ones older than the list's 50 included, then fetches the
  list and the count again. It shows while the count is above 0, even when every
  notification in the list is read.
- **Unread badge in the nav**: it reads `GET /notifications/me/unread-count`
  (`['notifications', 'unread-count']`), which counts every unread notification, so it is
  right past the 50 the list holds. Above 99 the pill reads "99+", as on mobile; screen
  readers get the exact count. **No polling/websocket** — the count refreshes on reload,
  on window focus once stale, when the notifications page opens, and after mark-as-read
  or mark all as read. **No pagination, no push** (push delivery is a backend placeholder).

## Gamification — Your Impact

`/gamification` (route unchanged; labelled **"Impact"** in the nav, previously "Progress")
is a user-facing impact/rewards view: a **"Your Impact"** header, a level/points hero, a
two-column **Recent activity** + **Your current benefits** grid, and a full **level roadmap**
below. On mobile it stacks single-column (hero → activity → benefits → roadmap). Composed of
independent read-only queries via `gamificationApi`, one query key per endpoint:

| Section | Endpoint | Query key |
|---------|----------|-----------|
| Hero (level + points + progress bar + metric tiles) | `GET /gamification/me/level` | `['level']` |
| Recent activity (point history) | `GET /gamification/me/points` | `['points']` |
| Your current benefits (access policy, re-labelled) | `GET /gamification/me/access-policy` | `['access-policy']` |
| Level roadmap | `GET /gamification/levels` | `['levels']` |

- The hero shows current level, total points, points-to-next metric tiles and a progress bar
  computed from existing fields only (`totalPoints`, `currentLevelMinPoints`,
  `nextLevelMinPoints`); at the top level (`nextLevelMinPoints`/`pointsToNextLevel` are `null`)
  it shows a "Max level reached" / "Top level" state.
- **Your current benefits** presents the access policy in plain language (search radius,
  results per search, daily views, verified-spot / notification priority) — no technical config
  wording.
- Recent activity lists the most recent 50 ledger entries (`sourceType`, `direction`
  `EARNED`/`DEDUCTED`, points, optional related spot link, timestamp) with an `EmptyState`
  when there are none.
- The level roadmap highlights the current level (matched via `['level']`), shows completed
  levels with a tick and mutes/locks future levels. Point ranges and per-level perks come from
  `GET /gamification/levels` only.
- **No streaks, achievements, heatmaps, rewards or level names** are shown — the backend
  exposes none of these, so they are intentionally omitted (nothing invented).
  `GET /gamification/me/progress` remains available (`['progress']`) and is reused by the
  leaderboard to find the caller's rank.
- The profile hub reuses the `GET /users/me/stats` projection for points/level/trust and
  links here — no duplicate gamification calls on `/profile`.

## Leaderboard (Top Contributors — P1)

`/leaderboard` calls `GET /gamification/leaderboard` (query key `['leaderboard', limit]`,
backend default limit 20, max 100). The **Top Contributors** P1 pass renders:

- A **podium** for the top 3 ranks (gold/silver/bronze medal discs, 1st centred/largest) and a
  **ranking table** for ranks 4+.
- **Anonymous rows** — the leaderboard is anonymous on web and mobile (owner decision,
  2026-11-30). Every row, the caller's included, is labelled *"Sürücü ABCD"* / *"Driver ABCD"*:
  the first four hex digits of its user id, upper-cased, as on mobile-v2. No public profile is
  requested, so no display name or trust band is shown; the caller's own row is marked *"(siz)"*.
- An **initials avatar** derived from that label (no avatar images — the backend exposes
  none).
- A **"Your standing"** card (rank / points / level) when the caller's `['progress']` `userId`
  matches a visible row (the leaderboard response has no "is me" flag); their row is also
  highlighted. When absent, an honest *"You are not in the current Top N yet"* note is shown — no
  global rank is invented outside the fetched Top N.
- A **"Show more"** button stepping the existing `limit` param `10 → 20 → 50 → 100` (not real
  pagination), with a *"Showing top N"* caption.
- `EmptyState` / `LoadingState` / `FriendlyApiErrorMessage` for the respective states.

**Backend limitations (intentionally not shown — nothing invented):**

- **No weekly / monthly / all-time periods** — the endpoint has no `period` param, so no
  functional time-range tabs are offered. A note states lifetime points are used.
- **No spots count, rank movement (▲/▼) or streaks** — not in any response.
- **No community/leaderboard statistics** — not exposed.
- **No real pagination** — only the `limit` param is used.
- **No avatar images or trust scores beyond `trustBand`** — not exposed; initials/band only.

**Backend limitation:** each row is `{ rank, userId, totalPoints, currentLevel }` — the
response exposes **user ids only, no display names**, so the UI shows a shortened id (first 8
chars). No names are invented.

## Moderation flow (reports & appeals)

User-facing moderation endpoints (the moderator/admin dashboard is documented in its
own section below):

| Action | Endpoint | Notes |
|--------|----------|-------|
| Report a target | `POST /moderation/reports` | `{ targetType, targetId, reason, description? }` |
| List my reports | `GET /moderation/reports/me` | Query key `['reports']` |
| List the decisions about me | `GET /moderation/cases/me` | Query key `['reports', 'cases-about-me']`; `appealable` says whether an appeal is still possible |
| Appeal a case | `POST /moderation/appeals` | `{ caseId, note? }` |

### Report flow

- "Report this spot" lives on `/spots/:spotId` with `targetType` fixed to
  `PARKING_SPOT` and `targetId` taken from the page; the form only asks for a
  `reason` (backend `ModerationReason`: `FAKE_PHOTO`, `DUPLICATE_PHOTO`, `OLD_PHOTO`,
  `WRONG_LOCATION`, `NOT_A_PARKING_SPOT`, `ILLEGAL_OR_RISKY`, `WRONG_VEHICLE_SIZE`,
  `PRIVATE_PROPERTY`, `SPAM_BEHAVIOR`, `ABUSE_REPORT`) and an optional description
  (max 2000 chars).
- Reporting the same target twice for the same reason returns
  `409 DUPLICATE_REPORT` — shown with a friendly message.
- A successful report invalidates `['reports']` and links to `/reports`.

### My reports

`/reports` lists the caller's reports (`['reports']`). A `ReportResponse` has **no
status field**; "serious" reasons (`ILLEGAL_OR_RISKY`, `FAKE_PHOTO`,
`PRIVATE_PROPERTY`, `ABUSE_REPORT`) open a moderation case immediately and the
report then carries a `caseId` — the UI shows "Case opened: <id>" vs "Recorded".
Spot targets link back to `/spots/:spotId`.

### Appeals

The backend accepts an appeal only for a **RESOLVED case whose target is the
appealing user** (`targetType = USER`, `targetId = you`) and that decided against
them, once per case. So:

- The `caseId` on your own reports cannot be appealed by you — that case targets the
  *reported* spot/user, not you (`404 CASE_NOT_FOUND`). A rejected spot's case targets
  the spot, so it cannot be appealed either.
- A decision in your favour (`RESTORE_USER`) cannot be appealed (`409 CASE_NOT_APPEALABLE`).
- `GET /moderation/cases/me` lists the decisions about you, newest first and at most 50,
  with `appealable` and `appealStatus`. `/reports` shows them as "Decisions about you": a
  decision you can still appeal opens the appeal form with its case filled in; an
  appealed one shows the appeal's status instead.
- A decision notification (`moderationCaseResolved` for an appealable decision) carries
  `metadata.caseId`; its "View the decision" action opens `/reports?caseId=…`.

Expected errors: `404 CASE_NOT_FOUND`, `409 CASE_NOT_RESOLVED`,
`409 CASE_NOT_APPEALABLE`, `409 DUPLICATE_APPEAL` — all mapped to friendly messages with
`code`/`traceId`.

## Moderator dashboard (Beta)

`/admin/moderation` requires a `MODERATOR` or `ADMIN` role — the gateway and
moderation-service both enforce it (403 `FORBIDDEN`); manifest role metadata and
the derived role-conditional navigation mirror that for UX. `/moderation` is a
replacement-navigation compatibility alias. Endpoints (all via gateway):

| Action | Endpoint | Notes |
|--------|----------|-------|
| List cases | `GET /moderation/cases?status=` | Key `['moderation','cases',status\|'all']`; `status` (`OPEN`/`IN_REVIEW`/`RESOLVED`/`REJECTED`/`EXPIRED`) is the only supported filter |
| Case detail | `GET /moderation/cases/{caseId}` | Key `['moderation','case',caseId]`; an `EXPIRED` case (#814) carries `expiryReason` |
| Own spot? (#808) | `GET /parking/my-spots/{spotId}` | Key `['moderation','own-spot',spotId]`, for a case about a spot: 200 means the moderator submitted it, so the resolve form is closed; 404 or any other answer leaves it open (moderation-service still refuses) |
| Assign case | `POST /moderation/cases/{caseId}/assign` | No body — assigns to the caller, status → `IN_REVIEW` |
| Resolve case | `POST /moderation/cases/{caseId}/resolve` | `{ action, note? }` — `ModerationAction`: `APPROVE` (dismisses, status → `REJECTED`), `REJECT`, `MARK_RISKY` (others → `RESOLVED`). `REDUCE_TRUST`, `DEDUCT_POINTS`, `SUSPEND_USER` and `RESTORE_USER` are ADMIN-only (403 `FORBIDDEN` for a moderator); `MARK_FILLED` is refused for every role (409). The form offers `moderationActionsFor(roles)` only |
| List appeals | `GET /moderation/appeals` | Key `['moderation','appeals']`; recent appeals in **every** status — no filter params |
| Resolve appeal | `POST /moderation/appeals/{appealId}/resolve` | `{ accepted, note? }`; only `OPEN` appeals; ADMIN-only (403 `FORBIDDEN` for a moderator), so the form is shown to admins only |
| Spot review queue | `GET /parking/review-queue` | Key `['moderation','spot-review-queue']`, refetched every 30 s. Spots in `PENDING_REVIEW` with a photo that can still be published, oldest first, at most 100; each carries `createdAt` (submission), `publishableUntil` and `submittedByYou` (whether the reading moderator submitted it), and no owner id |
| Decide a waiting spot | `POST /moderation/spot-reviews/{spotId}/decision` | `{ decision, note? }` — `APPROVE` publishes, `REJECT` rejects; `note` (max 1000 chars) stays internal. Recorded on the spot's open case, or on one `AI_UNCERTAIN` review case per spot; a spot that already has a decision → 409 `INVALID_CASE_STATE`; a spot the moderator submitted → 403 `OWN_SPOT_DECISION`; the submitter check cannot run → 503 `PARKING_UNAVAILABLE` |

Beta design (DS V2): a **queue-first master/detail** layout — the case queue (with a
status filter, `SoftBadge`s for severity + status, and unassigned/assigned hints) sits
on the left; selecting a case opens a detail panel on the right with a structured
**context grid** (target — a deep link to `/spots/{id}` for `PARKING_SPOT` targets —
reason, severity, status, report count, assigned moderator, opened/updated). The panel
hosts the **Assign to me** action and the **resolve form** (action + optional note);
the **appeals** section below lists recent appeals with inline accept/reject + note
forms on `OPEN` ones for admins (moderators read the queue). Severity/status use tone-mapped `SoftBadge`s, and
`EmptyState`/`LoadingState`/`FriendlyApiErrorMessage` cover the no-cases, no-appeals,
loading and error states. A `CaseResponse` carries `targetType`, `targetId`, `reason`,
`severity`, `status`, `assignedModeratorId`, `reportCount`, resolution fields and
`openedAt`/`updatedAt`/`resolvedAt` timestamps (there is no `createdAt` — `openedAt`
is shown). Role guard, query keys, assign/resolve/appeal-resolve behaviour and
invalidation of the affected `['moderation', …]` keys are unchanged.

**Spots waiting for review** (#808) sits above the case queue. Each spot shows its
photo (a signed URL from `GET /parking/spots/{id}/media-access-url`, which moderators
may read while the spot is pending), address or coordinates, when it was submitted,
the time left to publish it, its description and its context/legal/vehicle/violation
badges, plus an optional internal note with **Publish** and **Reject**. Once
`publishableUntil` has passed both buttons are disabled: the expiry job marks the spot
`REVIEW_FAILED`. Each row has its own clock: it moves every 30 s, every second in the
last two minutes and once more at `publishableUntil`, and a click checks the time again
before it sends anything. In the last minute the row says "less than a minute left"
instead of `formatRemaining`'s "expired". The confirmation promises no publication,
because parking-service checks the window when the approval arrives: it is a warning
when the returned case's `resolvedAt` is at or after `publishableUntil`. A second click
while a decision is in flight sends nothing, and a failed background refresh keeps the
last list (and any typed note) with a notice. A decided spot leaves the list at once (parking-service applies the
decision asynchronously) and `['moderation','cases', …]` is invalidated, because the
decision is recorded on a case. `AI_UNCERTAIN` is a case-only reason: cases opened
from this queue carry it, and the report form never offers it. A spot the moderator
submitted (`submittedByYou`) keeps its row, but its note and both buttons are disabled and
a line linked by `aria-describedby` says why: moderation-service refuses a decision about
one's own spot (403 `OWN_SPOT_DECISION`). That error and 503 `PARKING_UNAVAILABLE` show the
shared catalogue message, on the queue and when resolving a case about a spot. The case
detail closes its resolve form the same way, with its own line, when the spot a case is about
is among the moderator's own spots.

Expected errors: `403 FORBIDDEN`, `403 OWN_SPOT_DECISION` (a spot the moderator
submitted), `503 PARKING_UNAVAILABLE` (the submitter check could not run),
`404 CASE_NOT_FOUND`/`APPEAL_NOT_FOUND`,
`409 INVALID_CASE_STATE` (case already closed, or the waiting spot already has a
decision), `409 CASE_EXPIRED` (the spot's review ended in parking-service before a decision,
#814; the shared catalogue message, and the case detail refetches to show the case closed),
`409 INVALID_APPEAL_STATE`
(appeal already resolved) — mapped to friendly messages with `code`/`traceId`. Closed
(`RESOLVED`/`REJECTED`/`EXPIRED`, `isClosedModerationStatus`) cases hide the assign/resolve
controls and show the resolution; an `EXPIRED` one says it closed without a decision and why
(`expiryReason`, e.g. too old to publish).

Limitations (backend): **no evidence/media comparison** — `CaseResponse` exposes no
report photos, media diffs or evidence attachments, so the detail panel renders only
the textual fields above (no invented evidence UI). No pagination on cases/appeals
(recent lists only), no assignee/severity filters, no per-case report listing, no
appeal status filter, and assignment always targets the calling moderator (no
assigning to someone else).

## Analytics dashboard (Beta)

`/admin/analytics` requires an `ADMIN` role through manifest policy; `/analytics`
is a replacement-navigation compatibility alias with the same requirement.
Backend authorization remains authoritative. KPI cards plus plain tables —
**no chart library yet**.
Endpoints (all via gateway, all parameterless GETs — the backend has no date-range,
granularity or metric filters):

| Section | Endpoint | Query key |
|---------|----------|-----------|
| Overview (lifetime KPIs) | `GET /analytics/overview` | `['analytics','overview']` |
| Daily snapshots table | `GET /analytics/daily` | `['analytics','daily']` |
| Parking funnel table | `GET /analytics/parking` | `['analytics','parking']` |
| All metrics table | `GET /analytics/metrics` | `['analytics','metrics']` |
| User analytics lookup | `GET /analytics/users/{userId}` | `['analytics','user',userId]` |

Beta design (DS V2): the overview renders as a grid of `MetricCard` KPI tiles (each
with a metric icon), the daily/parking/metrics/user sections as styled hairline tables
with icon-labelled metric names, and the user-analytics lookup as a form with the
"Use my id" shortcut. `EmptyState` covers empty tables, `LoadingState` the pending
state, and `FriendlyApiErrorMessage` the error state. The overview returns lifetime
totals (`totalParkingCreated`, `totalParkingVerified`, `totalParkingClaimed`,
`totalParkingRejected`, `totalPointsEarned`, `totalLevelUps`,
`totalNotificationsCreated`). Snapshot/metric rows carry a `metricType` string that
mirrors the backend `AnalyticsMetricType` enum (`PARKING_CREATED`, `PARKING_VERIFIED`,
`PARKING_CLAIMED`, `PARKING_REJECTED`, `POINTS_EARNED`, `LEVEL_UP`,
`NOTIFICATION_CREATED`). `TimeGranularity` exists in the backend domain but is never
returned or accepted, so it is not typed in the frontend. Role guard and the existing
`['analytics', …]` query keys are unchanged.

Limitations (backend): the analytics endpoints are **parameterless except `userId`** —
there are no date filters, metric filters or granularity controls to expose, and **no
charting library** is used (tables only). `GET /analytics/users/{userId}` only allows
the **caller's own id** — any other id returns `403 FORBIDDEN` even for
moderators/admins. The lookup form validates the UUID, offers a "Use my id" shortcut,
and maps the 403 to a friendly message with `code`/`traceId`.

## Role-aware routing

| Route | Guard |
|-------|-------|
| `/login`, `/register`, `/forgot-password`, `/reset-password`, `/check-email`, `/verify-email`, `/terms`, `/privacy` | Public |
| `/map`, `/spots/:spotId`, `/my-spots`, `/upload`, `/profile`, `/reports`, `/notifications`, `/gamification`, `/leaderboard` | Authenticated |
| `/admin/moderation` (`/moderation` compatibility alias) | Authenticated + `MODERATOR` or `ADMIN` |
| `/admin`, `/admin/users`, `/admin/users/:id`, `/admin/security`, `/admin/analytics`, `/admin/audit`, `/admin/system` | Authenticated + `ADMIN` |
| `/analytics` | Replacement alias to `/admin/analytics`; authenticated + `ADMIN` |

The canonical manifest owns these presentation policies and
`RoutePolicyBoundary` evaluates the matched metadata for UX. Gateway and service
authorization remain authoritative.

## Smart Return

`/profile` includes Smart Return settings. V1 is explicit opt-in: the user saves a home
area, enables Smart Return, answers whether they are driving today, and sets an expected
return time. The frontend does not request continuous background location and does not
infer routines. It sends only the saved home area chosen by the user and today's expected
return time to `user-service`; parking suggestions come from the existing real nearby
parking search, never mocked availability. Return notifications intentionally use generic
saved-home-area copy rather than exact street/home addresses.

A notification opens `/map?smartReturn=1`. The map then searches around the saved home with
the account's stored distance (`preferredRadiusMeters`), unless the URL names a center or a
radius; closing the Smart Return notice goes back to the usual radius. When the saved home
cannot be read, the page starts as `/map` does, says so and offers a retry.

Smart Return is release-gated. In hosted-beta/invite-production/production, set
`VITE_SMART_RETURN_ENABLED=true` at web build time and set the backend
`PARKIO_SMART_RETURN_ENABLED=true` / `PARKIO_SMART_RETURN_SCHEDULER_ENABLED=true`
runtime flags only after the controlled-beta smoke procedure passes.

`smartReturn=1` also coexists with WEB-MUNI-07 map URL-state persistence on `/map`; the
municipal filter/layer params are canonicalized independently and must never remove the
existing Smart Return param. WEB-MUNI-08 additionally preserves that safe `/map`
query state through protected-route login redirects while still stripping fragments
and rejecting unsafe redirect targets. See
`docs/web-muni-07-url-state-persistence.md` and
`docs/web-muni-08-auth-query-preservation.md`. WEB-MUNI-09 then hardens the map/results
accessibility contract around that persisted municipal discovery state; see
`docs/web-muni-09-accessibility.md`.

## Error shape

All services return a uniform `ApiError`:

```json
{
  "code": "SPOT_NOT_FOUND",
  "message": "Human-readable summary",
  "traceId": "correlation-id",
  "timestamp": "2026-06-09T10:00:00Z",
  "fieldErrors": [{ "field": "email", "message": "must not be blank" }]
}
```

Surface `traceId` in error UI for support. Use `ApiErrorAlert` or
`FriendlyApiErrorMessage`; do not hand-roll API error panels unless a page needs
additional local context.

## Not implemented yet

- Production-grade geocoding — both `/map` and `/upload` location search use the
  shared browser-side Nominatim typeahead (local-beta only); production should move it
  behind the backend or an SLA provider
- Reverse geocoding — clicking the map (or entering coordinates) never resolves back
  to an address; the address field is only ever filled from a chosen search suggestion
- Production tile provider (defaults to OpenStreetMap; configurable via env)
- Charting on the analytics dashboard (plain tables only)
- Mobile app
- Real push notifications (backend uses a placeholder; in-app only)
- Full backend-integrated E2E — mocked Playwright critical-flow coverage exists
  (`pnpm e2e`); flows against a real gateway/services are future work
- Dark mode (tokens/`darkMode: 'class'` are wired, but no dark screens exist yet)
