# PROVIDER-ISTANBUL-01 — İSPARK Integration

First real post–WP-SPA-13 municipal live provider: İstanbul / İSPARK.

## Official source

- Portal: İBB Açık Veri — İSPARK otopark listesi / detay web servisleri
- Configured list endpoint: `{base-url}{path}` default `https://api.ibb.gov.tr` + `/ispark/Park`
- License: İBB Açık Veri (attribution required; as-is). Not legal advice.

## Product presentation

Canonical user-facing label (clients localize diacritics):

**İstanbul Büyükşehir Belediyesi / İSPARK**

Never expose `istanbul-ispark-parks`, `ISPARK` enum, or raw API paths.

## Architecture

```
İSPARK /ispark/Park (list only)
→ IsparkParkingClient
→ IsparkMunicipalParkingAdapter
→ validate / normalize
→ MunicipalFacilitySyncService (AUTHORITATIVE_FULL_SET)
→ source links (parkID) + occupancy snapshots
→ existing nearby / recommendations / ranking / UX
```

### List vs detail

**List-only v1.** List supplies identity, coords, capacity, emptyCapacity, type, district, hours, isOpen.
Detail (`ParkDetay`) is not fetched every sync (would be ~250 extra requests). Freshness uses **FETCH** provenance (same pattern as İZUM). Address uses `district` from the list.

### Flags

```yaml
parkio.municipal.ispark.enabled: false          # default dark
parkio.municipal.ispark.scheduler-enabled: false
```

Independently controllable from İZUM. Disable stops sync; does not hard-delete source-scoped rows. Publication follows family policy (ISPARK publishable like İZUM).

Hosted-beta (`docker-compose.azure-hosted-beta.yml`) must map `PARKIO_MUNICIPAL_ISPARK_*`
into parking-service (same pattern as İZUM). Without Compose passthrough, env-file values
never reach the container. Example defaults live in `docker/.env.azure-hosted-beta.example`.

### Smart Parking hosted-beta packaging (PROVIDER-ISTANBUL-01C)

Accepted İstanbul recommendation/ranking/assistant rollout uses the **certified compose +
Dockerfile path** (no ops overlays).

| Setting | Kind | Default | Hosted-beta enable |
|---|---|---|---|
| `PARKIO_SPA_RECOMMENDATIONS_ENABLED` | parking-service **runtime** env | false | env true → recreate parking-service |
| `PARKIO_SPA_RANKING_ENABLED` | parking-service **runtime** env | false | env true → recreate parking-service |
| `VITE_SMART_PARKING_ASSISTANT_ENABLED` | web **build-time** Vite arg | false | env true → **rebuild** web image |

Azure compose maps the two `PARKIO_SPA_*` booleans into parking-service. Web build args are
wired in `docker-compose.hosted-beta.yml` / `docker-compose.images.yml` and declared in
`frontend/apps/web/Dockerfile` (same pattern as `VITE_WEB_MUNICIPAL_DISCOVERY_ENABLED`).
Ranking weights stay `application.yml` defaults; do not hardcode product `true` in generic
production profiles.

Rollback order (preferred): assistant OFF (web rebuild) → ranking OFF (parking recreate) →
recommendations OFF (parking recreate). No temporary Dockerfile or SPA compose overlay.

### Reconciliation

`AUTHORITATIVE_FULL_SET` after successful non-empty validated feed. Soft-deactivate missing İSPARK links only. Failures / empty / partial never mass-deactivate. Large-shrink warning retained from WP-SPA-13.

### Open-status occupancy publication

İSPARK list `isOpen` is stored on the facility source-link metadata and is **not** used to
deactivate the facility or to rewrite occupancy snapshots at ingest. Public Explore and the
authenticated municipal projection share `IsparkOccupancyPublicationPolicy`:

| Stored `isOpen` | Occupancy publication |
|---|---|
| Explicit closed (`0`, `false`, `"0"`, `"false"`) | `UNAVAILABLE`; omit `availableSpaces` / occupied |
| Explicit open (`1`, `true`, `"1"`, `"true"`) | Preserve LIVE/AGING occupancy, including zero spaces |
| Missing, null, malformed, or unrecognized | Not treated as open; occupancy withheld; facility stays discoverable |

Closure is never inferred from `workHours`. Existing stored closed metadata is read at query
time, so already-ingested closed rows receive the protection after `parking-service` deploy
without a re-sync. İZUM, OSM, source flags, and registration are unchanged.

`workHours` (`24 Saat`, `08:00-23:00`) and `freeTime` go to the clients as `openAroundTheClock`, `openingHours`
and `firstFreeMinutes`, İZUM's `openingHours`, `nonstop` and `isPaid` as the first two and `paid`.
`MunicipalHoursAndFeesPolicy` reads them from the stored metadata, also without a re-sync. A text that is not
clearly one time to open and one to close is left out, and İZUM's hours are sent only when all seven days agree.
`24 Saat` and `nonstop` are left out while the last stored status is closed, at any age of the reading: at 05:00 on
2026-12-24 İSPARK listed 63 car parks as `24 Saat` and closed.

`openState` (`OPEN`, `CLOSED`, null) carries the stated status to the clients, for İSPARK from `isOpen` and for
İZUM from `status`. It is sent only while the reading is younger than the source's `stale_after_seconds` (900 s):
İSPARK's feed is silent from 18:00 to 20:00 and from 01:00 to 09:00, and a car park that opens at 07:00 must not
be called closed until 09:00. A withheld or closed reading of that age has the freshness `STALE`, like any other.

When another live-occupancy authority (İZUM) is also linked, İSPARK occupancy is still
withheld unless `isOpen` is explicitly OPEN. Only that other source's snapshot may be
published. An İZUM link alone does not authorize publishing `latestForFacility` when that
row is the closed İSPARK snapshot.

The İSPARK stale-as-static UI presentation remains a separate frontend follow-up.

## Rollback

1. Set `parkio.municipal.ispark.enabled=false` (and scheduler false)
2. Redeploy prior SHA only if code rollback required
3. Do not hard-delete provider data as first step
