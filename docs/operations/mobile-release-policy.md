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

## Android release build

Decided 2026-12-10 (owner decisions D-G1 to D-G3); details in
`frontend/apps/mobile-v2/NATIVE-BUILD.md`.

1. **Signing.** A release build is signed with the upload key named by
   `PARKIO_RELEASE_STORE_FILE`, `PARKIO_RELEASE_STORE_PASSWORD`,
   `PARKIO_RELEASE_KEY_ALIAS` and `PARKIO_RELEASE_KEY_PASSWORD` (Gradle property or
   environment; the keystore never enters the repository) and stops when one is
   missing. The public debug key never signs a distributable build. The store track
   uses Play App Signing. A debug-signed release variant exists only for local
   verification (`-Pparkio.allowDebugSignedRelease=true`, application id
   `dev.parkio.mobilev2.localverify`) and is never distributed.
2. **Artefact.** The store artefact is the AAB (`:app:bundleRelease`). Release builds
   package `armeabi-v7a` and `arm64-v8a` only. R8 and resource shrinking are
   prepared and off; they are switched on after a signed-in smoke run of a shrunk build
   (scope in `NATIVE-BUILD.md`). That run passed on 2026-12-22 except for push, which
   needs the push setup first.
3. **Verified app links.** Prepared, off until the owner supplies the app signing
   certificate fingerprint and the Apple team id: then the web image is built with
   them and the mobile build gets `-Pparkio.appLinkHost=<web host>`.

## Feature flags per environment

Both apps bake their feature flags at build time: web from `VITE_*` build arguments, mobile from
the `EXPO_PUBLIC_*` values of its EAS build profile (`frontend/apps/mobile-v2/eas.json`). Each
mobile build profile enables the same features as the web build that serves the same backend
today (owner decision "align with web", 2026-11-30, applied in #679).

| Mobile build profile | Mirrors web build | API |
| --- | --- | --- |
| `development` | development: `frontend/apps/web/.env.example` | local gateway: `localhost:8080` on web, `10.0.2.2:8080` from the Android emulator |
| `preview`, `hosted-beta` | hosted-beta: `docker/web-hosted-beta.release-bake.env` | `https://api.parkio.dev/api/v1` on mobile, `https://app.parkio.dev/api/v1` on web |
| `production` | hosted-beta: `docker/web-hosted-beta.release-bake.env` | `https://api.parkio.dev/api/v1` on mobile, `https://app.parkio.dev/api/v1` on web |

Both addresses are the same API: Caddy proxies them to the same gateway with the same rules
(`web-same-origin-api.md`). Mobile builds stay on the API host.

`api.parkio.dev` runs the hosted-beta compose set today, so the `production` store build
(`EXPO_PUBLIC_APP_ENV=production`) uses the hosted-beta flags.

| Feature | Web flag | Mobile flag | development | hosted-beta | invite-production |
| --- | --- | --- | --- | --- | --- |
| Smart Return | `VITE_SMART_RETURN_ENABLED` | `EXPO_PUBLIC_SMART_RETURN_ENABLED` | on | on | on |
| Municipal parking discovery | `VITE_WEB_MUNICIPAL_DISCOVERY_ENABLED` | `EXPO_PUBLIC_MUNICIPAL_DISCOVERY_ENABLED` | off | on | on |
| Smart Parking Assistant | `VITE_SMART_PARKING_ASSISTANT_ENABLED` | `EXPO_PUBLIC_SMART_PARKING_ASSISTANT_ENABLED` | off | off | on |
| Public Explore | `VITE_PUBLIC_EXPLORE_ENABLED` | `EXPO_PUBLIC_PUBLIC_EXPLORE_ENABLED` | off | on | off |

The invite-production column is web only; no mobile profile mirrors it yet.

- **Product analytics in a mobile build.** Off in every profile. A build made with
  `run-android-release.mjs` collects only with `EXPO_PUBLIC_PRODUCT_ANALYTICS_VENDOR_ENABLED=true`,
  a project key in `EXPO_PUBLIC_POSTHOG_KEY` and an https address in `EXPO_PUBLIC_POSTHOG_HOST`, in
  the shell or in the gitignored `.env.<profile>` of that build. The script stops when the switch is
  on and one of the others is missing or wrong, and a successful build ends with a line that says
  whether analytics is on. It never prints the key. An EAS build or a direct `gradlew` call has
  neither check, and there Expo also reads `.env.local`, `.env.production` and the `.env` that the
  script leaves behind.

- **Build precondition: invite-production.** When invite-production replaces hosted-beta behind
  `api.parkio.dev`, switch the mobile `production` profile to the invite-production column
  before the next mobile build: in `eas.json`, in the `PROFILES` mapping of
  `frontend/scripts/release/check-release-flags.mjs`, and in the first table above.
  invite-production chooses Explore per deployment (`public_explore_mode`, see
  `docs/releases/PUBLIC-EXPLORE-CUTOVER-INPUTS.md`; the example's default is off). A mobile build
  follows that mode only through a new build.
- **PROD-MUNI-01** rejects municipal discovery in a web bundle built with
  `VITE_APP_ENV=production` (`scripts/prod-muni-01/`). No web build uses that environment today,
  and the mobile `production` profile mirrors hosted-beta, where municipal discovery is allowed
  on (WEB-MUNI-01A). Should a web `production` build be added, mirror its flags instead, municipal
  off included.
- **Public Explore also needs the server.** The gateway lists the anonymous Explore route as
  public only while `PARKIO_PUBLIC_EXPLORE_ENABLED=true`, and parking-service serves it only
  while its own flag is on.
  - With either off, both apps show Explore as unavailable. Mobile shows its "Herkese açık keşif
    şu anda kullanılamıyor." screen with sign-in, instead of an error whose retry cannot succeed,
    and makes no further request until the screen is opened again.
  - A build with the client flag off makes no anonymous Explore request, and its welcome, sign-in
    and sign-up screens offer no Explore entry.
- **Open defects these flags expose:** none from the parity audit of 2026-11-30 is still open.
  Check for new ones before a build.
- **Drift check.** `pnpm release:flags` (from `frontend/`, in Frontend CI) compares every mobile
  profile and the committed mobile env templates (`.env.example`, `.env.hosted-beta.example`)
  with the web build they mirror, and this flag table with the web builds. It fails on any
  difference, including a flag left unset. Its tests are `pnpm release:flags:test`.
- **Releases.** Changing these flags does not build or publish a mobile release. Building and
  publishing the mobile app stays a separate owner decision.

## Old versions of the app

An installed app stays on phones for years, and nothing on the server can teach it a new answer
later. The app therefore carries both halves of one rule from its first store build on:

- **It names itself.** Every request has `X-Parkio-Client-Version: <platform>/<version>+<build>`,
  for example `android/1.4.2+17`. The build number is the one to compare (`versionCode` on
  Android, the build number on iOS); the version is for people. A request with
  `X-Parkio-Client: mobile` and without this header comes from a test build older than the rule.
- **It knows one answer.** HTTP 426 with the error code `CLIENT_UPDATE_REQUIRED`, in the usual
  error body and on any request, leads to a page that asks for the update and, on Android, opens
  the app's page in Google Play. The page takes the place of every screen until the driver presses
  "Try again". The session and a started share stay. A 426 without the code, from a proxy for
  example, changes nothing.

No server sends this answer today. Before one does, the newer version has to be in the stores long
enough to be installed, on both platforms if the rule names both. A build older than this rule
shows such an answer as an ordinary error.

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
