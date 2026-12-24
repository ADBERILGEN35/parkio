# WP-07 Implementation Playbook

> Kept as history: the instructions of July 2026 for a work package that is done.

> **Status:** definitive / governance
> **Derived from:** `wp-07-engineering-specification.md`, WP-07 execution plan, repository conventions
> **Audience:** every engineer implementing WP-07
> **Rule:** if this playbook says "do X", do X. If it says "do not do Y", do not do Y.

---

## How to Use This Playbook

1. Find your PR chapter below.
2. Read every file listed in **Read Before Coding** before touching any code.
3. Follow the **Implementation Sequence** step-by-step, validating after each step.
4. Before requesting review, verify every item in **Evidence Required** and **Merge Checklist**.
5. Reviewers use the **Code Review Checklist** as a binary pass/fail gate.

---

# PR-1: `wp07/api-client-signal-support`

**Title:** `feat(api-client): forward AbortSignal on remaining read methods`

## 1. Objective

Add `{ signal?: AbortSignal }` to every read method in `@parkio/api-client` that mobile-v2 or web consumes but does not yet accept a signal parameter. This closes WP-07-8.1 from `WP-07-MOBILE.md` section 8.

This PR does NOT: add new API methods, change any method behavior, touch mobile-v2 or web callers, modify any backend service, or change method return types.

## 2. Repository Scope

| Area | Expected Changes |
|------|-----------------|
| `frontend/packages/api-client/src/*.ts` | Add `signal` to remaining read method signatures and forward to `fetch` |
| `frontend/packages/api-client/src/*.test.ts` | Add signal-forwarding assertions for newly modified methods |

No other packages, services, docs, or CI workflows change.

## 3. Read Before Coding

| File | Why |
|------|-----|
| `frontend/packages/api-client/src/parking.ts` | See the existing signal-forwarding pattern (S1-P0-01). `getActiveParkingSession` and `getParkingSessionHistory` already accept `{ signal }`. Replicate this exact pattern. |
| `frontend/packages/api-client/src/parking.session.test.ts` | See how signal forwarding is tested — the `AbortController` / `signal` assertion pattern. |
| `frontend/apps/mobile-v2/src/data/query-options/` | Identify which SDK read methods mobile-v2 calls to determine which need signal support. |
| `frontend/architecture/sprint-3/WP-07-MOBILE.md` section 8 | Confirms WP-07-8.1 scope: "Broaden signal support for moderation/admin SDK methods." |

## 4. Existing Pattern To Reuse

| Pattern | Location | Rule |
|---------|----------|------|
| Signal forwarding on read methods | `api-client/src/parking.ts` → `getActiveParkingSession({ signal })` | DO NOT reinvent. Copy the exact `options?: { signal?: AbortSignal }` parameter shape and `{ signal: options?.signal }` forwarding. |
| Signal test assertion | `api-client/src/parking.session.test.ts` | DO NOT reinvent test structure. Follow the same `AbortController` mock pattern. |

## 5. Files That Must NOT Change

| Protected Area | Why |
|----------------|-----|
| `frontend/packages/api-client/src/parking.ts` method bodies | S1-P0-01 is complete; do not alter existing session methods beyond adding signal where missing |
| Any backend service | PR-1 is frontend-only |
| `frontend/apps/web/src/` | Web changes belong in PR-3/PR-4 |
| `frontend/apps/mobile-v2/src/` | Mobile changes belong in PR-2 |

## 6. Implementation Sequence

**Step 1.** Audit all `api-client/src/*.ts` files. List every read method that mobile-v2 query-options call. Identify which already accept `{ signal }` and which do not.

**Step 2.** For each method missing signal, add `options?: { signal?: AbortSignal }` as the last parameter and forward `signal: options?.signal` to the underlying `fetch`/`client.get` call.

**Step 3.** For each modified method, add a unit test asserting that `signal` is forwarded to the fetch call. Follow the pattern in `parking.session.test.ts`.

**Step 4.** Run validation (see below).

## 7. Validation After Every Step

| After Step | Command | Must Pass |
|------------|---------|-----------|
| 2 | `pnpm --filter @parkio/api-client typecheck` | Yes |
| 3 | `pnpm --filter @parkio/api-client test` | Yes |
| 4 | `pnpm guardrails` | Yes |
| 4 | `pnpm --filter @parkio/api-client lint` | Yes |

## 8. Required Test Cases

| Case | Description |
|------|-------------|
| Happy path | Signal is forwarded to fetch for each newly-modified method |
| Abort | Calling `controller.abort()` cancels the request (existing pattern) |
| No signal | Calling method without signal still works (backward compat) |

## 9. Evidence Required

- `pnpm --filter @parkio/api-client test` exit 0 (screenshot or CI log)
- `pnpm --filter @parkio/api-client typecheck` exit 0
- `pnpm guardrails` exit 0
- `frontend-ci.yml` green

## 10. Code Review Checklist

- [ ] Every mobile-v2 query-option that calls a read method now has signal forwarded?
- [ ] Parameter shape is `options?: { signal?: AbortSignal }` (not positional)?
- [ ] Signal is forwarded with `signal: options?.signal` (not `options.signal`)?
- [ ] No method behavior changed beyond adding signal forwarding?
- [ ] No new exports added beyond what already exists?
- [ ] Tests follow the existing `parking.session.test.ts` pattern?
- [ ] No unrelated formatting changes?
- [ ] No changes to files outside `frontend/packages/api-client/`?

## 11. Merge Checklist

- [ ] `frontend-ci.yml` green
- [ ] `pnpm guardrails` green
- [ ] PR is squash-merged to `master`
- [ ] PR size < 100 LOC

## 12. Rollback Checklist

1. `git revert <sha>` on `master`.
2. No side effects: callers that do not pass signal continue to work identically.

## 13. Definition of Done

- AC-2 from specification: all `@parkio/api-client` read methods used by mobile-v2 accept `{ signal }`.
- `pnpm guardrails:wp07` exit 0.
- `pnpm --filter @parkio/api-client test` exit 0.

---

# PR-2: `wp07/mobile-upload-abort-test-and-closure`

**Title:** `test(mobile-v2): dedicated upload abort test + WP-07 formal closure`

## 1. Objective

Add a dedicated upload-abort unit test that verifies the AbortController is invoked on unmount/cleanup, closing WP-07-8.2. Update `WP-07-MOBILE.md` with a formal closure statement and date, closing the WP-07.1 sub-package.

This PR does NOT: change any production code, add new features, touch web or backend, or modify query-options.

## 2. Repository Scope

| Area | Expected Changes |
|------|-----------------|
| `frontend/apps/mobile-v2/src/features/share/__tests__/` or equivalent upload test location | New or extended test file for upload abort |
| `frontend/architecture/sprint-3/WP-07-MOBILE.md` | Add formal closure statement at end of document |

## 3. Read Before Coding

| File | Why |
|------|-----|
| `frontend/apps/mobile-v2/src/features/share/__tests__/` | Find the existing draft-upload cleanup test. The new test must be adjacent and complementary, not duplicative. |
| `frontend/apps/mobile-v2/src/features/media/hooks/` | Find the upload hook that uses AbortController. Understand the cleanup path. |
| `frontend/architecture/sprint-3/WP-07-MOBILE.md` section 8 | Confirms WP-07-8.2: "Dedicated upload abort unit test beyond draft-upload cleanup." |
| `frontend/apps/mobile-v2/src/features/spot-create/state/` | May contain upload state management with abort logic. |

## 4. Existing Pattern To Reuse

| Pattern | Location | Rule |
|---------|----------|------|
| Upload cleanup test structure | `mobile-v2/src/features/share/__tests__/` | DO NOT reinvent. Extend the existing test file or create a sibling in the same `__tests__/` directory using the same mocking pattern. |
| AbortController usage in upload hook | `mobile-v2/src/features/media/hooks/` | Test must verify the actual AbortController from the actual hook, not a reimplemented mock. |

## 5. Files That Must NOT Change

| Protected Area | Why |
|----------------|-----|
| Any production source file | This PR is test + doc only |
| `frontend/packages/api-client/` | Changed in PR-1 |
| `frontend/apps/web/` | Changed in PR-3/PR-4 |
| Any backend service | Not in scope |

## 6. Implementation Sequence

**Step 1.** Read the existing upload hook and identify the exact AbortController lifecycle (creation, forwarding to fetch, abort on unmount/cleanup).

**Step 2.** Write a focused unit test that: (a) renders/invokes the upload hook, (b) triggers cleanup/unmount, (c) asserts `controller.abort()` was called.

**Step 3.** Run mobile-v2 test suite.

**Step 4.** Add formal closure statement to `WP-07-MOBILE.md`: "## 9. Formal Closure\n\nWP-07 Mobile Application Foundation is formally closed as of YYYY-MM-DD. All section 8 production debt items have been addressed by WP-07.1."

**Step 5.** Run guardrails.

## 7. Validation After Every Step

| After Step | Command | Must Pass |
|------------|---------|-----------|
| 3 | `pnpm --filter @parkio/mobile-v2 test` | Yes |
| 5 | `pnpm guardrails:wp07` | Yes |
| 5 | `pnpm --filter @parkio/mobile-v2 typecheck` | Yes |
| 5 | `pnpm --filter @parkio/mobile-v2 lint` | Yes |

## 8. Required Test Cases

| Case | Description |
|------|-------------|
| Upload abort on unmount | AbortController.abort() is called when the component/hook unmounts during an active upload |
| Upload abort on navigation | If navigation triggers cleanup, abort fires |
| No abort if upload complete | Completed upload does not trigger spurious abort |

## 9. Evidence Required

- `pnpm --filter @parkio/mobile-v2 test` exit 0
- `pnpm guardrails:wp07` exit 0
- `mobile-ci.yml` green
- `WP-07-MOBILE.md` contains closure statement with date

## 10. Code Review Checklist

- [ ] Test verifies the actual AbortController from the production hook, not a reimplemented version?
- [ ] Test is in the appropriate `__tests__/` directory?
- [ ] No production code changes?
- [ ] `WP-07-MOBILE.md` closure statement includes date and references WP-07.1?
- [ ] No unrelated formatting changes?

## 11. Merge Checklist

- [ ] PR-1 is merged (signal methods exist for guardrails)
- [ ] `mobile-ci.yml` green
- [ ] `pnpm guardrails:wp07` green
- [ ] Squash-merged to `master`
- [ ] PR size < 80 LOC

## 12. Rollback Checklist

1. `git revert <sha>`.
2. Upload abort test removed; closure statement removed. No production impact.

## 13. Definition of Done

- AC-1: `WP-07-MOBILE.md` declares formal closure with date.
- AC-3: Upload abort has a dedicated unit test.
- `pnpm guardrails:wp07` exit 0.
- WP-07.1 sub-package is CLOSED.

---

# PR-3: `wp07/web-session-data-layer`

**Title:** `feat(web): ParkingSession query keys, options, cache cleanup`

## 1. Objective

Add canonical ParkingSession query keys to `keys.ts`, create query-options and mutation-options for the full session lifecycle (active, history, start, complete, cancel, delete), and integrate session roots into the existing `SessionQueryCacheSync` cleanup. This provides the complete data layer that PR-4 (UI) will consume.

This PR does NOT: add any UI, pages, routes, or components. It does not change the API client. It does not touch mobile-v2 or any backend.

## 2. Repository Scope

| Area | Expected Changes |
|------|-----------------|
| `frontend/apps/web/src/data/query-options/parking.ts` | Add mutation-options for start, complete, cancel, delete (query-options for active + history already exist) |
| `frontend/apps/web/src/data/mutation-options/` or inline in `parking.ts` | Session mutation options (start, complete, cancel, delete single, delete history) with cache invalidation |
| `frontend/apps/web/src/data/__tests__/` | Tests for mutation-options and cache invalidation |

**Note:** `parkingKeys.sessionsRoot()`, `parkingKeys.activeSession()`, `parkingKeys.sessionHistory()` already exist in `keys.ts`. `activeParkingSessionQueryOptions()` and `parkingSessionHistoryInfiniteQueryOptions()` already exist in `query-options/parking.ts`. `parkingKeys.sessionsRoot()` is already in `USER_SESSION_QUERY_ROOTS`. PR-3 scope is therefore **mutation-options only**.

## 3. Read Before Coding

| File | Why |
|------|-----|
| `frontend/apps/web/src/data/query-options/parking.ts` | **Already contains** `activeParkingSessionQueryOptions(sdk)` and `parkingSessionHistoryInfiniteQueryOptions(sdk, size)`. Study how they accept `sdk: ParkioSdk` and forward `{ signal }` from `queryFn`. Mutation-options must follow this same `sdk` parameter pattern. |
| `frontend/apps/web/src/data/keys.ts` | **Already contains** `parkingKeys.sessionsRoot()`, `activeSession()`, `sessionHistory(size)`, `sessionHistoryRoot()`. Mutation-options must use these keys for invalidation. |
| `frontend/apps/web/src/data/sessionQueryCache.ts` | **Already contains** `parkingKeys.sessionsRoot()` in `USER_SESSION_QUERY_ROOTS`. Cache cleanup on auth change already works. Do NOT duplicate. |
| `frontend/packages/api-client/src/parking.ts` | See session methods: `startParkingSession`, `completeParkingSession`, `cancelParkingSession`, `deleteParkingSession`, `deleteParkingSessionHistory`. Note: delete methods do NOT currently accept `signal` (mutations typically don't need it). |
| `docs/architecture/PARKING-SESSION-OFFLINE-DRAFT-DECISION.md` | Confirms online-only policy: do not implement offline mutation queues. |

## 4. Existing Pattern To Reuse

| Pattern | Location | Rule |
|---------|----------|------|
| Key factory | `web/src/data/keys.ts` | Session keys ALREADY EXIST. DO NOT add or rename keys. Use the existing `parkingKeys.activeSession()`, `parkingKeys.sessionsRoot()`, `parkingKeys.sessionHistoryRoot()` for invalidation in mutation-options. |
| Query-options / sdk pattern | `web/src/data/query-options/parking.ts` | Session query-options ALREADY EXIST. Follow the same `(sdk: ParkioSdk)` factory pattern for mutation-options. |
| `USER_SESSION_QUERY_ROOTS` | `web/src/data/sessionQueryCache.ts` | Session root is ALREADY in the array. DO NOT duplicate or create a new cleanup mechanism. |
| API client methods | `@parkio/api-client/src/parking.ts` | DO NOT make direct HTTP calls. All data access goes through `sdk.parkingApi.*` methods. |

## 5. Files That Must NOT Change

| Protected Area | Why |
|----------------|-----|
| `frontend/packages/api-client/` | Already complete (S1-P0-01 + PR-1) |
| `frontend/apps/mobile-v2/` | Mobile changes are in PR-1/PR-2 |
| Any backend service | PR-3 is frontend-only |
| Decision Engine / Authority files | Not in WP-07 scope |
| Gateway / auth configuration | Not in WP-07 scope |

## 6. Implementation Sequence

**Step 1.** Verify that `parkingKeys.sessionsRoot()`, `parkingKeys.activeSession()`, `parkingKeys.sessionHistory(size)`, and `parkingKeys.sessionHistoryRoot()` already exist in `keys.ts`. Verify that `activeParkingSessionQueryOptions(sdk)` and `parkingSessionHistoryInfiniteQueryOptions(sdk, size)` already exist in `query-options/parking.ts`. Verify that `parkingKeys.sessionsRoot()` is already in `USER_SESSION_QUERY_ROOTS`.

**Step 2.** Create mutation-option factories (in `query-options/parking.ts` or a new `mutation-options/parking.ts`) for: `startParkingSessionMutation(sdk)`, `completeParkingSessionMutation(sdk)`, `cancelParkingSessionMutation(sdk)`, `deleteParkingSessionMutation(sdk)`, `deleteParkingSessionHistoryMutation(sdk)`. Each must accept `sdk: ParkioSdk`, call the corresponding `sdk.parkingApi.*` method, and invalidate the correct keys via `onSuccess`.

**Step 3.** Validate: `pnpm --filter @parkio/web typecheck`.

**Step 4.** Invalidation rules: start → invalidate `parkingKeys.activeSession()`; complete/cancel → invalidate `parkingKeys.activeSession()` + `parkingKeys.sessionHistoryRoot()`; delete single → invalidate `parkingKeys.sessionHistoryRoot()`; delete history → invalidate `parkingKeys.sessionHistoryRoot()`.

**Step 5.** Write unit tests for: (a) each mutation-option calls the correct API method, (b) each mutation-option invalidates the correct keys on success.

**Step 9.** Full validation.

## 7. Validation After Every Step

| After Step | Command | Must Pass |
|------------|---------|-----------|
| 2 | `pnpm --filter @parkio/web typecheck` | Yes |
| 6 | `pnpm --filter @parkio/web typecheck` | Yes |
| 8 | `pnpm --filter @parkio/web test` | Yes |
| 9 | `pnpm guardrails` | Yes |
| 9 | `pnpm --filter @parkio/web lint` | Yes |

## 8. Required Test Cases

| Case | Description |
|------|-------------|
| Start mutation | Calls `sdk.parkingApi.startParkingSession()` and invalidates `parkingKeys.activeSession()` on success |
| Complete mutation | Calls `sdk.parkingApi.completeParkingSession()` and invalidates active + history keys |
| Cancel mutation | Calls `sdk.parkingApi.cancelParkingSession()` and invalidates active + history keys |
| Delete single mutation | Calls `sdk.parkingApi.deleteParkingSession()` and invalidates `parkingKeys.sessionHistoryRoot()` |
| Delete history mutation | Calls `sdk.parkingApi.deleteParkingSessionHistory()` and invalidates `parkingKeys.sessionHistoryRoot()` |

Note: active session query, history query, cache cleanup, and signal forwarding are already tested in existing `parking-session-options.test.ts`.

## 9. Evidence Required

- `pnpm --filter @parkio/web test` exit 0
- `pnpm --filter @parkio/web typecheck` exit 0
- `pnpm guardrails` exit 0
- `frontend-ci.yml` green

## 10. Code Review Checklist

- [ ] Keys follow the existing factory pattern in `keys.ts`?
- [ ] No ad-hoc string keys anywhere?
- [ ] Query-options forward `signal` using the established pattern?
- [ ] All data access goes through `@parkio/api-client` (no direct `fetch`/`axios`)?
- [ ] Mutation options invalidate the correct keys (not too many, not too few)?
- [ ] Session root is in `USER_SESSION_QUERY_ROOTS`?
- [ ] No UI, pages, or components added?
- [ ] Key hierarchy matches mobile-v2 for consistency?

## 11. Merge Checklist

- [ ] No dependency on PR-1 or PR-2 (independent)
- [ ] `frontend-ci.yml` green
- [ ] `pnpm guardrails` green
- [ ] Squash-merged to `master`
- [ ] PR size < 250 LOC

## 12. Rollback Checklist

1. `git revert <sha>`.
2. Web has no session data layer (current state). PR-4 must also revert if it was merged.

## 13. Definition of Done

- AC-5: Web ParkingSession uses canonical keys (already existed; mutation-options reference them).
- AC-6: Web session cache clears on logout/user switch (already works via `USER_SESSION_QUERY_ROOTS`).
- Session mutation-options exist and are tested. Query-options already existed.

---

# PR-4: `wp07/web-session-ui`

**Title:** `feat(web): ParkingSession UI — active banner, timer, start, lifecycle, history, deletion`

## 1. Objective

Render the ParkingSession lifecycle in the Web app: active session banner with timer, start/complete/cancel actions, session history list, and deletion. All backed by PR-3's data layer. Register the session route in the canonical route manifest.

This PR does NOT: change the data layer (PR-3), modify the API client, touch mobile-v2, change any backend, or add offline mutation support.

## 2. Repository Scope

| Area | Expected Changes |
|------|-----------------|
| `frontend/apps/web/src/pages/` | Session page/route or integration into existing map page |
| `frontend/apps/web/src/components/` | Session UI components (banner, timer, history list, deletion) |
| `frontend/apps/web/src/routing/route-manifest.ts` | Add session route to `ROUTE_IDS`, `ROUTE_COMPONENT_KEYS`, and `routeManifestEntries` |
| `frontend/apps/web/src/__tests__/` or co-located tests | Component and integration tests |

## 3. Read Before Coding

| File | Why |
|------|-----|
| `frontend/apps/mobile-v2/app/(main)/(tabs)/map.tsx` | See how mobile-v2 renders `ActiveParkingSessionBanner` in the map overlay. Web must provide equivalent UX. |
| `frontend/apps/mobile-v2/src/features/` parking-related components | See the mobile lifecycle UI to ensure Web parity. |
| `frontend/apps/web/src/data/query-options/parking.ts` (from PR-3) | The data layer this UI consumes. |
| `frontend/apps/web/src/routing/route-manifest.ts` | Understand the declarative route manifest: `ROUTE_IDS` constants, `ROUTE_COMPONENT_KEYS`, `routeManifestEntries` array. Session routes must add entries with `parentId: ROUTE_IDS.APPLICATION_SHELL`, `access: 'protected'`, `lifecycle: 'authenticated'`. |
| `frontend/apps/web/src/routing/create-app-router.tsx` | See how the manifest is compiled into react-router `RouteObject[]` with lazy loading. |
| `frontend/apps/web/src/components/` | Existing component patterns — style conventions, layout patterns, Tailwind tokens. |
| `docs/architecture/PARKING-SESSION-OFFLINE-DRAFT-DECISION.md` | Confirms online-only: no offline queue, no optimistic session creation. |
| `frontend/packages/ui/src/components/` | Shared UI components that may be reusable for session cards/badges. |

## 4. Existing Pattern To Reuse

| Pattern | Location | Rule |
|---------|----------|------|
| Route registration | `web/src/routing/route-manifest.ts` + `ROUTE_IDS` | DO NOT create ad-hoc route wiring. Add entry to `routeManifestEntries` with `ROUTE_IDS`, `parentId: APPLICATION_SHELL`, `access: 'protected'`, lazy component via `ROUTE_COMPONENT_KEYS`. |
| TanStack Query hooks | `web/src/data/query-options/` | Use `useQuery(activeParkingSessionQueryOptions())` and `useMutation(startSessionMutationOptions())` — do not call API client directly from components. |
| Design tokens | `web/src/styles/globals.css` + Tailwind config | Use existing Parkio V2 design tokens. DO NOT introduce new color constants or inline styles. |
| Component structure | Existing `web/src/components/` | Follow the same file naming, export conventions, and test co-location pattern. |

## 5. Files That Must NOT Change

| Protected Area | Why |
|----------------|-----|
| `frontend/apps/web/src/data/keys.ts` | Changed in PR-3 |
| `frontend/apps/web/src/data/query-options/` | Changed in PR-3 |
| `frontend/packages/api-client/` | Changed in PR-1 |
| `frontend/apps/mobile-v2/` | Not in scope |
| Any backend service | Not in scope |
| Decision Engine / Authority | Not in scope |

## 6. Implementation Sequence

**Step 1.** Create `ActiveParkingSessionBanner` component — renders active session with timer, shows start/complete/cancel actions based on session status.

**Step 2.** Validate: `pnpm --filter @parkio/web typecheck`.

**Step 3.** Create session history list component — renders paginated history with deletion action.

**Step 4.** Create session page/route (or integrate into existing map page per route manifest pattern).

**Step 5.** Register route in `routing/route-manifest.ts`: add to `ROUTE_IDS`, `ROUTE_COMPONENT_KEYS`, and `routeManifestEntries` with `parentId: ROUTE_IDS.APPLICATION_SHELL`, `access: 'protected'`, `lifecycle: 'authenticated'`.

**Step 6.** Validate: `pnpm --filter @parkio/web typecheck`.

**Step 7.** Write component tests: banner renders with active session, timer ticks, actions fire mutations, history list renders, deletion confirmation, empty state.

**Step 8.** Write integration test: route renders and loads active session query.

**Step 9.** Full validation.

## 7. Validation After Every Step

| After Step | Command | Must Pass |
|------------|---------|-----------|
| 2 | `pnpm --filter @parkio/web typecheck` | Yes |
| 6 | `pnpm --filter @parkio/web typecheck` | Yes |
| 8 | `pnpm --filter @parkio/web test` | Yes |
| 9 | `pnpm guardrails` | Yes |
| 9 | `pnpm --filter @parkio/web lint` | Yes |

## 8. Required Test Cases

| Case | Description |
|------|-------------|
| Active session banner | Renders when active session exists |
| No active session | Empty/start state renders when no active session |
| Timer | Timer increments correctly from session start time |
| Start | Start mutation fires with idempotency key |
| Complete/cancel | Respective mutations fire and invalidate cache |
| History list | Renders paginated sessions |
| Deletion | Confirmation dialog → delete mutation → cache invalidation |
| Empty history | Empty state renders when no history |
| Route rendering | Session route lazy-loads correctly |

## 9. Evidence Required

- `pnpm --filter @parkio/web test` exit 0
- `pnpm --filter @parkio/web typecheck` exit 0
- `pnpm guardrails` exit 0
- `frontend-ci.yml` green
- Manual UI verification screenshot showing active session banner and history

## 10. Code Review Checklist

- [ ] All data access via TanStack Query hooks from PR-3's data layer?
- [ ] No direct API client calls from components?
- [ ] No ad-hoc query keys or inline `queryKey` arrays?
- [ ] Route registered in `route-manifest.ts` via `ROUTE_IDS` + `routeManifestEntries` with lazy loading?
- [ ] Design tokens from Parkio V2 used (no inline colors/sizes)?
- [ ] Components follow existing naming and file structure conventions?
- [ ] Tests cover happy path, empty state, and error state?
- [ ] No hidden data-layer changes (those belong in PR-3)?
- [ ] No offline mutation queue or optimistic mutations?
- [ ] PR size < 400 LOC?

## 11. Merge Checklist

- [ ] PR-3 is merged (data layer exists)
- [ ] `frontend-ci.yml` green
- [ ] `pnpm guardrails` green
- [ ] Manual UI review approved
- [ ] Route ownership confirmed by Architecture reviewer
- [ ] Squash-merged to `master`

## 12. Rollback Checklist

1. `git revert <sha>`.
2. Web returns to pre-session state. Data layer from PR-3 can remain (no orphan risk).

## 13. Definition of Done

- AC-4: Web renders active ParkingSession and supports full lifecycle.
- Component tests pass.
- Route is in the manifest.

---

# PR-5: `wp07/parking-deletion-event-producer`

**Title:** `feat(parking): emit ParkingHistoryDeleted outbox event on session deletion`

## 1. Objective

When `ParkingSessionService.deleteSession()` or `deleteHistory()` executes a deletion, append a `ParkingHistoryDeleted` event to the outbox within the same database transaction. The event payload must be privacy-minimized (no coordinates, no idempotency keys). The event flows through the existing `ParkingOutboxRelay` to Kafka topic `parkio.parking.session`.

This PR does NOT: modify the consumer (that is PR-6), add new Kafka topics, add new Flyway migrations, change existing lifecycle events, change the DELETE endpoint behavior, or modify any frontend code.

## 2. Repository Scope

| Area | Expected Changes |
|------|-----------------|
| `services/parking-service/src/main/java/com/parkio/parking/domain/event/` | New `ParkingHistoryDeletedEvent.java` record (follows `ParkingSessionStartedEvent` pattern) |
| `services/parking-service/src/main/java/com/parkio/parking/application/ParkingSessionService.java` | Add `outbox.append()` call in `deleteTerminalSession()` and `deleteTerminalHistory()` |
| `services/parking-service/src/test/java/com/parkio/parking/application/` | Unit tests for event creation and privacy |
| `services/parking-service/src/test/java/com/parkio/parking/infrastructure/messaging/` | Wire format / contract test |

## 3. Read Before Coding

| File | Why |
|------|-----|
| `services/parking-service/src/main/java/com/parkio/parking/domain/event/ParkingSessionStartedEvent.java` | **Critical.** Existing events are Java **records** in `domain/event/`, not `infrastructure/messaging/`. They implement `ParkingEvent` interface, use a `static of(ParkingSession, Instant)` factory, and have a `static final String TYPE` constant. `ParkingHistoryDeletedEvent` must follow this identical pattern. |
| `services/parking-service/src/main/java/com/parkio/parking/domain/event/ParkingSessionCompletedEvent.java` | See how additional fields (e.g., `sessionDurationSeconds`) are computed in the factory. |
| `services/parking-service/src/main/java/com/parkio/parking/application/ParkingSessionService.java` — `deleteTerminalSession()` and `deleteTerminalHistory()` | The delete methods currently do NOT emit events. The outbox append must be added after the repository delete call, following the exact pattern: `outbox.append(ParkingHistoryDeletedEvent.of(..., now))`. Note: `deleteTerminalSession` returns `int` (affected rows) — only emit if `deleted > 0`. |
| `services/parking-service/src/main/java/com/parkio/parking/application/port/OutboxEventAppender.java` | The port interface: `void append(ParkingEvent event)`. The new event must implement `ParkingEvent`. |
| `services/parking-service/src/main/java/com/parkio/parking/infrastructure/messaging/ParkingOutboxRelay.java` | Routes `ParkingEvent.SESSION_AGGREGATE_TYPE` to topic `parkio.parking.session`. The relay is generic — no changes needed for a new event type. |
| `docs/architecture/PARKING-SESSION-DELETION-PRIVACY-DECISION.md` | Required reading. Defines what fields are allowed in deletion event payload. Specifically: no coordinates, no idempotency keys. |
| `docs/architecture/event-contracts.md` | See existing event wire format documentation (lines 306-405). The new event must be documented here in the same style. |

## 4. Existing Pattern To Reuse

| Pattern | Location | Rule |
|---------|----------|------|
| Domain event record | `domain/event/ParkingSessionStartedEvent.java` | DO NOT reinvent. `ParkingHistoryDeletedEvent` must be a Java record implementing `ParkingEvent`, with `static final String TYPE = "ParkingHistoryDeleted"` and a `static of(...)` factory. |
| Outbox append pattern | `ParkingSessionService.startSession()` → `outbox.append(ParkingSessionStartedEvent.of(saved, now))` | DO NOT create a separate transaction. Follow the exact `outbox.append(EventType.of(..., now))` call pattern within the existing method. |
| `OutboxEventAppender` port | `application/port/OutboxEventAppender.java` → `void append(ParkingEvent event)` | DO NOT create a new outbox mechanism. The adapter serializes to JSON and saves via JPA automatically. |
| `ParkingOutboxRelay` routing | `SESSION_AGGREGATE_TYPE` → `parkio.parking.session` | DO NOT modify the relay. It routes based on aggregate type. The new event must use `ParkingEvent.SESSION_AGGREGATE_TYPE`. |
| Wire format test | Existing event tests in `test/.../infrastructure/messaging/` | DO NOT reinvent. Follow the same serialization/deserialization assertion pattern. |

## 5. Files That Must NOT Change

| Protected Area | Why |
|----------------|-----|
| `V15__create_parking_sessions.sql` or any Flyway migration | No new migrations in WP-07 |
| `V7` outbox or `V10` idempotency migrations | Existing infrastructure; do not modify |
| Existing lifecycle event classes | `ParkingSessionStarted`, `ParkingSessionCompleted`, `ParkingSessionCancelled` are complete |
| `ParkingOutboxRelay` | Relay is generic and does not need changes for a new event type |
| Decision Engine / Authority files | Not in WP-07 scope |
| Shadow engine defaults | Not in WP-07 scope |
| Gateway security configuration | Not in WP-07 scope |
| Any frontend code | Producer is backend-only |

## 6. Implementation Sequence

**Step 1.** Create `ParkingHistoryDeletedEvent.java` as a Java record in `services/parking-service/src/main/java/com/parkio/parking/domain/event/`. It must implement `ParkingEvent`, have `static final String TYPE = "ParkingHistoryDeleted"`, and include fields: `eventId` (UUID), `sessionId` (UUID), `userId` (UUID), `deletedAt` (Instant), `deletionType` (String: "SINGLE" or "BULK"). NO coordinates, NO idempotency keys. Add a `static of(UUID userId, UUID sessionId, Instant deletedAt, String deletionType)` factory.

**Step 2.** Validate: `./gradlew :services:parking-service:compileJava`.

**Step 3.** In `ParkingSessionService.deleteTerminalSession()`: after the `sessions.deleteTerminalByIdAndUserId()` call, if `deleted > 0`, append `ParkingHistoryDeletedEvent.of(userId, sessionId, now, "SINGLE")` to outbox.

**Step 4.** In `ParkingSessionService.deleteTerminalHistory()`: after `sessions.deleteAllTerminalByUserId()`, append event(s) — per Product decision on single batch event vs per-row.

**Step 5.** Handle idempotency: `deleteTerminalSession` already returns 0 if nothing was deleted. Only emit when `deleted > 0`.

**Step 6.** Validate: `./gradlew :services:parking-service:compileJava`.

**Step 7.** Write unit tests: (a) single delete emits one event with correct fields, (b) bulk delete emits correct number of events, (c) replay of already-deleted session emits no event, (d) event payload contains no coordinates or idempotency keys.

**Step 8.** Write wire-format / contract test: (a) event serializes and deserializes correctly, (b) envelope wrapping is correct.

**Step 9.** Full validation.

## 7. Validation After Every Step

| After Step | Command | Must Pass |
|------------|---------|-----------|
| 2 | `./gradlew :services:parking-service:compileJava` | Yes |
| 6 | `./gradlew :services:parking-service:compileJava` | Yes |
| 8 | `./gradlew :services:parking-service:test` | Yes |
| 9 | `backend-ci.yml` equivalent: `./gradlew :services:parking-service:test` | Yes |

## 8. Required Test Cases

| Case | Description |
|------|-------------|
| Single delete → event | Deleting one session emits one `ParkingHistoryDeleted` |
| Bulk delete → events | Bulk delete emits correct count of events |
| Privacy fields | Event contains only `userId`, `sessionId`, `deletedAt`, `deletionType` — no coordinates, no idempotency keys |
| Idempotent replay | Delete of already-deleted session (0 rows affected) emits no event |
| Wire format | Event serializes/deserializes correctly through `EventEnvelope` |
| Same transaction | Event is in the same TX as the delete (mock outbox append is called inside `@Transactional`) |

## 9. Evidence Required

- `./gradlew :services:parking-service:test` exit 0
- `backend-ci.yml` green
- Privacy field assertions visible in test output

## 10. Code Review Checklist

- [ ] `ParkingHistoryDeleted` follows the exact same class structure as `ParkingSessionStarted`?
- [ ] Event payload contains ONLY `userId`, `sessionId`, `deletedAt`, `deletionType`?
- [ ] No coordinates in event payload?
- [ ] No idempotency keys in event payload?
- [ ] Outbox append is inside the same `@Transactional` boundary as the delete?
- [ ] Idempotent replay (0 rows) emits no event?
- [ ] No new Flyway migrations?
- [ ] No changes to existing lifecycle events?
- [ ] No changes to `ParkingOutboxRelay`?
- [ ] Wire format test exists?
- [ ] No changes to any frontend code?

## 11. Merge Checklist

- [ ] No dependency on other PRs (independent)
- [ ] `backend-ci.yml` green
- [ ] Product has approved deletion analytics scope (per S1-DEL-08 backlog note)
- [ ] Security reviewer has approved privacy fields
- [ ] Squash-merged to `master`
- [ ] PR size < 150 LOC

## 12. Rollback Checklist

1. `git revert <sha>`.
2. No deletion events emitted. Analytics consumer ignores unknown event types via DLT. No data loss.

## 13. Definition of Done

- AC-7: `ParkingHistoryDeleted` emitted on single and bulk delete.
- AC-8: Event payload contains no coordinates or idempotency keys.
- AC-10: Idempotent replay produces no duplicate event.
- `./gradlew :services:parking-service:test` exit 0.

---

# PR-6: `wp07/analytics-deletion-event-consumer`

**Title:** `feat(analytics): consume parking_history_deleted event`

## 1. Objective

Handle `ParkingHistoryDeleted` events in the analytics-service `ParkingSessionEventsKafkaConsumer`. On receipt: claim via inbox, increment `parking_session_history_deleted` counter metric, acknowledge. Malformed events follow the existing DLT (dead-letter topic) path. Update `docs/architecture/event-contracts.md` with the new event type.

This PR does NOT: modify the producer (PR-5), add new Kafka topics, add Flyway migrations, modify any frontend, or change existing event handling logic.

## 2. Repository Scope

| Area | Expected Changes |
|------|-----------------|
| `services/analytics-service/src/main/java/com/parkio/analytics/infrastructure/messaging/ParkingSessionEventsKafkaConsumer.java` | Add case for `parking_history_deleted` event type |
| `services/analytics-service/src/main/java/com/parkio/analytics/application/` | Ingestion handler for deletion metric |
| `services/analytics-service/src/test/java/com/parkio/analytics/infrastructure/messaging/` | Consumer unit test |
| `services/analytics-service/src/test/java/com/parkio/analytics/` integration tests | Testcontainers IT for round-trip |
| `docs/architecture/event-contracts.md` | Document `ParkingHistoryDeleted` wire format |

## 3. Read Before Coding

| File | Why |
|------|-----|
| `services/analytics-service/src/main/java/com/parkio/analytics/infrastructure/messaging/ParkingSessionEventsKafkaConsumer.java` | Consumer uses `switch (eventType)` on `ParkingSessionLifecycleMapper.WIRE_*` constants. It reads `eventType` from Kafka header or `EventEnvelope.eventType()`. The deletion handler MUST be a new `case ParkingSessionLifecycleMapper.WIRE_DELETED ->` block following the identical pattern: deserialize payload → validate → call `analyticsService.handleParkingSessionDeleted(payload)` → ack. |
| `services/analytics-service/src/main/java/com/parkio/analytics/application/ParkingSessionLifecycleMapper.java` | Defines wire constants (`WIRE_STARTED`, `WIRE_COMPLETED`, `WIRE_CANCELLED`) and canonical names. Add `WIRE_DELETED = "ParkingHistoryDeleted"` and `CANONICAL_DELETED = "parking_session_history_deleted"`. |
| `services/analytics-service/src/main/java/com/parkio/analytics/application/` | See how existing events are ingested via `analyticsService.handleParkingSession*()` methods. Follow the same application service method pattern. |
| `services/analytics-service/src/test/java/com/parkio/analytics/infrastructure/messaging/` | See existing consumer tests. Follow the same mock/assertion pattern. |
| `docs/architecture/event-contracts.md` | Understand the existing event documentation format. Add `ParkingHistoryDeleted` in the same style. |
| PR-5's `ParkingHistoryDeleted` class | Understand the exact wire format (fields, types) to consume. |

## 4. Existing Pattern To Reuse

| Pattern | Location | Rule |
|---------|----------|------|
| Event type dispatch | `ParkingSessionEventsKafkaConsumer` switch on `ParkingSessionLifecycleMapper.WIRE_*` constants | DO NOT reinvent. Add `case ParkingSessionLifecycleMapper.WIRE_DELETED ->` in the existing switch. Add `WIRE_DELETED` and `CANONICAL_DELETED` to `ParkingSessionLifecycleMapper`. |
| Inbox tryClaim | Consumer's existing `inbox.tryClaim()` call | DO NOT create a new deduplication mechanism. Use the existing inbox pattern. |
| DLT for malformed | Consumer's existing error handling | DO NOT change the DLT path. Unknown/malformed events must continue to use it. |
| Counter metric | Existing `parkio_analytics_events_ingested_total` metric with `event_type` label | DO NOT create a new metric name. Add a new label value `parking_session_history_deleted`. |

## 5. Files That Must NOT Change

| Protected Area | Why |
|----------------|-----|
| Existing event handlers in consumer | `ParkingSessionStarted/Completed/Cancelled` handling is complete |
| Inbox/outbox migrations | No new migrations in WP-07 |
| Kafka topic configuration | No new topics; existing `parkio.parking.session` |
| Producer code in parking-service | Changed in PR-5 |
| Any frontend code | Backend-only |
| Decision Engine / Authority | Not in scope |

## 6. Implementation Sequence

**Step 1.** Add `ParkingHistoryDeleted` wire type class in analytics-service messaging package (or reference from shared contract — follow existing pattern for how analytics-service defines its consumer-side event types).

**Step 2.** In `ParkingSessionEventsKafkaConsumer`, add a case for `parking_history_deleted`: inbox tryClaim → call application service → increment counter.

**Step 3.** Validate: `./gradlew :services:analytics-service:compileJava`.

**Step 4.** In analytics application service, add a method to handle deletion ingestion (increment counter metric).

**Step 5.** Write unit test: consumer dispatches `ParkingHistoryDeleted` to correct handler, counter increments, DLT not triggered.

**Step 6.** Write unit test: malformed deletion event (missing fields) goes to DLT.

**Step 7.** Write Testcontainers integration test: produce `ParkingHistoryDeleted` to Kafka → consumer ingests → counter incremented.

**Step 8.** Update `docs/architecture/event-contracts.md` with `ParkingHistoryDeleted` wire format.

**Step 9.** Full validation.

## 7. Validation After Every Step

| After Step | Command | Must Pass |
|------------|---------|-----------|
| 3 | `./gradlew :services:analytics-service:compileJava` | Yes |
| 7 | `./gradlew :services:analytics-service:test` | Yes |
| 9 | `./gradlew :services:analytics-service:test` | Yes |

## 8. Required Test Cases

| Case | Description |
|------|-------------|
| Happy path | Consumer ingests `ParkingHistoryDeleted` and increments counter |
| Inbox dedup | Duplicate event (same eventId) is claimed once, not double-counted |
| Malformed event | Missing required fields → DLT |
| Unknown event type | Unrecognized type → DLT (existing behavior, verify not broken) |
| Counter label | Metric has label `event_type="parking_session_history_deleted"` |
| Testcontainers round-trip | Produce to Kafka → consumer picks up → counter observed |

## 9. Evidence Required

- `./gradlew :services:analytics-service:test` exit 0
- `backend-ci.yml` green
- `docs/architecture/event-contracts.md` updated with `ParkingHistoryDeleted`

## 10. Code Review Checklist

- [ ] Handler follows the exact same pattern as existing event handlers in the consumer?
- [ ] Inbox tryClaim used for deduplication?
- [ ] DLT path unchanged for unknown/malformed events?
- [ ] Counter uses existing metric name with new label value?
- [ ] No new Kafka topics?
- [ ] No new Flyway migrations?
- [ ] `event-contracts.md` updated?
- [ ] Wire type matches PR-5's producer output?

## 11. Merge Checklist

- [ ] PR-5 is merged (producer exists)
- [ ] `backend-ci.yml` green
- [ ] Event contract documentation updated
- [ ] Squash-merged to `master`
- [ ] PR size < 120 LOC

## 12. Rollback Checklist

1. `git revert <sha>`.
2. Consumer sends `parking_history_deleted` events to DLT (existing behavior for unknown types). No data loss.

## 13. Definition of Done

- AC-9: Analytics consumer ingests deletion events and increments counter.
- R22 status changes from FAIL to PASS.
- `./gradlew :services:analytics-service:test` exit 0.
- `event-contracts.md` updated.

---

# PR-7: `wp07/mobile-release-signing-crash`

**Title:** `build(mobile-v2): release signing config + crash reporter integration`

## 1. Objective

Configure release signing for the mobile-v2 Android build via an environment-referenced keystore (never committed to Git). Integrate a crash reporting plugin (Sentry or equivalent) with release-symbol mapping. Verify on a physical device or production-shaped emulator.

This PR does NOT: publish to any app store, change any backend, modify web, add new features, or change the API client.

## 2. Repository Scope

| Area | Expected Changes |
|------|-----------------|
| `frontend/apps/mobile-v2/android/app/build.gradle` | Release signing config referencing env variables |
| `frontend/apps/mobile-v2/app.json` or `app.config.js` | Crash reporter plugin configuration |
| `frontend/apps/mobile-v2/scripts/` | Release build script (if not already present) |
| `frontend/apps/mobile-v2/.gitignore` | Ensure keystore patterns are ignored |

## 3. Read Before Coding

| File | Why |
|------|-----|
| `frontend/apps/mobile-v2/android/app/build.gradle` | Understand the current signing configuration. Release signing must be added to the existing `signingConfigs` block. |
| `frontend/apps/mobile-v2/app.json` or `app.config.js` | Understand the existing Expo config to add crash reporter plugin correctly. |
| `frontend/architecture/sprint-3/WP-07-MOBILE.md` section 8 | Confirms: "Store signing / push production builds (out of scope)" — but S1-P1-03 requires release signing for beta distribution. |
| `docs/planning/SPRINT-01-COMPLETION-BACKLOG.md` S1-P1-03 | Defines the acceptance criteria for release signing. |
| `.gitignore` at repository root and `mobile-v2/.gitignore` | Verify that keystore file patterns are already ignored. If not, add them. |

## 4. Existing Pattern To Reuse

| Pattern | Location | Rule |
|---------|----------|------|
| Expo build config | `app.json` / `app.config.js` | DO NOT restructure the config. Add crash reporter as a plugin in the existing plugins array. |
| Android signing config | `build.gradle` | Follow standard Android `signingConfigs.release` pattern referencing `PARKIO_KEYSTORE_PATH`, `PARKIO_KEYSTORE_PASSWORD`, `PARKIO_KEY_ALIAS`, `PARKIO_KEY_PASSWORD` env vars. |

## 5. Files That Must NOT Change

| Protected Area | Why |
|----------------|-----|
| Any backend service | Not in scope |
| `frontend/apps/web/` | Not in scope |
| `frontend/packages/api-client/` | Not in scope |
| Any Flyway migration | Not in scope |
| Decision Engine / Authority | Not in scope |

## 6. Implementation Sequence

**Step 1.** Add `signingConfigs.release` to `build.gradle` referencing environment variables for keystore path, password, key alias, key password.

**Step 2.** Ensure `.gitignore` excludes `*.keystore`, `*.jks`, and any release signing artifacts.

**Step 3.** Validate: `./gradlew assembleRelease` fails gracefully when env vars are not set (does not crash CI).

**Step 4.** Add crash reporter plugin (e.g., `sentry-expo` or equivalent) to `app.json`/`app.config.js`.

**Step 5.** Configure source map / symbol upload for release builds.

**Step 6.** With operator-provisioned keystore: build release APK/AAB.

**Step 7.** Inspect APK signature: verify CN != "Android Debug".

**Step 8.** Install on physical device or production-shaped emulator.

**Step 9.** Trigger a non-fatal crash → verify it appears in crash reporter dashboard without PII/coordinates.

**Step 10.** Record evidence: artifact hash, version, commit SHA, signer CN, verification date.

## 7. Validation After Every Step

| After Step | Command | Must Pass |
|------------|---------|-----------|
| 3 | `mobile-ci.yml` must not break (signing is release-only, CI uses debug) | Yes |
| 6 | Release build completes | Yes |
| 7 | `keytool -printcert` shows CN != "Android Debug" | Yes |
| 9 | Crash appears in dashboard | Yes |

## 8. Required Test Cases

| Case | Description |
|------|-------------|
| Signature verification | APK/AAB CN != "Android Debug" |
| Embedded config | API endpoint and profile values correct in built artifact |
| Crash delivery | Non-fatal event reaches crash reporter without PII |
| No secrets in Git | `git log --all -- '*.keystore' '*.jks'` returns empty |
| CI compatibility | `mobile-ci.yml` still passes (debug build unaffected) |

## 9. Evidence Required

- Signed artifact hash (SHA-256)
- `keytool -printcert` output showing release CN
- Crash reporter dashboard screenshot showing test event without PII
- Device test checklist (ParkingSession lifecycle works on release build)
- `git log --all -- '*.keystore' '*.jks'` output (must be empty)

## 10. Code Review Checklist

- [ ] Keystore path referenced via environment variable, not hardcoded?
- [ ] No keystore file committed to Git?
- [ ] No passwords or secrets in any committed file?
- [ ] `.gitignore` includes keystore patterns?
- [ ] CI (debug build) is not broken?
- [ ] Crash reporter configured without PII collection?
- [ ] Release build script is documented/scripted?

## 11. Merge Checklist

- [ ] PR-1 and PR-2 merged (WP-07.1 closed)
- [ ] Operator has provisioned signing keystore
- [ ] `mobile-ci.yml` green (debug build)
- [ ] Signed artifact evidence attached to PR
- [ ] Security reviewer approved credential handling
- [ ] Squash-merged to `master`

## 12. Rollback Checklist

1. `git revert <sha>`.
2. Revert to debug signing. Beta continues with debug builds.

## 13. Definition of Done

- AC-11: Release APK/AAB CN != "Android Debug".
- AC-12: Crash reporter delivers non-fatal without PII.
- R26 status changes from PARTIAL to PASS.

---

# PR-8: `wp07/hosted-beta-deploy-evidence`

**Title:** `evidence(sprint-01): hosted-beta deploy + ParkingSession smoke PASS`

## 1. Objective

Deploy immutable `sha-<gitsha>` images to azure-hosted-beta using existing `scripts/deploy-hosted-beta.sh`. Run `scripts/smoke-parking-session-hosted-beta.sh` and achieve exit 0. Record post-deploy evidence under `docs/evidence/sprint-01/`. Update `SPRINT-01-COMPLETION-BACKLOG.md` R22/R26/R27 statuses.

This PR does NOT: change any source code, add new features, modify any service, or change CI workflows. It is evidence-only.

## 2. Repository Scope

| Area | Expected Changes |
|------|-----------------|
| `docs/evidence/sprint-01/parking-session-hosted-beta/` | Smoke output log, HTTP response samples, deploy manifest |
| `docs/planning/SPRINT-01-COMPLETION-BACKLOG.md` | Update R22 → PASS, R26 → PASS, R27 → PASS |

## 3. Read Before Coding

| File | Why |
|------|-----|
| `scripts/deploy-hosted-beta.sh` | Understand the deploy process. Do not modify it. |
| `scripts/smoke-parking-session-hosted-beta.sh` | Understand the smoke test suite. Do not modify it. |
| `scripts/preflight-hosted-beta.sh` | Run this first — must exit 0 before deploying. |
| `docs/planning/SPRINT-01-COMPLETION-BACKLOG.md` | Find the R22/R26/R27 status entries to update. |

## 4. Existing Pattern To Reuse

| Pattern | Location | Rule |
|---------|----------|------|
| Deploy script | `scripts/deploy-hosted-beta.sh` | DO NOT modify. Run as-is. |
| Smoke script | `scripts/smoke-parking-session-hosted-beta.sh` | DO NOT modify. Run as-is. |
| Evidence directory | `docs/evidence/sprint-01/` | Follow existing directory structure for evidence artifacts. |

## 5. Files That Must NOT Change

| Protected Area | Why |
|----------------|-----|
| Any source code file | PR-8 is evidence-only |
| Any service | No code changes |
| Any CI workflow | No workflow changes |
| Any Flyway migration | No schema changes |
| Deploy or smoke scripts | Run existing scripts as-is |

## 6. Implementation Sequence

**Step 1.** Run `scripts/preflight-hosted-beta.sh` — must exit 0.

**Step 2.** Deploy using `scripts/deploy-hosted-beta.sh` with the current `master` SHA.

**Step 3.** Wait for all services to report healthy.

**Step 4.** Run `scripts/smoke-parking-session-hosted-beta.sh` — must exit 0.

**Step 5.** Verify deletion endpoints return 204 (not 500).

**Step 6.** Collect evidence: smoke log, HTTP response samples, deploy manifest (image SHA, commit, timestamp).

**Step 7.** Save evidence under `docs/evidence/sprint-01/parking-session-hosted-beta/`.

**Step 8.** Update `SPRINT-01-COMPLETION-BACKLOG.md`: R22 → PASS, R26 → PASS, R27 → PASS.

**Step 9.** Create PR with evidence files and status updates.

## 7. Validation After Every Step

| After Step | Command | Must Pass |
|------------|---------|-----------|
| 1 | Preflight exit code | 0 |
| 4 | Smoke exit code | 0 |
| 5 | HTTP 204 on DELETE endpoints | Yes |

## 8. Required Test Cases

| Case | Description |
|------|-------------|
| Lifecycle start | POST start returns 201 on hosted |
| Active session | GET active returns 200 with session on hosted |
| Conflict | POST start while active returns 409 on hosted |
| Complete/cancel | PUT complete/cancel returns 200 on hosted |
| History | GET history returns sessions on hosted |
| Delete single | DELETE session returns 204 on hosted |
| Delete history | DELETE history returns 204 on hosted |
| Smoke exit | Full smoke script exits 0 |

## 9. Evidence Required

- `scripts/preflight-hosted-beta.sh` exit 0 log
- `scripts/smoke-parking-session-hosted-beta.sh` exit 0 log
- HTTP response samples for all lifecycle operations
- Deploy manifest: image SHA, git commit, deploy timestamp
- Deletion endpoints return 204 evidence

## 10. Code Review Checklist

- [ ] No source code changes in this PR?
- [ ] Evidence files are under `docs/evidence/sprint-01/`?
- [ ] Smoke log shows exit 0?
- [ ] Deletion returns 204 (not 500)?
- [ ] Deploy manifest includes image SHA and git commit?
- [ ] `SPRINT-01-COMPLETION-BACKLOG.md` R22/R26/R27 updated to PASS?

## 11. Merge Checklist

- [ ] PR-5 and PR-6 merged (deletion event works)
- [ ] Operator Azure SSH access available
- [ ] Smoke exit 0 evidence attached
- [ ] Squash-merged to `master`

## 12. Rollback Checklist

1. Redeploy previous known-good image SHA using `scripts/deploy-hosted-beta.sh`.
2. ParkingSession feature is additive — previous image simply lacks it.

## 13. Definition of Done

- AC-13: `scripts/smoke-parking-session-hosted-beta.sh` exits 0 on hosted.
- AC-14: Deletion endpoints return 204 on hosted.
- AC-15: R22, R26, R27 updated to PASS.
- R27 status changes from FAIL to PASS.
- WP-07.5 sub-package is CLOSED.

---

# Global Implementation Rules

These rules apply to **every PR** in WP-07. Violation of any rule is grounds for review rejection.

## GR-1: No Scope Expansion

Do not add features, endpoints, events, migrations, or UI beyond what the PR chapter specifies. If you think something is missing, raise it in the PR description — do not implement it.

## GR-2: Repository-First

Every implementation decision must be backed by existing repository code, documentation, or ADRs. If you cannot point to a repository file that supports your approach, stop and ask.

## GR-3: Reuse Existing Patterns

Before creating any new helper, factory, DTO, event type, query key, cache mechanism, or test utility: search the repository for an existing implementation. If one exists, use it. Creating duplicates is a review rejection.

## GR-4: No Architectural Changes

Do not change:
- Service boundaries
- Kafka topic topology
- Database ownership
- Gateway routing rules
- Authentication/authorization flow
- Decision Engine placement or authority
- Shadow engine defaults or kill-switch behavior
- Flyway migration history

## GR-5: No Hidden Refactors

If a file needs refactoring, that is a separate PR. Do not mix refactoring with feature work. Do not "clean up" formatting in files you touch unless the formatting change is required by your feature.

## GR-6: No Unrelated Formatting

Do not reformat, reorder imports, or change whitespace in files beyond the lines you are functionally changing. Reviewers must see only the logical change.

## GR-7: One Logical Change Per PR

Each PR implements one PR chapter from this playbook. Do not combine chapters. Do not split a chapter into multiple PRs without Architecture approval.

## GR-8: Evidence Before Review

Do not request review until all evidence items in the PR chapter are satisfied. Attach evidence (CI logs, test output, screenshots) to the PR description.

## GR-9: CI Must Stay Green

Every PR must pass its designated CI workflow before merge. Do not merge with failing CI. Do not skip CI checks.

## GR-10: Guardrails Mandatory

Frontend PRs must pass `pnpm guardrails`. Mobile PRs must pass `pnpm guardrails:wp07`. Do not bypass or disable guardrails.

## GR-11: Rollback Always Possible

Every PR must be independently revertible via `git revert`. If your change creates a dependency that cannot be reverted without cascading failures, restructure it.

## GR-12: Small Reviewable Commits

Keep PRs within the LOC limits specified in each chapter. If you exceed the limit, split into smaller commits or raise with Architecture.

## GR-13: Branch Naming

Use `wp07/<pr-slug>` branch names as specified in the execution plan: `wp07/api-client-signal-support`, `wp07/mobile-upload-abort-test-and-closure`, etc.

## GR-14: Squash Merge

All PRs are squash-merged to `master`. One commit per PR for clean history and easy revert.

## GR-15: Privacy in Events

Any new Kafka event must be privacy-minimized per `PARKING-SESSION-DELETION-PRIVACY-DECISION.md`. No coordinates, no idempotency keys, no session content in event payloads.

---

# Common Implementation Mistakes

## Mistake 1: Creating New Query Keys Instead of Using Canonical `keys.ts`

**What happens:** Engineer creates ad-hoc inline `['parkingSession', 'active']` arrays in components instead of using `parkingKeys.activeSession()` from `keys.ts`.

**Why dangerous:** Cache invalidation breaks silently. When a mutation invalidates `parkingKeys.activeSession()`, the inline key is not invalidated. The UI shows stale data.

**How reviewers detect:** Search for raw `queryKey:` arrays in the diff. Every `queryKey` must reference a `keys.ts` factory function.

## Mistake 2: Making Direct HTTP Calls Instead of Using `@parkio/api-client`

**What happens:** Engineer calls `fetch('/api/v1/parking/sessions/...')` directly from a component or hook instead of using `parkingApi.startParkingSession()`.

**Why dangerous:** Bypasses contract validation, auth header propagation, error normalization, and signal forwarding. Creates a parallel API surface that drifts from the canonical client.

**How reviewers detect:** Search for `fetch(` or `axios(` or direct URL strings in the diff. All API access must go through imported `parkingApi.*` methods.

## Mistake 3: Touching Flyway Migrations

**What happens:** Engineer adds a `V16_*.sql` or modifies an existing migration.

**Why dangerous:** WP-07 specification explicitly states "No new Flyway migrations." All required tables exist. Changing migration history can break deployed environments.

**How reviewers detect:** Any file matching `**/db/migration/V*.sql` in the diff is an immediate rejection.

## Mistake 4: Changing Existing Lifecycle Event Payloads

**What happens:** Engineer adds a field to `ParkingSessionStarted` or changes the serialization of an existing event.

**Why dangerous:** Breaks the analytics consumer's deserialization. Existing deployed consumers expect the current wire format.

**How reviewers detect:** Any change to `ParkingSessionStarted.java`, `ParkingSessionCompleted.java`, or `ParkingSessionCancelled.java` is an immediate rejection.

## Mistake 5: Changing Shadow Engine Defaults or Authority

**What happens:** Engineer changes `enabled: false` to `enabled: true` on a shadow engine, or changes canary percentage from 0%.

**Why dangerous:** WP-05 governance tests enforce kill-switch defaults. Changing them bypasses the authority graduation process defined in WP-05.

**How reviewers detect:** Any change to shadow engine config files, authority tables, or canary percentages is an immediate rejection.

## Mistake 6: Adding Coordinates to Deletion Event Payload

**What happens:** Engineer includes `latitude`, `longitude`, or `location` in `ParkingHistoryDeleted`.

**Why dangerous:** Violates the deletion privacy decision. Coordinates are PII and must not appear in analytics events for deleted sessions.

**How reviewers detect:** Inspect `ParkingHistoryDeleted` field list. Only `userId`, `sessionId`, `deletedAt`, `deletionType` are allowed.

## Mistake 7: Duplicating DTOs Between Services

**What happens:** Engineer copies a DTO class from parking-service into analytics-service (or vice versa) instead of defining a consumer-side wire type.

**Why dangerous:** Creates coupling between services. Each service owns its own representation of external events.

**How reviewers detect:** Search for identical class names across service boundaries. Each service must define its own consumer-side or producer-side event type independently.

## Mistake 8: Breaking Service Ownership Boundaries

**What happens:** Engineer modifies `parking-service` code in a PR that is supposed to only touch `analytics-service` (or vice versa).

**Why dangerous:** Violates the repository zone separation that enables parallel work. Creates unexpected merge conflicts.

**How reviewers detect:** Check the PR chapter's **Repository Scope**. Any file outside the specified scope is a rejection.

## Mistake 9: Using `options.signal` Instead of `options?.signal`

**What happens:** Engineer forwards signal with `options.signal` (no optional chaining), causing a runtime error when no options are passed.

**Why dangerous:** Every existing caller that does not pass options will crash.

**How reviewers detect:** Search for `options.signal` without `?.` in the diff. All signal forwarding must use `options?.signal`.

## Mistake 10: Committing Signing Keystore to Git

**What happens:** Engineer adds `release.keystore` or `release.jks` to the repository.

**Why dangerous:** Signing credentials must never enter source control. Even after removal, they persist in Git history.

**How reviewers detect:** `git diff --stat` shows any `.keystore` or `.jks` file. Immediate rejection. Run `git log --all -- '*.keystore' '*.jks'` to verify history is clean.

## Mistake 11: Creating New Cache Cleanup Mechanisms

**What happens:** Engineer creates a new `useEffect` that clears session queries on logout instead of adding session roots to the existing `USER_SESSION_QUERY_ROOTS` array.

**Why dangerous:** Creates a parallel cleanup path that can drift from the canonical mechanism. Future auth changes may not trigger the custom cleanup.

**How reviewers detect:** Search for `queryClient.removeQueries` or `queryClient.invalidateQueries` outside the canonical `SessionQueryCacheSync`. All cache cleanup must go through `USER_SESSION_QUERY_ROOTS`.

## Mistake 12: Adding Offline Mutation Queue

**What happens:** Engineer implements optimistic mutations with a retry queue for ParkingSession start/complete.

**Why dangerous:** Explicitly deferred per `PARKING-SESSION-OFFLINE-DRAFT-DECISION.md`. Online-only is the accepted policy.

**How reviewers detect:** Any `persistQueryClient`, `onMutate` with rollback, or custom retry queue in session mutations is a rejection. Mutations must fail cleanly when offline.

---

*End of WP-07 Implementation Playbook*
