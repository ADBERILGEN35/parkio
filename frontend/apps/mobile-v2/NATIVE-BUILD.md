# mobile-v2 native ownership

Canonical Android release builds use the committed `android/` tree
(`scripts/run-android-release.mjs` -> Gradle; EAS `gradleCommand`
`:app:assembleRelease` / `:app:bundleRelease`). This is a
continuous-native project with a retained prebuild recipe, not CNG-on-EAS.

## Why expo-doctor's CNG check cannot pass

`expo-doctor` check
"Check for app config fields that may not be synced in a non-CNG project"
fails when both are true:

1. `android/` is present, so Expo classifies the app as a non-CNG / bare project.
2. `app.json` still contains CNG-managed fields: `orientation`, `icon`,
   `scheme`, `userInterfaceStyle`, `ios`, `android`, `plugins`.

Those `app.json` fields are the **prebuild recipe** for an operator-initiated
`expo prebuild` that regenerates `android/`. Gradle and EAS `gradleCommand`
do not re-apply them while `android/` exists. Deleting `android/` to silence
the checker would abandon the signed release surface (WP-07, local release,
hosted-beta APK). Removing the CNG fields would destroy the recipe needed to
regenerate native files. Waiting for Expo to change the check does not
reconcile ownership.

The doctor check therefore cannot represent the supported setup. CI does not
disable expo-doctor. `scripts/run-expo-doctor.mjs` accepts only that exact
20/21 CNG diagnostic (name plus native-folder/Prebuild text). Spawn errors,
unexpected exits, extra failed checks, or a changed output format fail closed.
The CNG finding is replaced by `scripts/assert-native-ownership.mjs`, which
cross-checks the committed `android/` tree against the retained `app.json`
recipe.

## Replacement gate

`assert-native-ownership.mjs` requires:

- committed `android/` with Gradle wrapper and `app` module
- `applicationId` / `namespace` = `app.json` `expo.android.package` =
  `dev.parkio.mobilev2`
- manifest scheme `parkio-v2`, `allowBackup=false`, portrait, and blocked
  `RECORD_AUDIO` / `SYSTEM_ALERT_WINDOW` removed
- `run-android-release.mjs` builds from `android/` via `gradlew`
- EAS `preview` / `hosted-beta` use `:app:assembleRelease`; `production`
  uses `:app:bundleRelease`
- every local `app.json` plugin path exists
- the `release` build type names the debug signing config only behind
  `-Pparkio.allowDebugSignedRelease=true`, which also sets the `.localverify`
  application id suffix; a release build without the upload key stops;
  `android/.gitignore` ignores `*.jks` / `*.keystore`
- release builds without an explicit ABI list package `armeabi-v7a,arm64-v8a`
- the verified app link filter claims exactly `/verify-email`,
  `/reset-password` and `/spots/…`

## Release signing

The public debug keystore (`android/app/debug.keystore`, the same file ships in
every copy of the `expo` npm package) never signs a distributable build: anyone
could sign an update of the same application id with it. `assembleRelease` /
`bundleRelease` read the **upload key** from four values, each a Gradle property
(`~/.gradle/gradle.properties` or `-P`) or an environment variable:

| Name | Value |
|---|---|
| `PARKIO_RELEASE_STORE_FILE` | absolute path of the upload keystore, outside the repository |
| `PARKIO_RELEASE_STORE_PASSWORD` | keystore password |
| `PARKIO_RELEASE_KEY_ALIAS` | key alias |
| `PARKIO_RELEASE_KEY_PASSWORD` | key password |

When one is missing the build stops with `Release signing is not configured:
missing …`. That includes the EAS release profiles (`preview`,
`hosted-beta`, `production`): set the four values as EAS secrets (the keystore as
a file secret) or build releases outside EAS; EAS-managed credentials alone no
longer pass. The store track uses Play App Signing: this key is the upload key,
Google holds the app signing key. Testers uninstall the earlier debug-signed
beta once, because the certificate changes.

Local verification of the release variant (R8, bundle inlining, start-up) without
the key: `-Pparkio.allowDebugSignedRelease=true`. That build is debug-signed and
installs as `dev.parkio.mobilev2.localverify`, next to (never over) the
distributed app. Never distribute it.

## ABIs, AAB and shrinking

- A release build packages `armeabi-v7a` and `arm64-v8a` only. Debug builds,
  the local verification build and any build given `-PreactNativeArchitectures`
  keep what they ask for (for example `-PreactNativeArchitectures=x86_64` for an
  emulator).
- The store artefact is the AAB (`:app:bundleRelease`, EAS `production`); Play
  serves each device its own ABI.
- R8 code shrinking and resource shrinking are prepared but **off** by default
  (`android/gradle.properties`; the libraries bring their own consumer keep rules,
  app rules go in `android/app/proguard-rules.pro`). Build a shrunk release with
  `-Pandroid.enableMinifyInReleaseBuilds=true
  -Pandroid.enableShrinkResourcesInReleaseBuilds=true`. Turn the default on only
  after a smoke run of such a build, signed in, has covered: sign-in and token
  storage (restart the app, still signed in); the map with a marker tap (WebView
  to app messages); the share wizard with the camera, the gallery picker and the
  photo resize up to the upload; notifications (permission, token registration,
  one delivered notification with its icon); and `adb logcat` without `FATAL` or
  `ReactNativeJS` errors.
- State of that run: everything but the push part passed on 2026-12-22, signed in,
  without a new keep rule (x86_64 emulator, Android 16, against a local backend).
  Token registration and a delivered notification are still missing: they need the
  push setup (`google-services.json`), which no build has yet. The emulator's camera
  gives a black picture in every build, so look at one real photo on a phone too.
- The barcode scanner of `expo-camera` was still in that build. Leaving it out takes two
  settings: `expo.camera.barcode-scanner-enabled=false` in `android/gradle.properties`,
  and `expo.autolinking.android.buildFromSource` in `package.json`. Expo links most of
  its libraries ready-made, this one with the scanner in it, and only a library that is
  compiled here reads our Gradle properties; `storeSettings.test.ts` fails when a
  ready-made one would have to. A shrunk x86_64 build with both settings passed on
  2026-12-24: no ML Kit library is left in `releaseRuntimeClasspath`, and the APK has
  45.1 MB instead of 52.2. Nobody has opened the camera page of such a build yet.

## Verified app links

`https://<web host>/verify-email`, `/reset-password` and `/spots/<id>` open the
app when it is installed. The intent filter (`autoVerify`) is merged from
`android/app/src/appLinks/AndroidManifest.xml` into the release build only when
the host is given: `-Pparkio.appLinkHost=<host>` or `PARKIO_APP_LINK_HOST`. The
iOS associated domain and the Android filter of a regenerated tree come from
`plugins/withVerifiedAppLinks.js` with the same variable. Android verifies the
claim against `https://<host>/.well-known/assetlinks.json`, which the web image
serves once it is built with the SHA-256 fingerprint of the app signing
certificate (Play App Signing); iOS reads
`/.well-known/apple-app-site-association` (Apple team id). Without those files
set the host must stay unset. Any other https link that reaches the app is
handed back to the browser (`app/+native-intent.tsx`).

Store version (`versionCode` / `versionName` in Gradle) is owned by
`android/`. `app.json` `version` is the JS/Expo identity and may differ
(today `0.1.2` vs `0.1.0`). Do not "fix" that by deleting native
files. Drivers read `versionName` in the store and on the About page: numbers
only, no working title after them. The About page adds the stage and the
environment in test builds; a store build (`EXPO_PUBLIC_APP_ENV=production`)
shows the version and build alone.

Do not delete `android/` to silence expo-doctor. Do not set
`continue-on-error` on the Mobile-v2 doctor step.
