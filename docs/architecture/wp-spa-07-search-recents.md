# WP-SPA-07 — Destination Search and Recents

## Purpose

Provide the full-stack foundation for authenticated destination search composition,
destination confirmation, recent destinations, and recently used parking — without
building the final web/mobile assistant UI (WP-SPA-08 / WP-SPA-09).

## Ownership

| Concern | Owner |
|---------|-------|
| Recent destinations persistence | `user-service` |
| Recently used parking persistence | `user-service` |
| Geocoding | `parking-service` (unchanged) |
| Recommendations / ranking | `parking-service` (unchanged) |
| Search composition | **Client-side** pure utility (`composeDestinationSearch`) |

### Strategy

**Strategy A** — user-service owns recents; clients compose Saved Places + favourite
destinations + recents + geocoding via shared pure logic. No new cross-service
aggregation endpoint (avoids cyclic user↔parking coupling).

## Recent destination semantics

- Written **only** after explicit confirmation (`POST /api/v1/places/recents/destinations`).
- Not raw search history, keystrokes, geocoder impressions, SavedPlace, or favourites.
- Repeat confirmation updates `lastUsedAt` / `useCount` and refreshes **label/subtitle**
  only (coordinates, source, PlaceIdentity, duplicateKey stay identity-stable).

## Recently-used parking trigger policy

| Trigger | v1 status |
|---------|-----------|
| Explicit `POST /api/v1/places/recents/parking` | Supported contract |
| Successful `ParkingSession` create / Park here | **Deferred** — wire in WP-SPA-08/09/11 |
| Open in Maps / Navigate deep-link | Not a history write |
| Candidate impression / detail open | Never |

Clients must call `recordRecentParking` only from an explicit user action.
No speculative auto-wiring in this package.

## Target-kind policy

v1 supports `MUNICIPAL_FACILITY` only. Community spots deferred until spot
lifecycle IDs are durable enough for history references.

Inactive/deleted facilities: history rows remain until user delete or retention
prune; clients hydrate live facility state separately.

## Schema

Flyway `V18__create_recents.sql`:

- `recent_destinations` — Destination snapshot + `duplicate_key` + use counters
- `recent_parking` — reference-only (`target_kind`, `target_id`) + use counters

Unique: `(user_profile_id, duplicate_key)` / `(user_profile_id, target_kind, target_id)`.

## Retention

Configurable count-based limits (default **20** each):

```yaml
parkio.spa.recents.enabled: false
parkio.spa.recents.destination-limit: 20
parkio.spa.recents.parking-limit: 20
```

After successful upsert, oldest-by-`lastUsedAt` rows beyond the limit are pruned.
Clear-all endpoints delete real rows. Saved Places / favourites are never pruned.

## APIs

### Recent destinations

- `GET    /api/v1/places/recents/destinations`
- `POST   /api/v1/places/recents/destinations` — confirm/upsert
- `DELETE /api/v1/places/recents/destinations/{id}`
- `DELETE /api/v1/places/recents/destinations` — clear all (idempotent)

### Recently used parking

- `GET    /api/v1/places/recents/parking`
- `POST   /api/v1/places/recents/parking` — record use
- `DELETE /api/v1/places/recents/parking/{id}`
- `DELETE /api/v1/places/recents/parking` — clear all

Authenticated via gateway `X-User-Id`. Flag off → `RECENTS_DISABLED` (404).
Cross-user id access → `*_NOT_FOUND` (404).

## Confirmation boundary

API-client: `placesApi.confirmRecentDestination(destination)`.

- Sends canonical Destination fields only (no raw query).
- Does **not** call Recommendations inside the client.
- Clients call `parkingApi.recommendParking` separately after confirmation.

## Search composition

Sources / groups: `SAVED_PLACE` | `FAVOURITE_DESTINATION` | `RECENT_DESTINATION` | `GEOCODING`.

Blank / short query (&lt; geocode min, default 3): HOME → WORK → CUSTOM → favourites →
recents (no geocoding section).

Active query: matching saved → favourites → recents → geocoding.

Cross-source dedupe: PlaceIdentity, else 5-decimal coordinate key.
Priority: SavedPlace &gt; favourite &gt; recent &gt; geocoding.
Label-only matches do **not** merge. Turkish matching via `tr-TR` case fold.

## Geocoding behavior

Authenticated contract: `GET /api/v1/geocoding/search?q=&limit=&lat=&lng=` (q 3–256,
limit 1–10, default 5).

Anonymous Public Explore companion (R6G-A): `GET /api/v1/public/geocoding/search`
gated by `PARKIO_PUBLIC_EXPLORE_ENABLED`, reuses the same `GeocodingService` →
Nominatim path, accepts only `q`, `limit`, `lat` + `lng` (any other or repeated
parameter is 400), returns `{ results: GeocodeResult[] }`,
no saved/favourites/recents, IP rate-limited separately (`public-geocoding-ip`,
1/s burst 5). Provider remains server-side
([ADR-014](adr/ADR-014-place-search-through-the-gateway.md)).

Nominatim allows one request a second for all of Parkio, so nobody may take them all. Anonymous searches
together get at most one request every two seconds, and only while no other search waits. Each account gets
three at once and then one every two seconds too. A search of an account waits for its turn, two seconds at most
for each request; it sends a second one when nothing was found and a slip in a known name can be put right.
A newer search of the same account takes its place, because both apps drop the older search while somebody
types. A search that gets no request is answered like one that the provider refused: 200 without places and
`degraded: true`. Answers from the cache cost nothing; both routes read the same entries, and an anonymous
answer stays there for 1 hour instead of 24.

Near point (#811, both endpoints, optional): `lat` + `lng` name the point to prefer,
usually the visible map's centre. Both or neither, each a plain decimal (no `+`,
exponent, hex, type suffix, `NaN` or `Infinity`), lat −90…90, lng −180…180, else
400. The server rounds the point to 1 decimal (~10 km) and sends Nominatim a
`viewbox` reaching ~50 km from it with `bounded=0`: places around it rank higher,
places elsewhere are still returned. `countrycodes=tr` and `accept-language` are
unchanged. Redis key: `geo:v4:<country codes>:<language>:<limit>:<query>` without a point,
`geo:v4:<country codes>:<language>:near:<lat>,<lng>:<limit>:<query>` with one (v2 since results carry
an optional `province`, v3 since the key holds the two settings, so a changed setting is not answered
from older entries, v4 since results are chosen and named as below).
Response shape is unchanged apart from that optional field and the two of a car park (below).

Car parks of the cities (İZUM, İZELMAN, İSPARK) are searched by name first: at most three, `kind: "CAR_PARK"`
with a `facilityId`, before the places and inside `limit`. Only what the caller's own lists publish is searched;
car parks of OpenStreetMap come from the provider, whose data that is. Every typed word must stand in the name,
or be the district or the province: folded (`FoldedText`), whole or as a beginning, with one slip forgiven in a
word of five letters or more. Words that car parks share ("otopark", "katlı", "zemin altı", "caddesi") find none
alone. Part of a name counts within 50 km of the near point, a whole name anywhere. When the whole name of a car
park within those 50 km is typed with a word that says so ("Bostanlı Katlı Otopark"), the provider is not asked.
Without a near point it always is: the person may be in the other city, where a place of that name can lie.
The names are read once a minute and kept in memory; without the database the search for places goes on.

Districts and quarters stand in `geocoding/known-places.txt`. One of them alone finds places only. A text for
which the provider knows nothing and no car park matches is asked once more with a slip in such a name put right
("Alsncak") and without the vehicle of a station ("Taksim metro"): the lines are left out (below), and the
provider rarely has the station under that name.

What comes back of the provider's answer: pieces of railway, metro and tram lines are left out, because
their point lies anywhere on the line; stations and stops of trains stay. The provider is asked for its
most (40) and the answer is cut to `limit` afterwards, since the pieces of one line can fill the first
sixteen places. Bus stops and fountains come last, and not at all when a settlement of the same name lies
in the same province ("Çeşme"). A place without a name of its own is called by the first part of its
address ("Akasya AVM"), a house by street and number ("Bağdat Caddesi 250").

Web sends the centre of the map as the user sees it from `/map` and `/explore`,
rounded to 1 decimal: the search or "use my location" centre until the user pans,
then wherever the map settled (MapLibre `moveend`). Panning does not move the
parking search's centre. Web asks for 10 candidates, drops repeats, lists places
within 50 km of that point first and shows 5. Other searches (e.g. upload) send no
point. Mobile-v2 sends no point yet; the api-client's `near` argument is optional.

Client foundations reuse existing debounce patterns (web ~350ms, mobile-v2 ~300ms)
and RQ cancellation/`signal` / stale guards. No geocode call for blank query.

## Privacy / security

- Private user history; no public recents APIs.
- Public destination geocoding is stateless place/address search only (no account history).
- A geocoding near point can be the user's position or saved home, so it leaves the
  browser, and reaches Nominatim and the Redis key, only rounded to ~10 km.
- Metrics and traces of the Nominatim call record the path only (`uri=/search`,
  `http.url` without query): no search text, no near point.
- No raw query persistence by default.
- No labels/coordinates in routine application logs for confirm/record.
- Individual delete + clear-all.
- User-session query roots include `placesKeys.all` (cleared on logout/switch).

## Feature flag

`parkio.spa.recents.enabled=false` (dark deploy). Data retained when disabled.
Does not affect Saved Places, favourites, geocoding, recommendations, or ranking.

## Client foundation

- Shared types/Zod/api-client (`createPlacesApi`) including saved/favourites/recents.
- `composeDestinationSearch` pure utility in `@parkio/validation`.
- Thin query options + `placesKeys` on web and mobile-v2.
- **No** full assistant UI, search overlay chrome, or quick-action row.

## Boundaries

| Package | Owns |
|---------|------|
| WP-SPA-08 | Web assistant shell / visual search |
| WP-SPA-09 | Mobile-v2 assistant shell |
| WP-SPA-10 | Quick actions |
| WP-SPA-11 | Parked-car unification / session→recent parking wiring |
| WP-SPA-12 | Analytics funnel |

## Explicit non-goals

- Full assistant UI
- Ranking boost from recents
- AI / learned suggestions
- Recommendation redesign
- Community-spot favourites / recent parking
- Navigation-provider integration
- Raw search-query history
