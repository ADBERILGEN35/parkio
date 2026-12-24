# Municipal parking source runbook (IZUM)

**An alert led you here?** All of them are explained under [Alert meanings](#alert-meanings).

Hosted-beta reachability for additional municipal open-data hosts:
[municipal-open-data-egress.md](municipal-open-data-egress.md).
Kayseri/Konya schedulers stay OFF until `HOSTED_BETA_EGRESS_REACHABLE=YES`. That record is from the old
Azure host; repeat the probe from the present one before asking a municipality for access.

## Hosted-beta Compose env bindings (DATA-WP-02C)

Azure overlay `docker/docker-compose.azure-hosted-beta.yml` must map these into
`parking-service` (env-file alone is insufficient):

| Flag | Env | Default |
|------|-----|---------|
| `parkio.municipal.enabled` | `PARKIO_MUNICIPAL_ENABLED` | false |
| `parkio.municipal.manual-sync-enabled` | `PARKIO_MUNICIPAL_MANUAL_SYNC_ENABLED` | false |
| `parkio.municipal.izum.enabled` | `PARKIO_MUNICIPAL_IZUM_ENABLED` | false |
| `parkio.municipal.izum.scheduler-enabled` | `PARKIO_MUNICIPAL_IZUM_SCHEDULER_ENABLED` | false |
| `parkio.municipal.izum.operating-mode` | `PARKIO_MUNICIPAL_IZUM_OPERATING_MODE` | SCHEDULED |
| `parkio.municipal.izum.fixed-delay-ms` | `PARKIO_MUNICIPAL_IZUM_FIXED_DELAY_MS` | 120000 |
| `parkio.municipal.izum.connect-timeout` | `PARKIO_MUNICIPAL_IZUM_CONNECT_TIMEOUT` | 2s |
| `parkio.municipal.izum.read-timeout` | `PARKIO_MUNICIPAL_IZUM_READ_TIMEOUT` | 45s |
| `parkio.municipal.izum.max-retries` | `PARKIO_MUNICIPAL_IZUM_MAX_RETRIES` | 1 |
| `parkio.municipal.izum.max-response-size` | `PARKIO_MUNICIPAL_IZUM_MAX_RESPONSE_SIZE` | 16MB |
| `parkio.municipal.izum.max-response-time` | `PARKIO_MUNICIPAL_IZUM_MAX_RESPONSE_TIME` | 50s |
| `parkio.municipal.izum.unchanged-feed-alert-after` | `PARKIO_MUNICIPAL_IZUM_UNCHANGED_FEED_ALERT_AFTER` | 4h |
| `parkio.municipal.izum.known-absences` | `PARKIO_MUNICIPAL_IZUM_KNOWN_ABSENCES` | NEDAP-TR-IZM-024:2026-11-10:2026-12-22 |
| `parkio.municipal.ispark.enabled` | `PARKIO_MUNICIPAL_ISPARK_ENABLED` | false |
| `parkio.municipal.ispark.scheduler-enabled` | `PARKIO_MUNICIPAL_ISPARK_SCHEDULER_ENABLED` | false |
| `parkio.municipal.ispark.operating-mode` | `PARKIO_MUNICIPAL_ISPARK_OPERATING_MODE` | SCHEDULED |
| `parkio.municipal.ispark.fixed-delay-ms` | `PARKIO_MUNICIPAL_ISPARK_FIXED_DELAY_MS` | 120000 |
| `parkio.municipal.ispark.connect-timeout` | `PARKIO_MUNICIPAL_ISPARK_CONNECT_TIMEOUT` | 2s |
| `parkio.municipal.ispark.read-timeout` | `PARKIO_MUNICIPAL_ISPARK_READ_TIMEOUT` | 10s |
| `parkio.municipal.ispark.max-retries` | `PARKIO_MUNICIPAL_ISPARK_MAX_RETRIES` | 1 |
| `parkio.municipal.ispark.max-response-size` | `PARKIO_MUNICIPAL_ISPARK_MAX_RESPONSE_SIZE` | 16MB |
| `parkio.municipal.ispark.max-response-time` | `PARKIO_MUNICIPAL_ISPARK_MAX_RESPONSE_TIME` | 30s |
| `parkio.municipal.ispark.proxy-host` | `PARKIO_MUNICIPAL_ISPARK_PROXY_HOST` | (empty) |
| `parkio.municipal.ispark.proxy-port` | `PARKIO_MUNICIPAL_ISPARK_PROXY_PORT` | 3128 |
| `parkio.municipal.ispark.unchanged-feed-alert-after` | `PARKIO_MUNICIPAL_ISPARK_UNCHANGED_FEED_ALERT_AFTER` | 4h |
| `parkio.municipal.anpark.enabled` | `PARKIO_MUNICIPAL_ANPARK_ENABLED` | false |
| `parkio.municipal.anpark.scheduler-enabled` | `PARKIO_MUNICIPAL_ANPARK_SCHEDULER_ENABLED` | false |
| `parkio.municipal.anpark.operating-mode` | `PARKIO_MUNICIPAL_ANPARK_OPERATING_MODE` | SCHEDULED |
| `parkio.municipal.anpark.fixed-delay-ms` | `PARKIO_MUNICIPAL_ANPARK_FIXED_DELAY_MS` | 21600000 |
| `parkio.municipal.anpark.connect-timeout` | `PARKIO_MUNICIPAL_ANPARK_CONNECT_TIMEOUT` | 2s |
| `parkio.municipal.anpark.read-timeout` | `PARKIO_MUNICIPAL_ANPARK_READ_TIMEOUT` | 10s |
| `parkio.municipal.anpark.max-retries` | `PARKIO_MUNICIPAL_ANPARK_MAX_RETRIES` | 1 |
| `parkio.municipal.anpark.max-response-size` | `PARKIO_MUNICIPAL_ANPARK_MAX_RESPONSE_SIZE` | 16MB |
| `parkio.municipal.anpark.max-response-time` | `PARKIO_MUNICIPAL_ANPARK_MAX_RESPONSE_TIME` | 30s |
| `parkio.municipal.konya.enabled` | `PARKIO_MUNICIPAL_KONYA_ENABLED` | false |
| `parkio.municipal.konya.scheduler-enabled` | `PARKIO_MUNICIPAL_KONYA_SCHEDULER_ENABLED` | false |
| `parkio.municipal.konya.operating-mode` | `PARKIO_MUNICIPAL_KONYA_OPERATING_MODE` | SCHEDULED |
| `parkio.municipal.konya.fixed-delay-ms` | `PARKIO_MUNICIPAL_KONYA_FIXED_DELAY_MS` | 86400000 |
| `parkio.municipal.konya.connect-timeout` | `PARKIO_MUNICIPAL_KONYA_CONNECT_TIMEOUT` | 5s |
| `parkio.municipal.konya.read-timeout` | `PARKIO_MUNICIPAL_KONYA_READ_TIMEOUT` | 20s |
| `parkio.municipal.konya.max-retries` | `PARKIO_MUNICIPAL_KONYA_MAX_RETRIES` | 1 |
| `parkio.municipal.konya.max-response-size` | `PARKIO_MUNICIPAL_KONYA_MAX_RESPONSE_SIZE` | 16MB |
| `parkio.municipal.konya.max-response-time` | `PARKIO_MUNICIPAL_KONYA_MAX_RESPONSE_TIME` | 30s |
| `parkio.municipal.kayseri.enabled` | `PARKIO_MUNICIPAL_KAYSERI_ENABLED` | false |
| `parkio.municipal.kayseri.scheduler-enabled` | `PARKIO_MUNICIPAL_KAYSERI_SCHEDULER_ENABLED` | false |
| `parkio.municipal.kayseri.operating-mode` | `PARKIO_MUNICIPAL_KAYSERI_OPERATING_MODE` | SCHEDULED |
| `parkio.municipal.kayseri.fixed-delay-ms` | `PARKIO_MUNICIPAL_KAYSERI_FIXED_DELAY_MS` | 86400000 |
| `parkio.municipal.kayseri.connect-timeout` | `PARKIO_MUNICIPAL_KAYSERI_CONNECT_TIMEOUT` | 5s |
| `parkio.municipal.kayseri.read-timeout` | `PARKIO_MUNICIPAL_KAYSERI_READ_TIMEOUT` | 20s |
| `parkio.municipal.kayseri.max-retries` | `PARKIO_MUNICIPAL_KAYSERI_MAX_RETRIES` | 1 |
| `parkio.municipal.kayseri.max-response-size` | `PARKIO_MUNICIPAL_KAYSERI_MAX_RESPONSE_SIZE` | 16MB |
| `parkio.municipal.kayseri.max-response-time` | `PARKIO_MUNICIPAL_KAYSERI_MAX_RESPONSE_TIME` | 30s |
| `parkio.municipal.osm.operating-mode` | `PARKIO_MUNICIPAL_OSM_OPERATING_MODE` | OPERATOR_IMPORTED |
| `parkio.municipal.sync.stable-rejected-runs` | `PARKIO_MUNICIPAL_SYNC_STABLE_REJECTED_RUNS` | 3 |
| `parkio.municipal.sync.stable-rejected-max-share` | `PARKIO_MUNICIPAL_SYNC_STABLE_REJECTED_MAX_SHARE` | 0.02 |
| `parkio.municipal.registry.provenance-ingest-write-enabled` | `PARKIO_MUNICIPAL_REGISTRY_PROVENANCE_INGEST_WRITE_ENABLED` | true |
| `parkio.municipal.registry.provenance-publication-enabled` | `PARKIO_MUNICIPAL_REGISTRY_PROVENANCE_PUBLICATION_ENABLED` | true (on in the running deployment; the inactive `prod` profile: false) |
| `parkio.municipal.discovery.duplicate-presentation-enabled` | `PARKIO_MUNICIPAL_DISCOVERY_DUPLICATE_PRESENTATION_ENABLED` | true (on in the running deployment; the inactive `prod` profile: false) |
| `parkio.municipal.discovery.duplicate-radius-meters` | `PARKIO_MUNICIPAL_DISCOVERY_DUPLICATE_RADIUS_METERS` | 100 |
| `parkio.municipal.discovery.overfetch-factor` | `PARKIO_MUNICIPAL_DISCOVERY_OVERFETCH_FACTOR` | 2 |
| `parkio.municipal.discovery.overfetch-absolute-max` | `PARKIO_MUNICIPAL_DISCOVERY_OVERFETCH_ABSOLUTE_MAX` | 200 |
| `parkio.municipal.ops.quality-report-enabled` | `PARKIO_MUNICIPAL_OPS_QUALITY_REPORT_ENABLED` | false |
| `parkio.municipal.ops.source-mode-sla-enabled` | `PARKIO_MUNICIPAL_OPS_SOURCE_MODE_SLA_ENABLED` | false |
| `parkio.municipal.ops.district-coverage-enabled` | `PARKIO_MUNICIPAL_OPS_DISTRICT_COVERAGE_ENABLED` | false |
| `parkio.geocoding.provider.base-url` | `PARKIO_GEOCODING_BASE_URL` | https://nominatim.openstreetmap.org |
| `parkio.geocoding.provider.user-agent` | `PARKIO_GEOCODING_USER_AGENT` | Parkio/1.0 (+https://parkio.dev) |
| `resilience4j.ratelimiter.instances.geocoding.limit-for-period` | `PARKIO_GEOCODING_RL_LIMIT_FOR_PERIOD` | 1 |
| `resilience4j.ratelimiter.instances.geocoding.limit-refresh-period` | `PARKIO_GEOCODING_RL_REFRESH_PERIOD` | 1s |
| `resilience4j.ratelimiter.instances.geocoding.timeout-duration` | `PARKIO_GEOCODING_RL_TIMEOUT` | 1s |
| `resilience4j.ratelimiter.instances.geocoding-anonymous.limit-refresh-period` | `PARKIO_GEOCODING_ANONYMOUS_RL_REFRESH_PERIOD` | 2s |
| `parkio.geocoding.cache.anonymous-ttl` | `PARKIO_GEOCODING_CACHE_ANONYMOUS_TTL` | 1h |
| `resilience4j.bulkhead.instances.geocoding.max-concurrent-calls` | `PARKIO_GEOCODING_BULKHEAD_MAX_CONCURRENT` | 4 |

The `parkio.geocoding` and `resilience4j` rows belong to the address search, not to a feed: the public
OpenStreetMap server asks for a contact in the User-Agent and at most one request a second. Searches
without an account share that second: at most one request per anonymous period, and never one for which a
signed-in search is waiting. Keep the timeout at least as long as the refresh period and the anonymous
period at least twice as long, or a signed-in search can be turned away. One account gets three requests
at once and then every second one that the limit allows; that share follows the limit and has no setting
of its own. Every row
of this table is mapped by the overlay with the same default as application.yml
(`ParkingComposeOverlayRunbookTableTest`), so a value set in the env file reaches the container.

Every municipal source (izum, ispark, anpark, konya, kayseri) has the same two response bounds
(CL-F23): `max-response-size` caps the body that is read and `max-response-time` caps the time until
the body has been read, counted from request start (the time is checked around each read, so a
read that is waiting at the bound ends only with its next byte or at `read-timeout`). An oversized
or slow-drip body fails once (it is not retried) and takes the normal source-failure path. The
connection is then closed without reading the rest of the body. The per-read `read-timeout` alone
does not bound a slow drip.

**Header drip (not bounded).** The status line and the headers are read before the body bound
starts to apply, so `max-response-time` does not cut off a feed that sends its headers slowly. Each
byte only has to arrive within `read-timeout`, so such an attempt has no upper bound. Bounding it
would need a second thread that closes the connection, or another HTTP client; that is not a small,
safe change, so it is not done. A source caught in a header drip holds only its own sync thread (see
below), and its next runs wait. No run completes, but `parkio_municipal_source_seconds_since_success`
is read against the clock and the stale-run watchdog refreshes the SLA gauges on every pass (every 2
minutes), so the age warning (600 s) and critical (1,800 s) alerts fire while it hangs. The watchdog
marks the run `FAILED` after `sync.stale-running-threshold` (20m). A restart ends the attempt, and
the starting process ends every run left RUNNING by the previous one, whatever its age; set the source's `scheduler-enabled=false` first if the feed keeps
doing it.

İZUM `read-timeout` is 45s, with one retry. The read timeout is also the wait for the first byte. On
2026-11-23 the feed sent it 11.6-24.9 s after the request, so the old 5s timed out on every attempt
and #523 raised it to 27s. In slow hours that is not enough either. Estimated from the durations of
the 24 runs between 09:03 and 10:16 UTC on 2026-12-12: 54 of 63 requests ran into the 27s, and five
of the nine answers came in about the last second before it, which points to a slow feed and not to
one that is down. 15 of those 24 runs failed, and 12 of the 13 that ended between 10:19 and 11:02. A
request that is given up and sent again starts the wait anew, so a longer wait can help more than
another attempt: if attempts are independent, two of 45s are about even with three of 27s when 4 of
those 54 requests would have been answered between 27 and 45 s, and better from 5. A run in which
nothing answers takes about as long as before (94 s instead of 87 s), so failures are noticed and
alerted at the same pace, and the feed gets fewer requests.

How long the slow answers really take is not known, because every one was cut off. Check it after the
release in `municipal_source_sync_runs`. The failed runs per day say little on their own: they were
between 4 and 131 a day from 2026-12-05 to 2026-12-11. Look at the slow hours, that is at the runs
longer than about 47 s (a first attempt that timed out), and at how many of them succeed, and at runs
of about 28 to 47 s, whose answer the old limit would have cut off. To go back without a new image, set in
the env file
`PARKIO_MUNICIPAL_IZUM_READ_TIMEOUT=27s`, `PARKIO_MUNICIPAL_IZUM_MAX_RESPONSE_TIME=30s` and
`PARKIO_MUNICIPAL_IZUM_MAX_RETRIES=2`, all three together, and recreate parking-service.

Connect plus read timeout (47s) ends inside the 50s `max-response-time`.
Startup refuses İZUM settings where `connect-timeout + read-timeout` reaches `max-response-time`
(#615): a first byte that came in time could not be used, and the run would fail on the time bound
without a retry, classified `unknown`. Startup also refuses a `connect-timeout` or `read-timeout`
under 1ms, which the HTTP client treats as no timeout. `max-response-time` does not end a read that
is waiting, so with no read timeout a stalled feed could hold the İZUM sync until a restart. It
refuses a timeout of 2^31 ms (about 24.9 days) or more as well (#661): the client holds the timeout
as an int of milliseconds, so a longer one wraps around, to a negative value that sets no timeout or
to a much shorter one. The error names the property, its value and its origin. To give the feed more
time, raise `PARKIO_MUNICIPAL_IZUM_MAX_RESPONSE_TIME` together with
`PARKIO_MUNICIPAL_IZUM_READ_TIMEOUT`.

**The other HTTP feeds (#637).** Startup applies these rules to İSPARK, ANPARK, Konya and Kayseri
too, whether or not the source is enabled. The error starts with the source, for example
`KONYA connect-timeout (5s) + read-timeout (30s) must be less than max-response-time (30s)`, and the
startup failure names the property, its value and its origin. The other sources have no HTTP client
and so no timeout to check: the OSM import reads a local file, İZELMAN imports CSV files from an
operator directory (`parkio.municipal.izelman` sets that directory and a size cap, and no HTTP
settings), and the fake test provider fetches nothing. Konya and Kayseri broke the rule with their
former defaults (5s + 30s against 30s), so their `read-timeout` default is 20s since #637. Connect
plus read timeout is then 25s, which leaves 5s of the 30s `max-response-time` for the body after a
late first byte. The 5s connect timeout is unchanged
([municipal-open-data-egress.md](municipal-open-data-egress.md) records why Kayseri's must not be
raised), and `max-response-time` stays at the 30s that every feed but İZUM uses. No slow first byte is on
record for either feed: the 2026-08-13 egress diagnosis got Kayseri's GeoJSON with HTTP 200 in about
35 ms from a Turkish residential client, and no response time is recorded for Konya. Both are daily
inventory feeds and both are off by default.
To give one of these feeds more time, raise `PARKIO_MUNICIPAL_<SOURCE>_MAX_RESPONSE_TIME` together
with `PARKIO_MUNICIPAL_<SOURCE>_READ_TIMEOUT`; the overlay maps both for every feed.
`scripts/preflight-hosted-beta.sh` applies the same rules to the env file before a deploy (#654,
#661). It reads the values as docker compose does and as Spring Boot binds them, and an unset key
takes the overlay's default. It refuses every value that would stop parking-service at startup:
- a timeout Spring cannot bind;
- a connect or read timeout under 1ms, or of 2^31 ms or more;
- connect + read that is not less than `max-response-time`;
- a `max-response-time` above 2^63-1 ns (about 292 years), which overflows the client's nanosecond
  deadline;
- a `max-response-size` Spring cannot bind, or one of 0 bytes or less, which `BoundedFeedResponses`
  refuses when each client is built. A size is a whole number of bytes, or one with `B`, `KB`, `MB`,
  `GB` or `TB` in upper case. Spaces inside it are ignored, so `16 MB` is 16MB, and Spring cannot
  bind a size above 2^63-1 bytes.

A `$` in a value is refused too, because the preflight does not expand it.

How long one İZUM run can take with the defaults (two attempts: `max-retries` 1, with 0.1s backoff;
DNS and TLS handshake time come on top):

| The feed | Each attempt ends | The run takes |
|----------|-------------------|---------------|
| never sends a first byte | at the read timeout, at most 2s + 45s = 47s after the request | about 2 × 47s + 0.1s ≈ 94s |
| sends the headers and part of the body, then stalls | at the read timeout of the stalled read, up to 50s + 45s = 95s after the request | up to 2 × 95s + 0.1s ≈ 190s |
| keeps dripping the body past `max-response-time` | on the time bound (not retried), when the read that is waiting at 50s gets its next byte: 50s to 50s + 45s = 95s after the request | 50-95s, one attempt |
| drips its status line or headers | not bounded (see header drip above) | not bounded |

Runs of one source never overlap: the 120s fixed delay counts from the end of the previous run, and
the run lease skips a concurrent sync.

**Scheduler threads (#615).** The municipal feed syncs (İZUM, İSPARK, ANPARK, Konya, Kayseri) run on
their own scheduler, which has a `municipal-sync-` thread for each source. A slow or stalled feed
delays only that source's next run. It does not delay the other feeds, or the jobs on the default `scheduling-1`
thread: `ParkingOutboxRelay`, which publishes parking spot and session events and erasure
acknowledgements every second, the spot-expiry and moderation-timeout jobs, the stale-run watchdog
and the outbox and inbox retention jobs. Before #615 all of them shared one thread, so a stalled İZUM run held event
publishing back by about 87s, or 171s for a stall mid-body, with the bounds of that time. The occupancy retention job (default off)
runs on a `municipal-retention-` thread of its own, so a long cleanup holds up neither of them. Each of
its batches deletes the oldest replaced snapshots of one source through the `(source_id, fetched_at)`
index, looks up the newest snapshot of each row's facility and source in the
`(source_id, facility_id, fetched_at)` index (V47), and continues where the previous batch stopped. A
run therefore reads the rows it deletes plus the old rows it keeps (the newest of a facility whose feed
stopped) once; the newest snapshot of every facility and source is always kept. A run does not count
the eligible rows first (the operator preview still does). Each batch runs in its own transaction with a
PostgreSQL `statement_timeout` (`parkio.lifecycle.municipal-occupancy-retention.statement-timeout`,
default `PT30S`): a batch cut off by it rolls back, logs `municipal_occupancy_retention_batch_timed_out`,
counts `parkio.municipal.occupancy.retention.batch_timeouts` and `…failures`, and ends the run; the next
run starts again. If it repeats, look for locks on `municipal_occupancy_snapshots` and for the plan of
the batch query before raising the timeout.

**How long a clean-up may take.** A run goes on batch after batch until nothing older than the retention
is left, for at most `parkio.lifecycle.municipal-occupancy-retention.max-run`
(`PARKIO_MUNICIPAL_OCCUPANCY_RETENTION_MAX_RUN`, default `PT30M`, checked after each batch). In December
2026 a night's run in production deleted about 100,000 rows in 4 seconds. A run that the limit ends is
neither a success nor a failure:

- it logs one WARN line, `municipal occupancy retention stopped with rows left trigger=… cutoff=… deleted=…
  batches=… durationMs=… maxRun=… stoppedInSource=…` (the source's id in `municipal_data_sources`);
- `parkio_municipal_occupancy_retention_stopped_with_rows_left` goes to 1 until a run finishes, and
  `parkio_municipal_occupancy_retention_last_success_unixtime` stays where it was;
- the next run starts behind the source this one stopped in and comes back to the sources in front of it
  last, so a source with a large backlog does not keep the others from being cleaned. After a restart it
  starts at the first source again.

One stopped run after a long pause of the job is normal. If it stops night after night, the table keeps more
than the retention: compare `deleted` with the rows a day adds, look for what slows the batches down, then
raise the limit. With `run-on-startup` the run after a start uses the same thread and limit; the service does
not wait for it.

Source key: `izmir-izum-otoparklar`.  
Admin: `POST /api/v1/parking/municipal/sources/{sourceKey}/sync` (requires `municipal.enabled` + `manual-sync-enabled`; İZUM also requires `izum.enabled`).  
Freshness thresholds live on the seeded source row (aging 300s, stale 900s), not Compose.

## Konya enablement (PROVIDER-KONYA-01R)

Konya stays off while the production egress gets a Cloudflare challenge from
`acikveri.konya.bel.tr` ([municipal-open-data-egress.md](municipal-open-data-egress.md)). No
first-byte time is on record for it: its 20s read timeout (#637) rests on Kayseri's ~35 ms and on the
egress policy. Before setting `PARKIO_MUNICIPAL_KONYA_ENABLED` or
`PARKIO_MUNICIPAL_KONYA_SCHEDULER_ENABLED` to true:

1. Confirm, from the production host and from the `parking-service` container, that the official
   CKAN API returns normal JSON and not a challenge, with no evasion
   (`scripts/probe-municipal-egress.sh`, `HOSTED_BETA_EGRESS_REACHABLE=YES`).
2. Measure the first-byte time of the requests parking-service makes, from its own egress. Run this
   on the production host, from the repo root; it takes about five minutes:

   ```bash
   for i in 1 2 3 4 5; do
     for offset in 0 100; do
       ./scripts/parkio-prod-compose.sh exec -T parking-service curl -sS -o /dev/null --http1.1 \
         --connect-timeout 5 --max-time 40 -A 'ParkioParkingService/1.0 (+https://parkio.dev)' \
         -H 'Accept: application/json' \
         -w "offset=$offset http=%{http_code} connect=%{time_connect}s first_byte=%{time_starttransfer}s total=%{time_total}s\n" \
         "https://acikveri.konya.bel.tr/api/3/action/datastore_search?resource_id=707d3cb9-1264-49dc-98a0-b9863766ab39&limit=100&offset=$offset"
     done
     sleep 60
   done
   ```

   The client asks for pages of 100 records. The 2026-08-12 probe counted 135 rows (108 valid and
   27 with copied coordinates, PROVIDER-KONYA-01), so the loop measures the first two pages.
   `first_byte` counts from the start of the request, so it includes the connect and TLS time.
   `--max-time 40` lets a first byte that comes after the client's timeouts show up instead of being
   cut off. `--http1.1` and `Accept: application/json` make curl send the request `KonyaParkingClient`
   sends: its `HttpURLConnection` speaks HTTP/1.1, and a challenge or a slow first byte can depend on
   either. This is the client's own request, not a header change to get past bot protection. Every
   run must end with `http=200`, and the slowest `first_byte` must stay clearly inside 5s connect +
   20s read. Record the values in municipal-open-data-egress.md.
3. If the slowest first byte comes close to 20s, raise `PARKIO_MUNICIPAL_KONYA_READ_TIMEOUT` above it
   together with `PARKIO_MUNICIPAL_KONYA_MAX_RESPONSE_TIME`, as #523 first set İZUM's to 27s, just above its
   slowest first byte (24.9s). Then run `scripts/preflight-hosted-beta.sh` on the env file: it refuses
   a pair that would stop parking-service at startup.
4. Then enable the feed and the scheduler, and check that the first sync completes.

## İSPARK egress through a VPS (#523, owner option b)

`api.ibb.gov.tr` refuses the production host in the
[known access windows](#alert-meanings). With `PARKIO_MUNICIPAL_ISPARK_PROXY_HOST` set,
parking-service sends İSPARK requests, and no other source's, through an HTTP CONNECT proxy on a
Turkish VPS. Option b (owner, 2026-12-04) is the one exception to the no-relay rule in
[municipal-open-data-egress.md](municipal-open-data-egress.md). If İBB allowlists the production host
(option a), skip this section. If İBB objects to the VPS, roll back.

- TLS runs between parking-service and `api.ibb.gov.tr`; the VPS sees only the host name and
  encrypted bytes. Certificate and hostname checks, timeouts and response bounds are unchanged.
- There are no proxy credentials. The VPS admits the production host by its address.
- A failing proxy is a failed run: the last known facilities stay, occupancy goes stale, and there is
  no fallback to a direct connection. The VPS is then needed all day, not only in the windows.
- `error_category`: `connect_timeout` or `connection_refused` when the VPS is unreachable,
  `read_timeout` when the proxy does not answer, and `unknown` when the proxy refuses the tunnel or
  cannot reach İBB. Only `connect_timeout` is held back inside a window; the others page critical.

**1. Probe first.** On the new VPS, before installing anything else, copy
`scripts/probe-ispark-access-windows.sh` there and run:

```bash
nohup bash probe-ispark-access-windows.sh > ispark-probe.log 2>&1 &
```

It ends after one whole evening and one whole night window, at most 32 hours later. Continue only if
`tail -n 3 ispark-probe.log` shows `result=PASS` for `evening` (about 24 samples) and `night` (about
96 or more), and production's İSPARK runs failed in the same windows. If production did not fail, the
block was not active and the probe proves nothing. On `FAIL`, cancel the VPS.

**2. Set up the proxy (Ubuntu or Debian).** Use the VPS for nothing else. `<PRODUCTION_IP>` is the
production host's static outbound IPv4 address and `<ADMIN_IP>` is where you use SSH from. Keep both
out of the repository.

```bash
sudo apt-get update && sudo apt-get install -y squid ufw
sudo ufw default deny incoming
sudo ufw allow from <ADMIN_IP> to any port 22 proto tcp
sudo ufw allow from <PRODUCTION_IP> to any port 3128 proto tcp
sudo ufw enable
```

Replace the whole of `/etc/squid/squid.conf` with:

```text
http_port 3128
acl production src <PRODUCTION_IP>/32
acl tunnel method CONNECT
acl ibb_host dstdomain -n api.ibb.gov.tr
acl ibb_port port 443
http_access allow production tunnel ibb_host ibb_port
http_access deny all
cache deny all
# Shorter than İSPARK's 10s read timeout, so a blocked VPS is reported by the proxy.
connect_timeout 4 seconds
forward_timeout 8 seconds
```

Then run `sudo squid -k parse && sudo systemctl restart squid`.

**3. Check the proxy.** On the production host, from the repo root, with the VPS address:

```bash
for url in https://api.ibb.gov.tr/ispark/Park https://example.com/ http://api.ibb.gov.tr/; do
  ./scripts/parkio-prod-compose.sh exec -T parking-service curl -sS -o /dev/null --max-time 15 \
    -x http://<VPS_IP>:3128 -w "$url connect=%{http_connect} http=%{http_code}\n" "$url" || true
done
```

The first line must show `connect=200 http=200`, the second `connect=403` and the third `http=403`.
From any other machine, `curl -m 10 -x http://<VPS_IP>:3128 https://api.ibb.gov.tr/` must time out.

**4. Enable.** This needs a release that contains the setting. In the production env file set
`PARKIO_MUNICIPAL_ISPARK_PROXY_HOST=<VPS_IP>` (no scheme), then run
`./scripts/parkio-prod-compose.sh up -d --no-build --no-deps parking-service` in the shell of
[Commands on the production host](../../HOSTED-BETA-RUNBOOK.md#commands-on-the-production-host). The next İSPARK run
must succeed and appear in `/var/log/squid/access.log` on the VPS.

**5. Check one evening and one night window.** İSPARK runs keep ending with `status=SUCCESS` every 2
minutes, no İSPARK warning arrives, and the app shows İSPARK occupancy as live.

**Rollback.** Empty `PARKIO_MUNICIPAL_ISPARK_PROXY_HOST` and recreate parking-service with the same
command. İSPARK connects directly again and the windows return. Then stop Squid or cancel the VPS.

**Removing the alert hold (#827).** Keep it until every window has stayed healthy for 7 days in a row.
Then remove these together in one PR: the `parkio:municipal_source:ispark_known_access_window` rule,
the `unless on(source_key)` clause in both İSPARK critical alerts and their descriptions, its promtool
cases, and the "İSPARK known access windows" entry below.

## Manual sync (hosted-beta / staging)

1. Ensure Flyway V28 applied.
2. Set:
   - `parkio.municipal.enabled=true`
   - `parkio.municipal.izum.enabled=true`
   - `parkio.municipal.manual-sync-enabled=true`
3. Trigger sync via municipal manual sync endpoint (source key `izmir-izum-otoparklar`).
4. Confirm `municipal_source_sync_runs.status` SUCCESS/PARTIAL_SUCCESS.
5. Confirm nearby facilities return `freshness=LIVE|AGING` with non-null `availableSpaces` only then.
6. Confirm `municipal_facility_field_provenance` gained allow-listed rows for synced facilities
   (DATA-WP-10). Nearby/detail provenance DTO fields are published when publication is
   true (DATA-WP-11 canonical default); set publication false to restore null fields.
7. Historical provenance backfill is **not** provided — re-run sync/import instead of guessing
   field ownership from `primary_source_key`. Successful re-ingest also withdraws same-source
   stale selections (DATA-WP-14).

**A manual sync can return 504 and still succeed (#615).** The endpoint runs the whole fetch and
ingest on the request thread, and the gateway gives every `/api/v1/parking/**` request 30s
(`PARKIO_GATEWAY_DOWNSTREAM_RESPONSE_TIMEOUT`). The İZUM feed's first byte alone can take longer, and a
run of timed-out attempts takes about 94s (see the table above). The gateway then answers 504 while
parking-service finishes the run and records it. Judge a manual sync by its run record
(`municipal_source_sync_runs`: `status`, `completed_at`, `error_category`), not by the HTTP status.
Do not resend after a 504: while the first run is still `RUNNING`, a second request returns
`status=SKIPPED` with `errorCategory=concurrent_run`. Scheduled runs do not pass the gateway.

**A paused source skips manual syncs too.** After a 429 a source pauses for its `Retry-After` (cut to
1h; 10 min without one), and after a connect timeout inside a known İSPARK refusal window it tries
again every 15 min, never past the window's end. Until then every run of that source, a manual one
included, returns `status=SKIPPED` with `errorCategory` `rate_limited` or `connect_timeout`, writes no
run record and logs `municipal_sync_skipped sourceKey=... reason=backoff`; `municipal_sync_backoff`
names the end of the pause. The pause is kept in memory: restarting parking-service ends it.

## Scheduler

Enable only after soak:
`parkio.municipal.izum.scheduler-enabled=true`  
Cadence: `fixed-delay-ms` default **120000** (2 minutes). Job is gated by municipal.enabled + izum.enabled + izum.scheduler-enabled. Unique RUNNING lock prevents overlap. The job runs on the municipal sync scheduler, not on the shared `scheduling-1` thread (see "Scheduler threads" above).

## Source health / SLA (DATA-WP-06 + DATA-WP-16 + DATA-WP-17)

Operational SLA (consecutive failures, seconds-since-success, stale RUNNING) is separate from
**occupancy freshness**. DATA-WP-17: OSM source-level `occupancyFreshness` is always
`UNAVAILABLE` (no occupancy authority). İZUM freshness comes from the latest occupancy
observation. OSM `HEALTHY` + `UNAVAILABLE` is a valid leave-on combination.

Operational SLA is **not** the same as occupancy freshness:

| Concern | Meaning | Typical signal |
|---------|---------|----------------|
| Occupancy freshness | Whether public `availableSpaces` may be shown | LIVE / AGING / STALE on facility DTO |
| Operational SLA | Whether the integration is healthy for its **source mode** | consecutive failures, seconds since success (scheduled only), Prometheus alerts |

### Source modes (DATA-WP-16)

| Mode | Default source | Age (seconds since success) |
|------|----------------|-----------------------------|
| `SCHEDULED` | İZUM | Warning/critical thresholds apply |
| `OPERATOR_IMPORTED` | OSM | Observational when `source-mode-sla-enabled=true`; does not page alone |

Kill-switch: `parkio.municipal.ops.source-mode-sla-enabled=false` restores legacy global age
semantics (OSM can appear CRITICAL when last import is old). Leave-on is DATA-WP-16A.

Do **not** infer mode from `scheduler-enabled=false` — a temporarily paused SCHEDULED source
must keep age-based SLA.

Public STALE masking remains authoritative for availability. Do **not** raise aging/stale thresholds to hide upstream outages.

### Unchanged feeds without source timestamps (CL-F22, operator only)

İZUM and İSPARK readings carry only the fetch time (`timestamp_provenance = FETCH`), so a frozen
upstream cache would look LIVE on every fetch. Owner decision (2026-10-05, option C): public
freshness and counts do not change; operators get a metric and an alert instead.

- **Detection.** A run that returns exactly the previous run's records, with the same external ids and
  the same raw record hashes, is unchanged. Any changed, added or missing record means the feed moved.
  The rule is all-or-nothing: an upstream in which only some car parks are stuck is not detected.
- **Readings.** Every reading keeps its fetch time, as before. Freshness (LIVE/AGING/STALE), published
  counts and the quality report are the same as without detection.
- **Metric.** `parkio_municipal_sync_unchanged_feed_seconds{source_key}`: how long the feed has
  repeated itself, as of the last completed run. It counts from the fetch time of the run the streak
  repeats, and a changed feed resets it to 0.
  - A failed run, or a run without a comparison (no readings, or readings with source timestamps),
    leaves it unchanged.
  - It is kept in memory: after a parking-service restart it counts from the previous run again, so it
    can be lower than the real age.
- **Threshold.** `parkio.municipal.izum.unchanged-feed-alert-after` and
  `parkio.municipal.ispark.unchanged-feed-alert-after`. The environment variables are
  `PARKIO_MUNICIPAL_IZUM_UNCHANGED_FEED_ALERT_AFTER` and `PARKIO_MUNICIPAL_ISPARK_UNCHANGED_FEED_ALERT_AFTER`.
  - The default is `4h`. `0` disables the alert. The configured value is exported as
    `parkio_municipal_sync_unchanged_feed_threshold_seconds{source_key}`.
  - A negative value stops parking-service at startup with a binding error that names the property,
    so a typo cannot silently disable the alert; `0` is the only way to disable it.
  - The default is deliberately conservative, because a legitimately static feed (for example at night)
    also repeats itself. Use the metric's history to tune it per source.
  - The production Compose set passes both variables to parking-service's container
    (`docker/docker-compose.azure-hosted-beta.yml`, with the same `4h` default), as it passes every
    variable of the table at the top of this runbook.
- **Alert.** `MunicipalFeedUnchangedTooLong` (warning). See the alert list below.
- **Log.** When the age first reaches the threshold in a streak, the sync logs
  `municipal_sync_feed_unchanged_threshold sourceKey=… unchangedSince=… unchangedSeconds=… thresholdSeconds=…`
  once at WARN.

### İZUM readings with nothing to publish (CL-F22)

Two rules keep an İZUM reading that has no occupancy to publish from looking LIVE. The operator
quality report counts such readings as not exposed, like the public queries.

- **Closed car park.** An İZUM record with `status` `Closed` (any case) is stored as `UNAVAILABLE`
  and published without spaces. The counts stay in the row.
  - Only `Closed` is treated as closed (owner decision, 2026-10-05). No other value is mapped to closed, and no Turkish or other aliases are assumed.
  - The repository's recorded İZUM fixture (`otoparklar-sample.json`) contains only `Opened`, in 12 of 12 records. That is a recorded sample, not live monitoring. **The provider's status vocabulary is not verified.**
  - Any other value, or no status, keeps the previous behaviour: the car park stays open. See "Unknown İZUM statuses" below.
- **No free count.** A record without `occupancy.total.free` has no space count to publish. It is
  stored as `UNAVAILABLE`. A reading stored UNAVAILABLE, or with a null `available_spaces`, is never
  published as LIVE or AGING.

### Unknown İZUM statuses (CL-F22, operator only)

An İZUM status other than `Opened` or `Closed` (any case, trimmed) is **unrecognised**; an absent or
blank one is **missing**. Both keep the previous behaviour (the car park stays open) and change
nothing that is published. They are made visible instead:

- **Metric.** `parkio_municipal_izum_unknown_status_total{source_key, kind}`, where `kind` is
  `unrecognised` or `missing`.
  - It counts each sync run's valid records with such a status.
  - It never carries the value, so its cardinality stays fixed. Read it with
    `increase(parkio_municipal_izum_unknown_status_total[1h]) > 0`.
- **Log.** The first time a value is seen after a start, the parking service logs one WARN line,
  `IZUM status "<value>" is not recognised (<n> records in this run)`, or one line for a missing status.
  - The value is trimmed. These characters become `?`:
    - ISO control characters (C0, DEL and C1);
    - the Unicode categories format (Cf, for example bidi overrides and zero-width spaces), line separator (Zl), paragraph separator (Zp), surrogate (Cs), private use (Co) and unassigned (Cn).

    It is then capped at 40 code points, followed by `…`. A double quote or backslash in it is escaped with a backslash, so the quoted value always ends at its own closing quote.
  - At most 32 distinct values are logged per start; later ones are counted only, and one line says so.
- **What to do.** Report a new value and its count to the owner.
  - Whether it means closed is a product decision.
  - Do not add aliases or reinterpret it in configuration.

### Rejected records of İSPARK, ANPARK and Kayseri (operator only)

Like İZUM's (see "Alert meanings"), these sources name each record a sync run rejects; nothing that
is published changes:

- **Log.** `municipal_sync_record_rejected sourceKey=… <id>="…" reasons=…`, at most 10 lines a run,
  then one `municipal_sync_records_rejected_not_logged sourceKey=… rejected=… logged=…`. `<id>` is the
  provider's own field: `parkID` (İSPARK), `id` (ANPARK), `CBNO` (Kayseri). The id is made printable
  like an unknown İZUM status (unsafe characters become `?`, a double quote or backslash is escaped)
  and capped at 40 code points; empty when the record has none.
- **Metric.** `parkio_municipal_{ispark,anpark,kayseri}_rejected_records_total{source_key,reason}`.
  `reason` is a validator code or `park_id_repeated` (İSPARK) / `id_repeated` (ANPARK, Kayseri) for a
  repeat of an id the run already took; a record with several reasons counts once for each. The
  record id is never a label.
- **What to do.** A record rejected on every İSPARK run keeps the runs at PARTIAL_SUCCESS and stops
  the removal of parks that left the feed (`municipal_sync_skip_reconcile_untrusted_snapshot`); report
  it to the provider with its id and reasons. An ANPARK record with `active=false` is not a rejection
  and is not logged. Konya is not covered: its rejected count compares bay rows with zones.

### Defaults (non-secret)

| Setting | Default |
|---------|---------|
| `parkio.municipal.sla.warning-consecutive-failures` | 3 |
| `parkio.municipal.sla.critical-consecutive-failures` | 5 |
| `parkio.municipal.sla.warning-seconds-since-success` | 600 |
| `parkio.municipal.sla.critical-seconds-since-success` | 1800 |
| `parkio.municipal.sla.stale-running-after-seconds` | 600 |
| `parkio.municipal.ops.source-mode-sla-enabled` | false |
| `parkio.municipal.izum.operating-mode` | SCHEDULED |
| `parkio.municipal.osm.operating-mode` | OPERATOR_IMPORTED |
| `parkio.municipal.izum.unchanged-feed-alert-after` | 4h (0 disables the alert) |
| `parkio.municipal.ispark.unchanged-feed-alert-after` | 4h (0 disables the alert) |

### Alert meanings

The beginning of a name is the source: `MunicipalSource…` İZUM, `MunicipalIspark…` İSPARK, `MunicipalOsm…` OpenStreetMap,
`MunicipalSlowSource…` ANPARK, Konya and Kayseri. The first three entries give only the end of the name; İSPARK has the same
alerts as İZUM. The query for the last runs, which the messages speak of, is in the
[diagnostic checklist](#diagnostic-checklist-bounded).

- **ConsecutiveFailuresWarning/Critical** — trailing FAILED sync/import runs (SKIPPED ignored). Applies to İZUM and OSM.
  A run that received records but stored none is FAILED too: it logs
  `municipal_sync_no_record_stored sourceKey=… runId=… received=… refusedByDatabase=…` and records
  `error_category` `invalid_source_data` (every record was rejected) or `database` (the database
  refused them). The facilities that were active before the run stay active.
- **SecondsSinceSuccessWarning/Critical** — SCHEDULED (İZUM) only; no OSM age-only page.
- **StaleRunningOperation** — a RUNNING row older than the stale-running threshold (İZUM and OSM).
- **MunicipalSourceRecovered / MunicipalOsmRecovered** — info after a success resets a failure streak.
- **MunicipalIzumIncompleteSnapshotsRepeated** (CL-F22) — warning.
  - **Trigger:** three İZUM runs in a row returned fewer facilities than are active and were not
    reconciled, so the missing facilities stayed active. Either the incomplete-snapshot guard skipped
    them, or invalid rows made the feed untrustworthy for reconciliation. A run whose whole gap is
    recorded under "Known İZUM absences" below does not count.
  - **Source:** `parkio_municipal_sync_consecutive_unexplained_snapshots`. A completed run that is
    not such a run resets it; a failed run leaves it unchanged. A parking-service without that gauge is
    read through `parkio_municipal_sync_consecutive_incomplete_snapshots`, which also counts the runs
    with only known absences. The counter of all of them is
    `parkio_municipal_sync_reconciliation_skipped_total{reason="incomplete_snapshot"}`.
  - **Restart:** the gauge lives in memory, so a parking-service restart starts it again at 0.
  - **Which car parks:** every such run logs
    `municipal_sync_missing_facilities sourceKey=… rejected=… known=… knownIds="…" unexplained=… unexplainedIds="…"`.
    This line, `municipal_sync_active_exceeds_set` and `municipal_sync_skip_reconcile_*` are WARN when the missing
    car parks changed since the last run and on the first run after a start, and INFO while they stay the same: look
    for the name of the line, not for its level.
  - **Check:** the `municipal_sync_skip_reconcile_incomplete_snapshot` log lines (guard skips) and
    `municipal_sync_skip_reconcile_untrusted_snapshot` (invalid or duplicate rows), both with
    previouslyActive, accepted, received and authoritativeValid. Then decide whether the feed is
    truncated, which needs no action, or the facilities really closed, which needs a manual
    deactivation.
  - **Which records:** a rejected İZUM record is named in
    `municipal_sync_record_rejected sourceKey=… ufid="…" reasons=…` (at most 10 lines a run, then one
    `municipal_sync_records_rejected_not_logged … rejected=… logged=…`) and counted in
    `parkio_municipal_izum_rejected_records_total{source_key,reason}`, where `reason` is a validator
    code or `ufid_repeated`. A record the database refused is logged as
    `municipal_sync_record_refused sourceKey=… runId=… externalId="…" reason=…` (also capped at 10,
    then `municipal_sync_records_refused_not_logged`). `municipal_sync_unchanged_refused` before it says that
    the record was among those a run writes together: that run wrote every record on its own instead, which
    costs a dozen statements a car park. The same record rejected on every run keeps
    the runs at PARTIAL_SUCCESS; once it is the same small set for three runs, removals resume (see
    MunicipalIncompleteSnapshotsRepeated below), while a smaller İZUM list still removes nothing.
  - **Known İZUM absences:** the city's feed can leave a car park out for months (#523). Such a gap is
    recorded, so that the alert is quiet about it and still fires for the next one.
    - **Where:** `PARKIO_MUNICIPAL_IZUM_KNOWN_ABSENCES`, comma separated entries
      `externalId:lastSeen:acknowledged`, both ISO dates in UTC. The current list is the default in
      `application.yml`, the production Compose overlay and the settings table above (a test keeps the three
      equal); the host's env file replaces the whole list. An empty value brings the default back; to clear
      the list, set `none`. It is read at startup, so recreate parking-service after a change.
    - **An entry ends by itself:** when the car park was seen after `lastSeen` (it came back, and leaving
      again is a new absence), and 45 days after `acknowledged`. The 45 days are fixed in the code. From
      then on the absence counts again and the alert fires.
    - **It never covers** another car park, a run that rejected a record, or an entry that cannot be read,
      is acknowledged in the future, or is acknowledged on or before the day of `lastSeen`. An unreadable
      entry logs `municipal_known_absence_ignored position=… reason=unreadable` at startup. A car park that is
      missing while the same record is rejected on every run therefore keeps the alert firing until the record
      is accepted again.
    - **To add one:** read the last sightings from the parking database, copy the UTC date of
      `last_seen_at` into `lastSeen`, and use today's UTC date for `acknowledged` (between
      00:00 and 03:00 in Türkiye that is still yesterday's date):

      ```sql
      SELECT l.external_id, l.last_seen_at AT TIME ZONE 'UTC' AS last_seen_utc
      FROM municipal_facility_source_links l
      JOIN municipal_data_sources d ON d.id = l.source_id
      WHERE d.source_key = 'izmir-izum-otoparklar' AND l.active
      ORDER BY l.last_seen_at;
      ```

      Do not record a car park that comes and goes: the entry ends at its next sighting.
    - **When the review is due:** ask the city again. If the car park is still expected back, set a new
      `acknowledged` date. If it closed, deactivate it by hand and remove the entry (`none` when it was
      the only one).
    - **Still visible:** `parkio_municipal_sync_known_absent_facilities`, the "IZUM known absences" and
      "IZUM unexplained snapshots" panels of the municipal source health dashboard, and the log line above.
    - **What people see:** the car park stays on the map without a number. A reading older than the source's
      stale limit is served with freshness `STALE` and without free or occupied spaces.
- **MunicipalIncompleteSnapshotsRepeated** (decision D-P10) — warning, every authoritative list other
  than İZUM (İSPARK, ANPARK).
  - **Trigger:** three runs in a row received records but could not reconcile, so car parks that left
    the list stayed active.
  - **Stable rejected set:** a list whose rejected records are the same set for
    `parkio.municipal.sync.stable-rejected-runs` runs in a row (default 3), and at most
    `parkio.municipal.sync.stable-rejected-max-share` of the records received (default 0.02, 2%),
    counts as complete. Car parks absent from the whole received list are removed; a rejected record
    that still names a car park keeps it. Such a run logs
    `municipal_sync_reconcile_stable_rejected_set sourceKey=… rejected=… received=… deactivated=…` and
    resets the count, so the alert stays quiet. The set is kept in memory: after a restart the runs
    count again.
  - **Fires when** the rejected records change from run to run, exceed the share, or the list
    shrinks suddenly (more than half of the active car parks missing, logged as
    `municipal_sync_skip_reconcile_stable_rejected_shrink`); nothing is removed then.
  - **Check:** `municipal_sync_skip_reconcile_untrusted_snapshot` and `municipal_sync_record_rejected`
    lines for the source; fix at the source, or deactivate a closed car park by hand.
- **MunicipalSlowSourceConsecutiveFailures / MunicipalSlowSourceStaleRunningOperation** — warning,
  ANPARK (every 6h), Konya and Kayseri (daily) when enabled. Two failed runs in a row, or a RUNNING row
  older than the stale-running threshold. These sources have no age alert: their schedules are too
  far apart for the 600 s and 1800 s thresholds.
- **MunicipalFeedUnchangedTooLong** (CL-F22, owner option C) — warning, operator only.
  - **Trigger:** an İZUM or İSPARK feed has returned exactly its previous run's records for at least
    the source's `unchanged-feed-alert-after` (default 4h), for 1 minute. A threshold of 0 or a
    DISABLED source does not fire.
  - **Source:** `parkio_municipal_sync_unchanged_feed_seconds` against
    `parkio_municipal_sync_unchanged_feed_threshold_seconds`. A changed feed resets the age; a failed
    run leaves it unchanged.
  - **Restart:** the age lives in memory; after a restart it counts from the previous run again.
  - **Check:** the `municipal_sync_feed_unchanged_threshold` log line, then the source's own API
    response. Public freshness and counts are not affected, so a legitimately static feed (for example
    overnight) needs no action; a frozen upstream cache is for the source owner.
- **MunicipalOccupancyRetentionRefused** — warning. The backup gate refused the daily occupancy clean-up
  (04:00 UTC) in the last 26 hours, so `municipal_occupancy_snapshots` keeps growing.
  - **Source:** `parkio_municipal_occupancy_retention_skipped_total`, which only the gate raises. It also
    fires after a restart, when `MunicipalOccupancyRetentionStale` cannot: that one needs a success since the start.
  - **Check:** the parking-service log line `municipal occupancy retention skipped trigger=… reason=…`.
    `backup_stamp_dir_unset` and `backup_stamp_dir_missing`: the backup directory is not configured or not
    mounted into the container. `backup_stamp_scan_failed`: it cannot be read. `backup_complete_missing`
    and `backup_complete_stale`: no finished backup, or none that is recent enough.
  - **Do not** switch the gate off to clear the alert. It resolves 26 hours after the last refusal.
- **MunicipalOccupancyRetentionStale / MunicipalOccupancyRetentionFailures** — warning. No success for 36
  hours although one succeeded since the start (a run that its time limit ended with rows left is no success),
  or a run ended with an error (also a batch cut off by the statement timeout). The log has the reason.
- **İSPARK known access windows** (#523, owner option c) — `api.ibb.gov.tr` refuses the production
  host 15:00-17:00 and 22:00-06:00 UTC (18:00-20:00 and 01:00-09:00 Turkish time), so İSPARK runs
  fail with `connect_timeout` and stale occupancy is shown as stale.
  - **Held back:** `MunicipalIsparkConsecutiveFailuresCritical` and
    `MunicipalIsparkSecondsSinceSuccessCritical`, only while `parkio:municipal_source:ispark_known_access_window`
    exists: inside a window, the last success at most 5 minutes before it opened, and no İSPARK run
    failed with another `error_category` in the last 15 minutes. The İSPARK warnings and
    `MunicipalIsparkRecovered` still fire.
  - **Still pages critical:** an outage that began before the window, any other failure category, and
    an outage still failing 5 minutes after the window closes.
  - **Check:** a warning inside a window needs no action. Remove the hold once İBB allowlists the host
    or İSPARK uses an allowed egress (see "İSPARK egress through a VPS"); if the window hours change, change the rule and its promtool
    tests together.

Disabled sources must not page. Scheduler kill switch remains `izum.scheduler-enabled=false` (and/or `izum.enabled=false`).

## Quality & coverage report (DATA-WP-15)

Read-only ADMIN report for registry coverage and source health. **Default off** everywhere
(canonical, prod profile, hosted-beta Compose). Does not trigger sync, import, linking, or
İZELMAN publication.

1. Set `PARKIO_MUNICIPAL_OPS_QUALITY_REPORT_ENABLED=true` and recreate parking-service (or
   enable only for DATA-WP-15A on hosted-beta).
2. Call with gateway JWT and ADMIN role (`X-User-Roles` includes `ADMIN` or `SUPER_ADMIN`):
   - Overall: `GET /api/v1/parking/admin/municipal/quality-report`
   - OSM detail: `GET /api/v1/parking/admin/municipal/quality-report/sources/osm-geofabrik-turkey`
   - İZUM detail: `GET /api/v1/parking/admin/municipal/quality-report/sources/izmir-izum-otoparklar`
   - Optional `?limit=N` (1–100, default 20) on source detail for recent sync runs.
3. When the flag is false, the path returns **404** (controller not registered).
4. Use `integrity.*` and OSM `staleNameMismatchCount` alongside WP-06 SLA alerts; the report
   carries no aggregate quality score or readiness verdict.
5. Rollback: set flag false and recreate parking-service. Spec:
   [`wp-data-15-engineering-specification.md`](../architecture/wp-data-15-engineering-specification.md).

### District coverage (DATA-WP-18)

Additive `districtCoverage` on the overall quality report. Independent kill-switch
(`PARKIO_MUNICIPAL_OPS_DISTRICT_COVERAGE_ENABLED`, default false). Requires the main
quality-report flag so the controller is registered.

1. Point `PARKIO_MUNICIPAL_OPS_DISTRICT_COVERAGE_ASSET_PATH` at the WP-08 operator
   `izmir-ilceler-source.geojson` and keep the expected SHA-256 contract.
2. Enable district coverage only for DATA-WP-18A on hosted-beta.
3. When disabled, overall report still works with `districtCoverage.status=DISABLED`.
4. Asset/checksum failures → `UNAVAILABLE` with bounded reason; main WP-15 sections remain.
5. Empty district counts mean zero currently active assigned facilities — not “no parking”
   or demand shortage.
6. Spec: [`wp-data-18-engineering-specification.md`](../architecture/wp-data-18-engineering-specification.md).

### Timeout vs schema_contract

New runs classify I/O timeouts as `read_timeout` / `connect_timeout`. Schema/validation breaks are `schema_contract`. Historical rows may still show legacy `contract` for timeouts — do not rewrite them heuristically.

### Diagnostic checklist (bounded)

1. Last runs with status, time and error category (bounded taxonomy only): the query below
2. Age of the last success: `parkio_municipal_source_seconds_since_success`
3. SLA state: `parkio_municipal_source_operational_state`
4. Failed runs in a row: `parkio_municipal_source_consecutive_failures`
5. Public facility `freshness` + null `availableSpaces` when STALE
6. Scheduler flags (`municipal.enabled`, `izum.enabled`, `izum.scheduler-enabled`)
7. Upstream reachability outside the app (without dumping payloads or tokens)

The metrics carry the label `source_key` and are on the Grafana dashboard `parkio-municipal-source-health`.
Where Grafana does not run ([first steps](./alert-response-runbook.md#first-steps-any-alert)), put their names into Prometheus.
`/actuator/health` answers only `UP` and says nothing about a source.

Last 20 runs of one source (read only; put the `source_key` of the alert in place of İZUM's):

```bash
docker exec -i parkio-postgres-parking sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <<'SQL'
SELECT r.started_at, r.completed_at, r.status, r.error_category,
       r.records_received, r.records_accepted, r.records_rejected
FROM municipal_source_sync_runs r
JOIN municipal_data_sources s ON s.id = r.source_id
WHERE s.source_key = 'izmir-izum-otoparklar'
ORDER BY r.started_at DESC
LIMIT 20;
SQL
```

### Recovery confirmation

1. Observe a SUCCESS/PARTIAL_SUCCESS sync run.
2. Confirm consecutive failures reset to 0 and recovery counter/alert resolves.
3. Confirm public freshness returns to LIVE/AGING only from the **new** observation timestamp (do not expect old STALE snapshots to rewrite).

### Escalation

- Prolonged `read_timeout` / `connect_timeout` → treat as upstream/network incident; keep scheduler enabled unless disk/CPU risk.
- Repeated `schema_contract` → halt publication assumptions; investigate adapter contract; do not fabricate occupancy.
- Never enable registry linking or İZELMAN publication as an incident workaround.

## Rollback

1. Disable `parkio.municipal.izum.scheduler-enabled` (and/or `izum.enabled`).
2. Facilities remain; occupancy ages to STALE and free spaces disappear from API.
3. Do not drop V28 tables in production without a dedicated migration plan.

## Local fixture development

Use `src/test/resources/fixtures/municipal/izum/otoparklar-sample.json`.
Do not point CI at `openapi.izmir.bel.tr`.

## OSM / Geofabrik (DATA-WP-02 / DATA-WP-02A)

Store extracts **outside** Git (ops directory). Do not commit PBF or generated GeoJSON.

### 1. Download official Geofabrik Türkiye extract

Source page: https://download.geofabrik.de/europe/turkey.html

```bash
curl -L --fail -o turkey-YYYYMMDD.osm.pbf \
  https://download.geofabrik.de/europe/turkey-latest.osm.pbf
# Record Content-Length / Last-Modified from HEAD, then:
sha256sum turkey-YYYYMMDD.osm.pbf
```

License: ODbL 1.0. Attribution: © OpenStreetMap contributors. Geofabrik distributes extracts; does not endorse Parkio.

### 2. Clip to `izmir-admin-izbb-2024-10-18-v1` (administrative polygon)

Preferred path (DATA-WP-08):

```bash
export PARKIO_OSM_OPS_DIR=/opt/parkio/ops/data-wp-02b
export PARKIO_OSM_BOUNDARY_DIR=/opt/parkio/ops/data-wp-08/boundary
./scripts/data-wp-08/extract-izmir-osm-polygon.sh /data/turkey-YYYYMMDD.osm.pbf
```

Boundary preparation: `docs/operations/izmir-admin-boundary-asset-runbook.md`.

#### Legacy rollback: `izmir-bbox-v1` (temporary bbox)

Bounds: west 26.20, south 37.85, east 28.45, north 39.05 (WGS84).

Validated with osmium 1.19.0 via Docker image `iboates/osmium:latest` (entrypoint is `osmium`):

```bash
docker run --rm -v "$OPS_DIR:/data" iboates/osmium:latest extract \
  -b 26.20,37.85,28.45,39.05 -s complete_ways --set-bounds \
  -o /data/izmir-bbox-v1.osm.pbf /data/turkey-YYYYMMDD.osm.pbf
```

Do not delete the previous bbox extract when adopting the admin polygon.
### 3. Filter parking + export GeoJSON with IDs/polygons

```bash
docker run --rm -v "$OPS_DIR:/data" iboates/osmium:latest tags-filter \
  -o /data/izmir-parking-objects.osm.pbf /data/izmir-bbox-v1.osm.pbf nwr/amenity=parking

docker run --rm -v "$OPS_DIR:/data" iboates/osmium:latest getid -r \
  -I /data/izmir-parking-objects.osm.pbf \
  -o /data/izmir-parking-complete.osm.pbf /data/izmir-bbox-v1.osm.pbf

# export config: attributes type+id true; area_tags true; include allowlisted tags
docker run --rm -v "$OPS_DIR:/data" iboates/osmium:latest export \
  -c /data/osmium-export-parkio.json -a type,id -u type_id \
  --geometry-types=point,polygon -e -O -f geojson \
  -o /data/izmir-parking-osmium.geojson /data/izmir-parking-complete.osm.pbf
```

Convert osmium GeoJSON → Parkio `osm-parking-geojson-v1` (preserve `osmType`/`osmId`, amenity=parking only). Keep interchange under `parkio.municipal.osm.max-input-bytes` (50 MiB).

### 4. Import flags (defaults remain false)

| Flag | Env (Compose → parking-service) | Default | Notes |
|------|----------------------------------|---------|--------|
| `parkio.municipal.enabled` | `PARKIO_MUNICIPAL_ENABLED` | false | Master gate; required with OSM import |
| `parkio.municipal.osm.import-enabled` | `PARKIO_MUNICIPAL_OSM_IMPORT_ENABLED` | false | Required for admin import |
| `parkio.municipal.osm.scheduler-enabled` | `PARKIO_MUNICIPAL_OSM_SCHEDULER_ENABLED` | false | Keep off |
| `parkio.municipal.osm.conflation-enabled` | `PARKIO_MUNICIPAL_OSM_CONFLATION_ENABLED` | false | Optional offline/review |
| `parkio.municipal.osm.auto-match-enabled` | `PARKIO_MUNICIPAL_OSM_AUTO_MATCH_ENABLED` | false | Separate gate; keep off until review passes |
| `parkio.municipal.osm.publication-enabled` | `PARKIO_MUNICIPAL_OSM_PUBLICATION_ENABLED` | false | Hides OSM-attributed rows from nearby/detail when false |
| `parkio.municipal.osm.label-policy` | `PARKIO_MUNICIPAL_OSM_LABEL_POLICY` | `osm-label-v1` | DATA-WP-13; `legacy` restores technical `OSM parking …` labels |

Also set `local-input-path` / `allowed-input-dir` (`PARKIO_MUNICIPAL_OSM_LOCAL_INPUT_PATH`, `PARKIO_MUNICIPAL_OSM_ALLOWED_INPUT_DIR`).

### Display labels (DATA-WP-13) and provenance reconciliation (DATA-WP-14)

Under `osm-label-v1`, public `displayName` prefers validated OSM name tags, then
readable operator/brand/type/neutral Turkish fallbacks. External IDs and source
links are unchanged. Roll back with `label-policy=legacy` + reimport. Does **not**
change ranking, linking, availability, or duplicate-presentation. See
`docs/architecture/wp-data-13-engineering-specification.md`.

Complete successful OSM reimport also reconciles same-source provenance
(DATA-WP-14): fallback-only labels withdraw stale `NAME` rows. Use reimport for
hosted-beta cleanup of known stale selections — no mass-delete job. See
`docs/architecture/wp-data-14-engineering-specification.md`.

Azure hosted-beta: these env keys are mapped in `docker/docker-compose.azure-hosted-beta.yml` and must be present in `docker/.env.azure-hosted-beta`. Values in the env file alone do not reach the container without that Compose mapping. Ops GeoJSON is mounted read-only from `/opt/parkio/ops/data-wp-02b`.

### 5. Dry-run then mutating import

```http
POST /api/v1/parking/municipal/sources/osm-geofabrik-turkey/import?dryRun=true
POST /api/v1/parking/municipal/sources/osm-geofabrik-turkey/import?dryRun=false
```

Dry-run must not create OSM facilities. Mutating import must not create occupancy snapshots. Soft-deactivation of missing OSM elements runs only after a **complete successful** import; concurrent RUNNING sync skips; re-import reactivates previously soft-deactivated facilities. An element with a broken geometry keeps its facility; `removalSkipped` in the quality report says that an import removed nothing, because it held an element without a readable identity (`unidentified_features`) or no readable element at all (`no_readable_features`).

### 6. Kill switches / rollback

1. `publication-enabled=false` (hide OSM from discovery immediately).
2. `import-enabled=false` / `scheduler-enabled=false`.
3. `auto-match-enabled=false` (never merge links automatically).
4. Do not drop V29 tables in production without a dedicated migration plan.

Attribution on OSM-derived facilities: © OpenStreetMap contributors (ODbL). Legal review required before bulk redistribution.

### Opt-in real-data IT (operators)

```bash
export PARKIO_OSM_REAL_IZMIR_VALIDATION=true
export PARKIO_OSM_REAL_IZMIR_GEOJSON=/path/to/izmir-parking-parkio.geojson
# Optional, absolute path: where the reduced GeoJSON and data-wp-02a-controlled-import-report.json go.
# Default: services/parking-service/build/osm-real-izmir-import-validation (never next to the input).
# export PARKIO_OSM_REAL_IZMIR_REPORT_DIR=/path/to/report-dir
./gradlew :services:parking-service:integrationTest \
  --tests com.parkio.parking.infrastructure.osm.OsmRealIzmirImportValidationIT
```

## Nearby duplicate-presentation (DATA-WP-07 / DATA-WP-12)

Canonical and production Compose default **true** for
`parkio.municipal.discovery.duplicate-presentation-enabled`, on in the running deployment
since DATA-WP-12A. The `prod` Spring profile pins **false**, but no deployment activates it
today (owner decision D-F1, 2026-12-10).

- One car park is one row in the signed-in list, in the streets (`roadside/nearby`) and in the public Explore list with
  its totals.
- The rule leaves out an OpenStreetMap row that describes a car park of İZUM or of İZELMAN's lists
  (`supported-pairs`: `IZUM_OSM`, `IZELMAN_OSM`); the municipality and İZELMAN count as one operator.
- The reviewed list `services/parking-service/src/main/resources/municipal/reviewed-twins.txt` leaves out İZELMAN's row
  of a car park that İZUM serves, while the İZUM row is active and in the circle. The rule never compares these two. Add
  a pair only after a look at both positions, with the reason. A new list of the city can write a name in another way:
  `OfficialIzelmanCsvIsolatedDryRunIT` imports the lists of the repository and fails when a pair finds no row.
- Detail `GET /api/v1/parking/facilities/{id}` is never suppressed. The id of a car park of İZELMAN's lists that is
  left out answers with the values of the İZUM row that is shown instead, under the id that was asked for, so that
  whoever saved it sees the live places.
- Kill-switch: set env/property `false` to restore every row in all three lists immediately.
- Zero suppressions is an acceptable safe result; false positives are avoided conservatively.
- Independent of provenance publication, linking, and İZELMAN publication.
- Matching radius/overfetch/thresholds are unchanged by DATA-WP-12.

### Hosted-beta leave-on (DATA-WP-12A — done; duplicate presentation is on in the running deployment)

1. Deploy with Compose `:-true` left on (do not force false after gate).
2. Verify representative nearby queries; confirm detail for any suppressed IDs.
3. Confirm linking + İZELMAN publication remain false; no DB mutation from reads.
4. Canonical smoke; retain presentation enabled unless incident requires kill-switch.

### Production note

The running production deployment has duplicate presentation on (Compose `:-true`) and the
preflight prints the effective value at every deploy; `false` is the kill switch.
`application-prod.yml` keeps the env default false for the `prod` profile, which no deployment
activates today (owner decision D-F1, 2026-12-10).