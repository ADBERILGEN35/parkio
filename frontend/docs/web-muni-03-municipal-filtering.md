# WEB-MUNI-03 — Municipal Discovery Filtering

**Program:** WEB-MUNI  
**Package:** WEB-MUNI-03  
**Status:** Implementation complete — **WEB-MUNI-03A not started**  
**Scope:** Frontend only. No backend mutation. No deploy in this package.

## Goal

Allow users to filter the municipal facility layer on `/map` using fields already present on `GET /parking/facilities/nearby` responses.

## Feature flag

Reuses `VITE_WEB_MUNICIPAL_DISCOVERY_ENABLED` / `frontendConfig.features.municipalDiscovery`.

No additional feature flag.

## Filters (client-side only)

| Filter | Source field(s) | Values |
|--------|-----------------|--------|
| Availability | `availableSpaces`, counted only for live or aging occupancy | All / Available (`> 0`) / Unavailable (`=== 0`) / Unknown (`null`, or not live or aging) |
| Source | exact `sourceLabel` from the payload | Distinct labels present in results (e.g. IZUM / OSM strings as published) |
| Facility type | `facilityType` | `ON_STREET` / `OFF_STREET` / `UNKNOWN` when present |
| Provenance | non-empty `selectedFieldProvenanceSummary` | Optional “Has source information” chip |

- Nearby query params unchanged (`lat` / `lng` / `radius` / `limit`).
- Filters add no requests and no backend faceting. The nearby query itself polls every 30 s
  while the tab is visible and the municipal layer is shown (`DISCOVERY_REFETCH_INTERVAL_MS`,
  #669); a hidden layer sends no request.
- Source chips use **exact** backend labels — no fabricated İZUM/OSM groups.
- Availability does **not** infer from freshness or capacity alone. It follows the same
  occupancy presentation kind that decides whether the card and detail page show numbers
  (`municipalOccupancyPresentationKind`). Stale, unavailable, invalid or missing freshness
  is Unknown, even when a number is retained (#598).
- The bucket uses the map page's clock (#669): a cached LIVE or AGING answer whose observation
  is older than 15 minutes counts as stale, so it moves to Unknown when the card stops showing
  its numbers. The age starts from the server's class at the time the answer arrived
  (`municipalObservationAgeMs`): a reading the server just called LIVE is never stale on arrival,
  and a device clock that is minutes off moves a transition by at most the width of that class
  (5 minutes for LIVE).

## Map behaviour

Filtering narrows:

- municipal markers
- municipal sidebar list
- which facilities can be selected from the filtered layer

Community spots / filters / sort remain unchanged.

Selection resolves from the **unfiltered** municipal set so a selected facility can survive filter changes. Direct `/facilities/{id}` navigation is independent of map filter state.

## URL persistence

WEB-MUNI-07 adds canonical URL persistence for the stable municipal filter state. See
`web-muni-07-url-state-persistence.md` for:

- exact query-param names and defaults
- stale/invalid filter canonicalization
- `smartReturn=1` coexistence
- refresh/share/history semantics

## Rollback

1. Rebuild/redeploy web without this commit, **or**
2. Keep `VITE_WEB_MUNICIPAL_DISCOVERY_ENABLED=false` so municipal UI (including filters) never appears.

No database / API rollback.

## Acceptance checklist (implementation)

- [x] Pure filter helpers in `@parkio/geo` (`municipalDiscovery.ts`)
- [x] Filter chips in `MunicipalFacilityResults`
- [x] Map markers + sidebar use filtered list; community unaffected
- [x] Detail route unaffected by filter state
- [x] Accessibility: keyboard chips (`aria-pressed`), filter group label, live region for count
- [x] Unit tests (geo + results + MapPage)
- [x] Playwright smoke (flag-off: no municipal filter UI leak)
- [x] Docs

## Remaining limitations

- No clustering / search / sorting for municipal layer
- No URL-persisted filter state
- Source chip labels can be long (truncated with native `title`)
- Mobile out of scope
- Live availability often `unknown` for OSM-published inventory (backend semantics)
- Detail location map is WEB-MUNI-04 (`web-muni-04-municipal-detail-location.md`)
- Dual-inventory layer visibility is WEB-MUNI-05 (`web-muni-05-layer-visibility-controls.md`)
- Dual-inventory empty chrome / sheet CTA is WEB-MUNI-06 (`web-muni-06-dual-inventory-empty-chrome.md`)
- URL-backed municipal filter persistence is WEB-MUNI-07 (`web-muni-07-url-state-persistence.md`)

## Confirmations

- WEB-MUNI-03A not started
- No deployment
- No production change
- No backend mutation
- No API contract change
- No migration
- No linking
- No İZELMAN
