# Mobile release policy

**Status:** active
**Owner:** Parkio release engineering
**Last reviewed:** 2026-11-30

## Release target

`frontend/apps/mobile-v2` is the **canonical, supported Mobile application** and the
only mobile release artifact. This restates what `frontend/README.md` ("Mobile
foundation (WP-07)") already declares: *"Canonical Mobile app is `apps/mobile-v2`
(legacy `apps/mobile` is not the production target)."*

`frontend/apps/mobile` is **deprecated**. It is retained in the repository for
reference during retirement (screens and services are still being ported), it is
not built for distribution, and it is not part of any release or hosted-beta
rollout.

| App | Package | Release target | CI status |
|---|---|---|---|
| Mobile-v2 | `@parkio/mobile-v2` | yes — canonical | **blocking** (Mobile CI) |
| Mobile (legacy) | `@parkio/mobile` | no — deprecated | advisory (Mobile CI, `continue-on-error`) |

## CI consequences

1. **Mobile CI / `mobile-v2-checks` is blocking.** Typecheck, lint, the focused
   WP-07 + Task-08 suites, and the full jest suite must pass for a release to
   proceed.
2. **Mobile CI / `mobile-legacy-checks` is advisory.** It still runs on every
   qualifying change so retirement debt stays visible, but a deprecated app must
   not block releases of the canonical apps. It is marked `continue-on-error:
   true` and its job name carries the `(advisory)` suffix.
3. **Frontend CI does not run the Expo/React Native apps.** The aggregate
   `pnpm -r` typecheck/lint/test/build steps exclude `@parkio/mobile` and
   `@parkio/mobile-v2`, because:
   - a blocking legacy copy in Frontend CI would silently contradict rule 2, and
   - running the mobile-v2 jest suites twice in parallel with the web suites only
     added runner contention, which surfaced as React Native Testing Library
     `waitFor` timeouts (see `docs/operations/security-findings-2026-07-25.md`
     sibling triage notes in the rollout manifest).

   No coverage is lost: every excluded script runs in Mobile CI, where mobile-v2
   is blocking.

## Feature flags per environment

Both apps bake their feature flags at build time: web from `VITE_*` build arguments, mobile from
the `EXPO_PUBLIC_*` values of its EAS build profile (`frontend/apps/mobile-v2/eas.json`). Each
mobile build profile enables the same features as the web build of the same environment (owner
decision, 2026-11-30, #679).

| Environment | Web build | Mobile build profiles | API |
| --- | --- | --- | --- |
| development | `frontend/apps/web/.env.example` | `development` | local gateway: `localhost:8080` on web, `10.0.2.2:8080` from the Android emulator |
| hosted-beta | `docker/web-hosted-beta.release-bake.env` | `preview`, `hosted-beta` | `https://api.parkio.dev/api/v1` |
| invite-production | `docker/.env.invite-production.example` | `production` | `https://api.parkio.dev/api/v1` |

Mobile has no `invite-production` app environment; its `production` store build
(`EXPO_PUBLIC_APP_ENV=production`) is that environment's client.

| Feature | Web flag | Mobile flag | development | hosted-beta | invite-production |
| --- | --- | --- | --- | --- | --- |
| Smart Return | `VITE_SMART_RETURN_ENABLED` | `EXPO_PUBLIC_SMART_RETURN_ENABLED` | on | on | on |
| Municipal parking discovery | `VITE_WEB_MUNICIPAL_DISCOVERY_ENABLED` | `EXPO_PUBLIC_MUNICIPAL_DISCOVERY_ENABLED` | off | on | on |
| Smart Parking Assistant | `VITE_SMART_PARKING_ASSISTANT_ENABLED` | `EXPO_PUBLIC_SMART_PARKING_ASSISTANT_ENABLED` | off | off | on |
| Public Explore | `VITE_PUBLIC_EXPLORE_ENABLED` | `EXPO_PUBLIC_PUBLIC_EXPLORE_ENABLED` | off | on | off |

- **Public Explore also needs the server.** The gateway lists the anonymous Explore route as
  public only while `PARKIO_PUBLIC_EXPLORE_ENABLED=true`, and parking-service serves it only
  while its own flag is on.
  - With either off, both apps show Explore as unavailable. Mobile shows its "Herkese açık keşif
    şu anda kullanılamıyor." screen with sign-in, instead of an error whose retry cannot succeed.
  - A build with the client flag off makes no anonymous Explore request.
- **invite-production Explore** is chosen per deployment (`public_explore_mode`, see
  `docs/releases/PUBLIC-EXPLORE-CUTOVER-INPUTS.md`); the example's default is off. Turning it on
  there is a web rebuild, and for mobile a new `production` build with the flag on.
- **Drift check.** `pnpm release:flags` (from `frontend/`, in Frontend CI) compares every mobile
  profile with its web build, and this table with both. It fails on any difference, including a
  profile that leaves a flag unset. Its tests are `pnpm release:flags:test`.
- **Releases.** Changing these flags does not build or publish a mobile release. Building and
  publishing the mobile app stays a separate owner decision.

## Retiring legacy mobile

Deletion is intentionally **out of scope** of this policy — the port is not
finished. When it is, retirement means: remove `frontend/apps/mobile`, drop the
`mobile-legacy-checks` job, and remove the legacy path filters from Mobile CI.
Until then, advisory failures in legacy mobile are tracked as retirement debt, not
release blockers.

## Applies to

- `v1.0.0-rc3` and later releases.
- `v1.0.0-rc2` predates the policy being written down; the same intent was already
  documented in `frontend/README.md`.
