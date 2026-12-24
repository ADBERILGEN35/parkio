# Parkio mobile-v2 — architecture notes

New Expo app implementing the **Pencil design system** (`docs/design/parkio-app-design.pen`, brief in
`PARKIO-DESIGN-BRIEF.md` §12) against the existing gateway API. Lives side by side
with the v1 app (`apps/mobile`); shares `@parkio/api-client`, `@parkio/types`,
`@parkio/validation`, `@parkio/geo`.

## Key decisions

- **Stack:** Expo ~56 / RN 0.85 / expo-router / TS strict / TanStack Query /
  zustand. Same dependency versions as v1 (proven in this workspace + Expo Go).
- **Late answers:** a sign-out cancels the queries, but a mutation runs on. Signed-in pages
  use `useSessionMutation` (`src/data`): it drops an answer that comes after its session has
  ended. ESLint refuses a bare `useMutation`.
- **Design tokens** (`src/theme/tokens.ts`) mirror the pen file variables 1:1;
  light is brand, dark is calm navy. `AppText` is the only text primitive
  (Inter, type scale, tabular numerals for countdowns).
- **i18n:** TR default, EN mirror — `src/i18n/translations.ts` typed key
  catalog; `en` is `Record<TranslationKey, string>` so parity is compile-checked.
- **Auth:** identical architecture to v1 — keystore-backed `tokenStorage`
  (sync in-memory cache + SecureStore mirror), single-flight refresh via
  `setRefreshHandler`, `X-Parkio-Client: mobile` body-token transport,
  `sessionEpoch` teardown guard. See `src/services/{api,auth,tokenStorage}.ts`.
- **Old versions:** every request names the installed app, for example
  `X-Parkio-Client-Version: android/1.4.2+17`. When the server answers any request with
  HTTP 426 and the code `CLIENT_UPDATE_REQUIRED`, the root layout shows
  `UpdateRequiredScreen` in place of the Stack; the session stays. The rule for the server
  is in `docs/operations/mobile-release-policy.md` ("Old versions of the app").
- **Map:** MapLibre GL JS inside a `react-native-webview` (key-free OSM raster,
  CSS-filtered to the calm pale basemap; dark filter in dark mode). DOM markers
  (≤50 spots by level policy) implement the exact pill+freshness-ring design
  with in-WebView countdown ticks. Bridge: `window.__parkio.*` inbound,
  `postMessage` outbound. One HTML builder serves map tab, location-adjust
  (center-pin mode), Smart Return home picker, and spot-detail mini map.
- **Freshness rings:** `react-native-svg`; remaining-life fraction =
  `(expiresAt − now) / (expiresAt − createdAt)`; color >66% blue, 33–66% amber,
  <33% red (`freshnessColor`).
- **Glass:** `expo-blur` + rgba fill + hairline border (`Glass` component);
  Android uses the translucent fallback automatically.
- **Share flow:** camera-first wizard; draft persisted via `shareDraftStore`
  (expo-file-system JSON) and resumable across cold starts. Photo is prepared
  with expo-image-manipulator (≤1600px JPEG), uploaded eagerly with progress /
  cancel / retry / offline queue; `MEDIA_NOT_READY`-style create failures retry
  with backoff while the ClamAV scan finishes. Address entry + center-pin map
  adjust + place search all set `addressText` / lat/lng / `manualLocationEdited`.
  A photo chosen more than 30 minutes ago is not published: it is dropped with the pin that the app
  itself placed for it, and the wizard asks for a new one (`isDraftPhotoTooOld`).
- **Place just left:** after "Ayrıldım" the map offers for five minutes to share that place
  (`PlaceJustLeftCard`). It is kept in memory only (`placeJustLeftStore`). A share that starts from the
  card has its pin there before the photo; a photo more than 30 minutes after "Ayrıldım" drops that pin.
- **Parked car:** "Park ettim" starts a record at the phone's position. When that is refused, missing,
  late or too rough, the driver marks the car on a map instead (`ParkHerePinPicker`), online only.
  While a record runs, the map shows it in a card and every other tab in a bar above the tab bar
  (`ParkedCarBar`), with the way back to the car.
- **Push:** backend `data.route` payloads target v1 route names; `ROUTE_MAP` in
  `src/services/pushNotifications.ts` translates them to v2 routes and role-guards
  staff targets. It looks up own entries only, so a payload such as `constructor` falls
  back to the notifications screen. Each tap is routed once (#686):
  - **Across restarts.** `addNotificationTapListener` skips a tap it has already routed,
    and clears the platform's last response. It also keeps the last 20 routed taps in
    `jsonStore` (`push-handled-taps`). On Android, a process killed in the background and
    recreated from Recents gets the same launch intent, so expo-notifications reports the
    old tap again. The root layout loads the stored taps (`loadHandledNotificationTaps`)
    before it subscribes.
  - **One listener.** The root layout keeps one listener for the app's lifetime, from the
    moment the Stack is mounted. It reads the roles as a tap opens, so a session refresh
    subscribes nothing again.
  - **Signed out.** A tap made while signed out or suspended is dropped, so it never opens
    for whoever signs in next. One made while the session is still being restored waits for
    the outcome.
- **Unread count:** `useUnreadNotificationCount` (`src/features/notifications/`) reads
  `GET /notifications/me/unread-count`, which counts all of the user's unread
  notifications, as web's badge does; the notifications list holds only the pages loaded
  so far. It shows on the Profile tab and on the Profile "Bildirimler" row ("99+" on the
  pill above 99, the exact count for a screen reader), and on the app icon through
  `setBadgeCountAsync` where the platform allows it. It is fetched again on every return
  to the foreground, when a push arrives while the app is open, after a mark-as-read, and
  with the notifications screen's list: when the screen opens, every minute while it is
  open, and on pull to refresh. "Tümünü okundu işaretle" is one
  `PATCH /notifications/me/read-all`, which marks every unread notification, the older ones
  the list has not loaded included, then fetches the list and the count again. It shows while the
  count is above 0, even when every notification in the list is read. The badge is cleared
  on sign-out. Pushes carry no badge number, so the icon count changes only while the app
  runs.
- **Notifications list:** the 50 most recent; "Daha eski bildirimleri göster" under it loads
  the 50 before them, page by page (`myNotificationsQueryOptions`, the helpers of
  `@parkio/api-client`'s `notification-pages.ts`). A refresh fetches every loaded page
  again. Against a server without paging the button is not offered.
- **Persistence:** non-sensitive JSON via `src/services/jsonStore.ts`
  (expo-file-system Files under `parkio-store/`); secrets only in SecureStore. The read-only copy of
  the running parking record is there too (`src/features/parking/parkedCarCopy.ts`): it is shown when
  the server cannot be reached, and goes at the end of the record and with the session (addition of
  2026-12-24 to PARKIO-ADR-PARKING-SESSION-OFFLINE-001).
- **Load states:** `useQueryScreen` (`src/components/feedback/QueryFailureState.tsx`)
  tells loading, offline, error and data apart for the query behind a screen. A query
  that starts offline is paused (`networkMode: 'online'`), not loading. A screen shows
  its empty state only for loaded data; offline and error show `QueryFailureState`
  with a retry, and a paused query also reloads by itself when the connection returns.
  A failure stays on the screen while the app asks again by itself (`useSteadyFailure`), so a
  screen reader says it once; that the content has come after all is said too (`useLoadedNews`).
  What the server has called gone (404) stays gone until an answer comes (`useGone`); the page of
  a spot first waits up to 3 s for whose spot it is (`useOwnerWait`).
  A cold start waits at most 5 s for the session refresh (`START_REFRESH_WAIT_MS`), then shows
  `session-restore`; the answer still counts when it comes, and no second refresh runs beside it.
- **Screen readers:** news that appears without a change of page is shown with `SpokenText`, or
  `Spoken` for several texts at once (`src/components/ui/Spoken.tsx`): a live region on Android,
  which iOS does not have, and an announcement there. Neither speaks from a page that another one
  covers. Countdowns, ages and percentages stay outside. A page that takes the place of another
  one without a route, as the end of sharing does, moves the reader to its title
  (`useReaderFocus`); one that a link puts there does it with `useTitleFocus`, which `ScreenHeader`
  and `AuthScreen` have. Every page has a heading: the three largest variants of `AppText` are one by
  themselves. A sheet over the map is made with `DragSheet`, the only file that may open
  `@gorhom/bottom-sheet`: the library names its sheets in English and hides what is in them on an
  iPhone. A `View` with children gets a name only together with `accessible`. The tests
  `readerSources` and `pageHeadings` read the sources and the routes for these rules.
- **List of the map:** "Liste" on both maps opens the results by distance in the map's place
  (`MapListFallback`), with the filters in use; the same button or Back returns to the map. Where
  the cards over the map reach down to the button, as on a small screen with large text, only a
  screen reader gets it (`useListButtonRoom`, `useScreenReaderOn`); a smaller one among the cards
  takes its place (`MapListEntry`). The same list stands in for a map that cannot be drawn.
- **Mock gateway:** `scripts/mock-gateway.mjs` (Node, no deps) implements the
  gateway contract with in-memory İzmir sample data for end-to-end dev/testing:
  `pnpm mock-gateway`, app `.env.local` points at `http://localhost:8080/api/v1`.

## Route map (expo-router)

```
app/
  index.tsx                    entry redirect (onboarding/auth/main/suspended)
  (onboarding)/ language → slides → permissions → welcome
  (auth)/ login register forgot-password check-email verify-email reset-password
  (main)/
    (tabs)/ map my-spots leaderboard profile   (+ share = raised center action)
    share/ (modal wizard: index=steps, camera)
    spots/[id]
    notifications impact reports smart-return suspended
    profile/ edit vehicle preferences change-password about
    moderation/ index [id] analytics
```

`(auth)/verify-email` and `(auth)/reset-password` are kept as targets for app links,
which do not exist yet (#688). The verification and reset emails link to the web app
only, so no screen in this app navigates to them, and they ask for no code: they act
on a `parkio-v2://verify-email?token=…` or `parkio-v2://reset-password?token=…` link,
and without a token they explain the email link and sign-in. Check-email and a sent
forgot-password lead to sign-in instead.

A link that arrives while a page is open opens no second one: the router gives the open page the new
address. A page that takes an id, a token or an e-mail address from its address, and keeps something
for it, is therefore exported through `onePagePer`: it starts afresh, and a screen reader goes to its
title. A push and the bell open a page of their own.

Tab bar is custom (`AppTabBar`): 5 slots, center "Paylaş" raised primary circle
opens the share source sheet, matching the pen design.
