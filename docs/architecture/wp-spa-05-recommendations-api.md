# WP-SPA-05 — Recommendations API v1

Verification date: 2026-08-06

## Purpose

Destination-scoped parking recommendations that compose existing dual inventory:

1. municipal facilities
2. community parking spots

into one provider-neutral `ParkingCandidate` list with deterministic **baseline**
ordering (distance ascending). Weighted ranking belongs to WP-SPA-06.

## Ownership

| Concern | Owner |
|---------|-------|
| Recommendation orchestration + API | `parking-service` |
| Community nearby truth | `ParkingApplicationService.searchNearby` |
| Municipal nearby truth | `MunicipalFacilityQueryService.nearby` |
| Destination semantics | WP-SPA-02 `Destination` |
| Gateway | Existing `Path=/api/v1/parking/**` |
| Shared TS / Zod / api-client | `@parkio/types` `recommendation.ts`, `@parkio/validation`, `parkingApi.recommendParking` |

No new microservice. `ParkingCandidate` is a computed view — not persisted.

## Endpoint

`POST /api/v1/parking/recommendations`

Gated by `parkio.spa.recommendations.enabled` (default `false`).

### Auth (Option A)

Authenticated via gateway JWT + `X-User-Id`. Required because community nearby
already needs a searcher user id and future personalization will use user
context. This package does **not** call user-service or apply favourite boosts.

### Request defaults

| Field | Default | Max |
|-------|---------|-----|
| `radiusMeters` | 1500 | 5000 |
| `limit` | 10 | 50 |
| `includeCommunity` | true | — |
| `includeMunicipal` | true | — |

## Dual-inventory orchestration

- Parallel fetch via virtual-thread executor when both channels requested
- Destination coordinates (not map center)
- Per-channel fetch limit = `min(limit × 2, channel max)` (community 50 / municipal 100)
- Car parks that a driver cannot use now are left out before anything is ranked (next section)
- Map independently → merge → sort → apply global limit
- No loopback HTTP

## Car parks that are not recommended

- A car park that its city calls closed now (`openState` `CLOSED`). The server knows this only from a reading
  younger than 900 s; with an older reading, or none, the car park may be open and stays in.
- A car park for others only (`accessClassification` `RESTRICTED`, `RESIDENTS` or `PRIVATE`), such as İZELMAN's
  car parks for subscribers: the answer has no field for it, so nobody could tell before the barrier. `PUBLIC`,
  `PERMISSIVE`, `CUSTOMERS` and `UNKNOWN` stay in.

Where such a car park lies on a full page of the nearest ones, the lookup runs once more with the channel's
maximum of 100, in the same transaction, and the nearest `limit × 2` usable car parks go on. So the others
never take the place of a usable one, and the ranking, its shadow, the evaluation and the favourites lookup never
see them. Where no car park in reach is usable, the municipal channel is `EMPTY`: the community spots remain, or
the list is empty.

The maps and the public list still show these car parks, with "closed now" or "restricted / subscribers". Smart
Return's evening check reads community spots only.

## Baseline ordering

1. `distanceMeters` ascending
2. `channel.name` ascending
3. `refId` ascending

No weighted score, favourites, capacity, or freshness reordering.

## Reason codes

`CLOSE_TO_DESTINATION`, `LIVE_AVAILABILITY`, `HIGH_CAPACITY`, `STATIC_INVENTORY`,
`COMMUNITY_FRESH`, `INVENTORY_DEGRADED` (response warning when partial).

Reasons describe; they do not rank.

## Partial / degraded

| Outcome | Behavior |
|---------|----------|
| Both succeed | `partial=false` |
| One fails | return survivors; `partial=true`; failed channel `DEGRADED` |
| Both fail | `503 RECOMMENDATION_INVENTORIES_UNAVAILABLE` |
| Channel still running after the shared 3 s budget | counted as failed (`DEGRADED`) |
| Channel already has `channel-max-in-flight` (2) lookups running | `DEGRADED` at once, no wait |
| Intentionally excluded | `DISABLED` (not degraded) |
| Success empty | `EMPTY` |

## Limits

| Limit | Key (default) | What it bounds |
|-------|---------------|----------------|
| Request budget | fixed, 3 s | how long the request waits for both channels |
| In-flight cap | `parkio.spa.recommendations.channel-max-in-flight` (2) | lookups per channel at once, abandoned ones included; both channels together hold at most 4 of the 8 pooled connections |
| Query timeout | `parkio.spa.recommendations.query-timeout` (3s) | database time of one channel, from the moment it has a connection |
| Favourites budget | `parkio.user.client.lookup-budget` (300ms) | the whole user-service call (WP-SPA-06) |

Each channel reads in one read-only transaction with the query timeout as its deadline. A lookup the request
has given up on is not interrupted, but PostgreSQL cancels its query at the deadline, so its connection and its
place under the cap are free again less than two seconds after the query timeout, counted from the moment the
channel has its connection. The timeout counts in whole seconds. The transaction gets one second more as a
margin: each query gets the time that is left in whole seconds, and for a JPA query that is not the first one of its
channel it can be rounded down. No channel has such a query today.

## Before the flag goes on in production

The flag is off. These points are open; none of them changes a default here.

1. **The in-flight cap turns a burst into errors.** The cap does not queue: the third request that arrives while
   two are being answered is refused on both channels at once and gets `503
   RECOMMENDATION_INVENTORIES_UNAVAILABLE`, however fast the queries are. Three drivers searching in the same
   moment are enough. Let a refused lookup wait briefly for a place (some hundreds of milliseconds, inside the
   3 s budget, holding no connection meanwhile) before the channel counts as `DEGRADED`. Raising the cap alone
   only moves the number.
2. **The cap and the pool belong together.** `2 × channel-max-in-flight` connections, plus one per request for
   the evaluation row when WP-SPA-14B is on, must leave enough of the pool (8) for spot creation, claims, Kafka
   consumers and the schedulers. Raise the pool, and the database's connection limit with it, before the cap.
3. **Load test on production-size data.** Measure both nearby queries and the endpoint with at least 20 requests
   at once, and choose cap, wait and pool from the result. Watch the pool's pending connections and the share of
   `partial` and `503` answers.
4. **Refusals are only logged** (`recommendation inventory channel at capacity`, once a minute per channel). Add
   a counter and an alert for them and for the 503 rate.
5. **Favourites need both sides.** `PARKIO_SPA_RANKING_FAVOURITES_ENABLED` here and
   `PARKIO_SPA_FAVOURITES_ENABLED` in user-service go on together. Alone, the first one gets `404` for every
   lookup, and the circuit breaker keeps the factor at 0.

## Cache

**None** in WP-SPA-05. Nearby inventories are occupancy-sensitive and currently uncached.

## Privacy

Logs/metrics: counts, status enums, radius/limit buckets, duration.
Never: destination label, precise coordinates, spot/facility IDs, titles, user IDs.

The community lookup around the destination uses the nearby read without its search log
(`SearchNearbyQuery.destinationLookup`): a destination is where the user is going, so no
`parking_spot_search_logs` row is written for it.

## Boundary with WP-SPA-06

Same response contract may later replace baseline order with weighted ranking.
WP-SPA-05 must not claim “best parking”.

## Non-goals

Weighted ranking · favourite/recent boosts · recents persistence · price · traffic ·
walking ETA · AI ranking · client UI · provider facilities · spot/facility fusion ·
nearby contract changes · municipal ingestion changes
