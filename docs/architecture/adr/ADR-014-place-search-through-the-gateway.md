# ADR-014: Place search goes through the gateway

- **Status:** Accepted, in use
- **Date:** June 2026. The code has named this number since then, but nobody wrote the record; this page was written on
  2026-12-24 from the code and its comments.
- **Related:** [WP-SPA-07, geocoding behavior](../wp-spa-07-search-recents.md#geocoding-behavior)

## Context

The search on the map turns the name of a place into coordinates. At first the browser asked the public Nominatim service of
OpenStreetMap itself. That sent what people type, with their IP address, to a third party; it needed one more address in the
Content-Security-Policy; and it tied every page and app in use to one provider. Nominatim's rules also ask for a User-Agent that
names the application, and a browser sends its own.

## Decision

- Clients ask Parkio only: `GET /api/v1/geocoding/search`, and without an account `GET /api/v1/public/geocoding/search`. The
  gateway sends both to parking-service, each with its own rate limit.
- parking-service looks for car parks of the cities by name in its own data and asks the provider for places. The provider's
  address, the User-Agent, the country and the language are settings (`PARKIO_GEOCODING_*`). Answers stay in Redis for
  24 hours, those for a search without an account for 1 hour, empty ones for 5 minutes.
- Short timeouts: a slow provider means a search without suggestions, never a request that hangs.

## Consequences

- No client holds the address or the key of a provider, and another provider needs no release of an app.
- The provider gets the text and a point rounded to about 10 km, but neither the IP address nor the account of the person.
- The provider sees one sender for all of Parkio, so its limit is shared by everybody, and searches without an account get only
  a part of it. The cache and the rate limits are part of the design, not an extra.
