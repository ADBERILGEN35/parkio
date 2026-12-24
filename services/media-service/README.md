# media-service

Upload and serving of images and other media

- **Package:** `com.parkio.media`
- **Default port:** `8084` (override with `SERVER_PORT`)

## Architecture

This service follows clean architecture. Source lives under
`src/main/java/com/parkio/media`:

| Layer            | Responsibility                                                        |
|------------------|-----------------------------------------------------------------------|
| `domain`         | Enterprise rules: entities, value objects, domain services, ports.    |
| `application`    | Use cases / orchestration of domain logic.                            |
| `infrastructure` | Adapters: persistence, messaging, external clients, configuration.    |
| `presentation`   | Inbound adapters: REST controllers, request/response models.          |
| `shared`         | Cross-cutting helpers scoped to this service only.                    |

> This service owns its own models. Domain models are **not** shared across services.

## Responsibilities

ClamAV scans have a monotonic total deadline equal to the configured connect plus
read timeouts (defaults: 2s + 10s). Connect retains its own shorter bound, which
also covers the hostname lookup; writes and reads share the remaining total
budget. Nonblocking NIO on the calling thread closes the channel and selector on
timeout/interruption; no executor runs socket I/O. At most 16 scans per scanner
instance are admitted, with immediate fail-closed rejection on saturation. The
clamd hostname is resolved for each scan through the JVM resolver cache, so a
recreated clamav container's new address is used without restarting
media-service, and an unresolvable host fails scans closed instead of blocking
startup. Upload still holds its transaction and owner fence while scanning; the
hostname lookup and socket connect, write and read cannot hold them beyond this
budget. The JDK lookup cannot be interrupted, so it runs on a daemon thread and a
scan waits for it only within its connect budget. Scans that arrive during a
lookup share it, so a lookup that outlives its scans (slow or failing DNS) leaves
one thread per scanner until the OS resolver timeout, holding no scan permit,
socket, upload transaction or owner fence. Storage/decode and database lock waits
have separate bounds.

media-service owns **image upload metadata, file validation, storage object keys,
checksums and duplicate detection**. It does not own parking-spot business logic and
does not perform AI image analysis (that is advisory, in another service).

The bytes live in S3-compatible object storage (MinIO); this service's database
holds only metadata, the generated object key and a checksum.

## API

All routes are behind the gateway, which strips client-supplied identity headers and
injects a verified `X-User-Id` (and `X-User-Roles`). Requests without a valid
`X-User-Id` fail closed (`401`).

| Method & path                                | Purpose                                              |
|----------------------------------------------|------------------------------------------------------|
| `POST /api/v1/media/upload`                  | Multipart `file` plus required `Idempotency-Key`. Validates mime/size/magic-bytes, **scans the original bytes for malware**, decodes and re-encodes the image to metadata-stripped JPEG, computes SHA-256 over the normalized bytes, stores the normalized object and answers `201` with `{ mediaId, status, contentType, fileSize }` and `status=READY`. A photo the owner already has is not stored again: the answer is `200` with that media. Infected → `422 MEDIA_INFECTED`; scan unavailable → `503 MEDIA_SCAN_UNAVAILABLE`; corrupt/oversized image → `422 INVALID_IMAGE` (fail-closed, nothing stored); a JPEG stored in several scans over the decoder limits → `422 PROGRESSIVE_IMAGE_TOO_LARGE`; no upload slot, another upload of the account in progress, or storage unavailable → `503 SERVICE_UNAVAILABLE` with `Retry-After`; too many attempts within an hour → `429 RATE_LIMITED`, daily limit reached → `429 MEDIA_QUOTA_EXCEEDED`, both with `Retry-After`. |
| `GET /api/v1/media/{mediaId}`                | Metadata — **owner or MODERATOR/ADMIN only**.        |
| `GET /api/v1/media/{mediaId}/access-url`     | Short-lived presigned GET URL — **owner or MODERATOR/ADMIN only**. `?variant=small` asks for the small copy (see Signed access URLs). |
| `DELETE /api/v1/media/{mediaId}`             | Soft-delete (**owner only**, `404 MEDIA_NOT_FOUND` otherwise); best-effort object removal once the soft delete has committed. `409 MEDIA_IN_USE` while a spot uses the photo (known from spot events, or parking-service says so); `503 SERVICE_UNAVAILABLE` when parking-service cannot be asked: nothing is deleted. Account erasure does not use this endpoint. |
| `GET /api/v1/media/{mediaId}/validation-results` | Validation internals — **owner or MODERATOR/ADMIN only**. |

### Access control

- Every endpoint requires the gateway-injected `X-User-Id`; missing/invalid → `401`.
- Reads (metadata, access-url, validation-results) are allowed for the **owner**, or
  for callers whose `X-User-Roles` header contains `MODERATOR` or `ADMIN`.
- Unauthorized reads are answered as **`404 MEDIA_NOT_FOUND`**, not `403`, so media
  ids cannot be probed/enumerated (IDOR prevention).
- Claimed-region update and delete are owner-only and answer everyone else the same
  way (`404 MEDIA_NOT_FOUND`); moderator/admin delete is deferred (backlog).
- **Account erasure (U05):** upload, claimed-region update and delete first join the
  owner's erasure fence (a PostgreSQL advisory lock per owner) and answer
  **`403 ACCOUNT_ERASED`** once the owner's erasure has started, without storing or
  recording anything. Each upload records its PUT in `media_object_writes` before sending
  it, and the storage client transmits a request body at most once (no follow-up, no retry
  once sent, no redirect, no proxy); a PUT whose outcome is unknown keeps an erasure of the
  owner pending until its object is observed. Object deletes remove every version by id
  (never a key-only delete). An erasure removes the objects that the owner's rows (deleted
  ones included) and recorded writes name, and everything under `media/{ownerUserId}/`, where
  earlier versions stored all photos. See `docs/architecture/erasure-ack-outbox-contract.md`
  (media).
- **Storage internals are hidden:** responses never contain `bucketName`,
  `objectKey` or `checksum`, and no access URL is ever persisted. The signed address itself
  carries the key, so the key says nothing about the owner (see Validation).

#### Parking-mediated access for visible spot photos

media-service has **no local knowledge of parking-spot visibility**, so the public
access-url endpoint stays owner/moderator-only. Normal users view another user's
spot photo through **parking-service mediation** instead:

```
POST /internal/media/{mediaId}/access-url
```

- **Internal only:** the gateway routes only `/api/v1/**`, so `/internal/**` is
  never publicly reachable, and it must not be added to gateway route config.
  Direct calls still require the shared `X-Gateway-Auth` secret (the same
  ingress guard as every other endpoint); without it → `401`.
- **No ownership check:** the caller is a trusted internal service
  (parking-service) that has already authorized the requester against its own
  rules (spot visibility / spot ownership). The optional JSON body
  `{ "requesterUserId": "…", "purpose": "SPOT_PHOTO_VIEW" }` is used for audit
  logging only — never for authorization.
- Takes the same `?variant=small` query parameter and returns the same shape as
  the public endpoint (`mediaId`, `accessUrl`, `expiresAt`, `variant`);
  bucket/object-key/checksum are never exposed. Deleted/unknown media →
  `404 MEDIA_NOT_FOUND`.

End users call
`GET /api/v1/parking/spots/{spotId}/media-access-url` on parking-service, which
verifies the spot is visible to them (or owned by them) and then calls this
internal endpoint. See the parking-service README for the full flow.

### Signed access URLs

`GET /api/v1/media/{mediaId}/access-url` returns:

```json
{ "mediaId": "…", "accessUrl": "https://…X-Amz-Signature=…", "expiresAt": "2026-06-09T19:05:00Z", "variant": "small" }
```

- The URL is a **presigned, GET-only** object-store URL generated **per request**
  (signed locally by the MinIO adapter — no network call) and **never persisted**.
- TTL is configurable via `parkio.media.access-url-ttl`
  (`PARKIO_MEDIA_ACCESS_URL_TTL`), default **5 minutes**.
- `variant` chooses the copy: `original` (the default; the stored image, longest
  edge at most 2048 px) or `small` (longest edge at most 512 px, for lists, map
  previews and review queues). The answer's `variant` names the copy the URL
  serves: a photo stored before small copies were made, or no larger than one,
  has none and answers `original`. Any other value → `400 MALFORMED_REQUEST`.
- **Stable within a window, so caches can hit:** a URL is signed at the start of a
  window of a fifth of the TTL (one minute by default), so every request for the
  same copy in that window gets the same URL, which still has at least four fifths
  of the TTL left; no URL lives longer than the TTL from its signing time, and
  `expiresAt` is its real end. Each stored object carries
  `Cache-Control: private, max-age=<TTL in seconds>` (300 by default), written
  when it is stored and served with it by the object store (the access-url answer
  itself is not cached). A browser reuses what it downloaded for that URL, but
  keeps a deleted or erased photo no longer than a link would live. Changing the
  TTL does not rewrite the header of objects already stored. A client that keys
  its own image cache by media id and variant instead of by URL reuses the bytes
  across windows too.
- The response carries no bucket/object-key fields; metadata responses contain no
  `accessUrl` either — clients must call the access-url endpoint when they need
  the bytes.

#### Frontend flow

1. Spot detail (parking-service) contains `mediaId` only — no URL.
2. The frontend calls `GET /api/v1/media/{mediaId}/access-url` through the gateway
   with the user's token.
3. media-service authorizes the request (owner or moderator/admin) and returns a
   short-lived signed URL.
4. The frontend renders the image from `accessUrl` before `expiresAt`, re-requesting
   a fresh URL when it expires.

### Validation

- Allowed content types: `image/jpeg`, `image/png`. WebP is not accepted: the runtime
  has no WebP decoder for normalization, so it is refused up front (`415
  UNSUPPORTED_MEDIA_TYPE`) and the clients do not offer it.
- Max file size configurable (`parkio.media.max-file-size`, default 10MB); empty
  files rejected. A body above the container's multipart limit (12MB file, 15MB request)
  also gets `413 FILE_TOO_LARGE`: Tomcat drops up to 32MB of a refused body
  (`server.tomcat.max-swallow-size`) so the caller sees the answer, not a reset.
- Minimum size: the shorter side of the upright photo (after the EXIF orientation) must
  be at least `parkio.media.min-image-short-edge` px (default 480, `0` = off;
  `PARKIO_MEDIA_MIN_IMAGE_SHORT_EDGE`); smaller photos get `422 IMAGE_TOO_SMALL`.
- Object keys are **generated** (`media/{random}/{uuid}.{ext}`) — the original
  filename and any user-controlled path are never trusted. Everyone who may see a photo gets
  its address, and the key is part of it: it names no owner, and every photo has a random
  folder of its own, so two addresses do not show that they belong to one account. Photos
  stored by earlier versions keep their key, `media/{ownerUserId}/{uuid}.{ext}`.
- Magic-byte detection confirms the bytes match the declared image type.
- The malware scanner receives the original upload bytes before any image parsing.
- Images are decoded, bounded by pixel limits, flattened to RGB, and re-encoded to
  server-generated **JPEG** bytes. This strips EXIF/GPS/device metadata and avoids
  storing user-supplied image structure. The original upload bytes are not stored.
- The stored image is upright (the EXIF orientation is applied) and its longest edge
  is at most 2048 px. A larger photo is scaled down while it is decoded, so the memory
  one upload takes does not grow with the photo's pixel count (see Upload capacity).
- It is stored with the **quality it was sent with**, at most 0.90. The phone app sends
  0.75 and the web 0.85; a higher quality takes more bytes (1.45 times as many for a photo
  from the phone) and does not bring back what the first rounding removed. The quality is
  read from the photo's first quantisation table: the lowest one that rounds nothing more
  coarsely. A table that cannot be read, or that not even 0.90 satisfies, means 0.90. A PNG
  is stored with 0.85.
- A **small copy** (longest edge 512 px, JPEG quality 0.80) is drawn from the same
  decoded image, after the decoded pixels are released, and stored beside it
  (`{uuid}-small.jpg` in the photo's folder, column `small_object_key`); a photo no
  larger than that gets none. Its PUT is recorded in `media_object_writes` like the
  photo's; that record stays, as `APPLIED`, until the photo's row goes, because it is all
  that leads the erasure of the version before random keys to the copy. Deleting the photo
  deletes the copy, a failed upload's cleanup removes both, and so does account erasure.
- A JPEG stored in several scans (a progressive one) makes the decoder hold all of its
  coefficients outside the Java heap, three bytes a pixel with halved chroma and six with
  full chroma, and redraw the image once per scan. Such a JPEG is refused with
  `422 PROGRESSIVE_IMAGE_TOO_LARGE` when that would take more than 36 MiB (above about
  12.5 megapixels with halved chroma, 6.3 with full chroma) or when it has 32 scans or
  more. The message of that code asks for a smaller photo or a new export, and
  `parkio.media.rejected.progressive.count` counts these refusals. Phone cameras store
  one scan, and a client that re-encodes the photo before the upload, as the mobile app
  does, never meets this refusal. The upload is decoded from memory: the decoder
  searches the bytes after the last scan it draws for the end of the image one at a
  time, which took seconds per megabyte through ImageIO's temporary file.
- Transparent PNG input is flattened onto a white background. ICC profiles are not
  preserved; stored bytes contain only the normalized image pixels.
- Stored `contentType`, object-key extension, response `contentType`, and signed URL
  object metadata reflect the normalized output (`image/jpeg`, `.jpg`).
- Duplicate detection uses the checksum of the normalized stored bytes, not the
  original upload bytes, so deduplication matches what is actually persisted.
- An upload whose normalized bytes match a file of the same owner that is not deleted
  returns that file in its current state (`200`, same `mediaId`) instead of storing a
  copy; a claimed region sent with it replaces the stored one. Should two such uploads run
  at once, on two instances, they take turns, so both get the same media (one instance runs
  one upload of an account at a time). Another owner's identical file and a deleted
  file do not count (CL-F38c). A match with a file in state `REJECTED` (no upload path
  stores one today) is still refused with `409 DUPLICATE_MEDIA`.
- **Malware scan** and **image normalization** (see below) are blocking checks before
  storage.

Image safety limits:

| Property | Env | Default |
|----------|-----|---------|
| `parkio.media.max-image-width` | `PARKIO_MEDIA_MAX_IMAGE_WIDTH` | `8000` |
| `parkio.media.max-image-height` | `PARKIO_MEDIA_MAX_IMAGE_HEIGHT` | `8000` |
| `parkio.media.max-image-pixels` | `PARKIO_MEDIA_MAX_IMAGE_PIXELS` | `40000000` |

### Upload capacity

An upload takes an upload slot before its file is read into memory and before its
transaction starts, and gives it back when the request ends. A request that gets no slot
within `max-wait` answers `503 SERVICE_UNAVAILABLE` with `Retry-After: 5`: nothing was
read or stored, and the clients offer a retry. `parkio.media.busy.count` counts these.

The slots serve every account from one queue, so what one account may take of them is limited:

- **One upload at a time.** An account has at most one upload in a slot or in the queue. A
  second one is answered `503 SERVICE_UNAVAILABLE` with `Retry-After: 5` at once, and the
  other slots stay open to everybody else. A spot has one photo, so no client needs two
  uploads at once; one that gave up waiting for an answer and sends its photo again gets
  this 503 until the first upload has ended.
- **`hourly-attempts` in any hour.** An attempt counts when it gets its slot, whatever
  becomes of it: a photo that is refused, one the account already has and a repeat with the
  same `Idempotency-Key` take a slot as well. An upload that got no slot does not count. The
  next attempt is answered `429 RATE_LIMITED` before its photo is read, and `Retry-After`
  gives the seconds until the oldest counted attempt is an hour old.

`parkio.media.limited.count` counts both, by `limit` (`parallel`, `hourly`); neither is a
rejected photo (`parkio.media.rejected.count`). Both limits live in the memory of the
instance: a restart starts the hour anew, a further instance would count on its own, and
an account's attempts are dropped once they are an hour old.

The number of slots is the smallest of:

- `max-concurrent`;
- half the JVM heap divided by the heap one upload takes at most (84 MiB with the 10 MB
  file limit: 64 MiB to decode, draw and encode, plus two copies of the file);
- the memory left outside the heap divided by what one upload takes there at most
  (44 MiB: the 36 MiB of coefficients of a progressive JPEG and the decoder's other
  buffers; a JPEG stored in one scan takes about 9 MiB). What is left is the container's
  memory limit, as the JVM reports it, less the largest heap and 256 MiB for the JVM
  itself (class metadata, compiled code, thread stacks, the collector's and the
  allocator's data). Where the JVM cannot read a limit this term is skipped and the
  startup log says so;
- half of the connection pool after one connection is left for other requests (an upload
  holds one connection and briefly needs a second).

It is never below one and is logged at startup with these figures (`Upload slots: ...`).
The hosted-beta container (768 MB, 50 % heap, pool of 8) gets two: its 384 MiB heap carries
two uploads and 128 MiB are left outside it. Any heap share of 44 to 55 % does. With 65 %,
the share of the other services and of an own `JAVA_TOOL_OPTIONS` with that value, 12 MiB
are left, less than one upload's worst case: one slot, and a warning in the startup log.
A 224 MB heap carries one. The figures
outside the heap were measured by hand and no test asserts them: 42 MiB for a
progressive JPEG at the limit, and 241 MiB for the JVM of the local stack after uploads
(224 MB heap, serial collector, first compiler tier only). A hosted instance runs G1 and
both compiler tiers and has not been measured; expect its share to be larger.
The decision is also exported as gauges: `parkio.media.upload.slots` (in effect),
`parkio.media.upload.slots.configured`, `parkio.media.upload.offheap.headroom` (bytes left
outside the heap; absent when the limit could not be read) and
`parkio.media.upload.offheap.required` (bytes one upload takes there at most); an alert on
slots below configured, or headroom below required, catches an undersized container.

`max-wait` is 20 s. A waiting request holds a servlet thread and its file, already
written to a temporary file on disk by the multipart parser, not in the heap; only the
servlet thread pool bounds how many accounts wait. A typical upload holds its slot for a
second or two, so 20 s rides out a queue of ten or more uploads instead of answering 503
when a few phones upload at once; refusing a JPEG stored in very many scans took close to
four. Once it has its slot an upload takes about 45 s at worst (scan 2 s
connect and 10 s read, decode, two storage PUTs of up to 15 s: the photo and its small
copy), so the wait and the slowest upload end within 65 s, inside the gateway's 120 s
response timeout on the media route (gateway pull request #904; with the gateway's earlier
30 s timeout this wait would turn a 503 into a gateway timeout, so this setting must not be
released before that gateway change).

One account may store `daily-limit` new files in any 24 hours; the next new photo
answers `429 MEDIA_QUOTA_EXCEEDED` and stores nothing. Its `Retry-After` gives the
seconds until a place comes free: when the oldest counted upload is 24 hours old, or,
with more uploads in the window than the limit, when enough of them are. The code is
not the `RATE_LIMITED` of the hourly attempts, which passes within the hour. Deleted
uploads count. An upload that returned a photo the owner already had does not count and
is answered at the limit too: the limit is checked where a new file would be stored. New
uploads of one account are checked one at a time, so two at once cannot both take the
last place.
Refused uploads store nothing and do not count; the hourly attempts bound those.

| Property | Env | Default |
|----------|-----|---------|
| `parkio.media.upload.max-concurrent` | `PARKIO_MEDIA_UPLOAD_MAX_CONCURRENT` | `2` |
| `parkio.media.upload.max-wait` | `PARKIO_MEDIA_UPLOAD_MAX_WAIT` | `20s` |
| `parkio.media.upload.daily-limit` | `PARKIO_MEDIA_UPLOAD_DAILY_LIMIT` | `50` (`0` = off) |
| `parkio.media.upload.hourly-attempts` | `PARKIO_MEDIA_UPLOAD_HOURLY_ATTEMPTS` | `30` (`0` = off) |

### Media lifecycle & malware scanning

Uploaded images must pass a basic anti-malware scan before they can ever be
served. The lifecycle status (`MediaStatus`) is:

| Status         | Meaning                                                                 |
|----------------|-------------------------------------------------------------------------|
| `PENDING_SCAN` | Awaiting/undergoing the scan; **not** servable. Durable initial state for a future async pipeline; rarely observed committed under the synchronous flow. |
| `READY`        | Passed every check **including** the malware scan; servable.            |
| `REJECTED`     | Rejected by validation or the scan (audit only; not persisted as a row today). |
| `DELETED`      | Soft-deleted; metadata retained, never served.                          |

**Design: synchronous, scan-normalize-store.** The upload request scans the raw
bytes in memory (ClamAV `INSTREAM` over TCP) *before* decoding or storing. A clean
scan is then decoded and re-encoded to normalized JPEG bytes; only those
server-generated bytes are written to object storage and persisted as `READY`.
Because the scan and normalization precede the write, infected, unscanned,
corrupt, oversized, or original untrusted bytes never reach storage and there is
no orphan to clean up.

**Fail-closed.** If the scan cannot be completed (clamd unreachable, timeout,
protocol/size error) the upload returns **`503 MEDIA_SCAN_UNAVAILABLE`** and no
media row or object is created. An infected file returns **`422 MEDIA_INFECTED`**
(the matched signature is logged for audit, never returned to the client). Media
never becomes `READY` without a clean scan.

**Serving gates (only `READY` media is servable):**

- `GET /api/v1/media/{mediaId}/access-url` and the internal access-url endpoint
  issue a signed URL **only** for `READY` media; non-ready media answers
  `404 MEDIA_NOT_FOUND` (no state probing).
- `GET /internal/media/{mediaId}/status` (internal, `X-Gateway-Auth` only) returns
  `{ mediaId, status }` so **parking-service rejects spot creation that references
  non-`READY` media** (parking maps it to `422 MEDIA_NOT_READY`, and a media-service
  outage to `503` — also fail-closed).

**Scanner configuration** (`parkio.media.scanner.*`, env in parentheses):

| Property          | Env                                   | Default     | Notes                                  |
|-------------------|---------------------------------------|-------------|----------------------------------------|
| `enabled`         | `PARKIO_MEDIA_SCANNER_ENABLED`        | `true`      | `false` wires a **pass-through** scanner — local dev without clamd / tests only. **Never** disable where real users are served. |
| `host`            | `PARKIO_MEDIA_SCANNER_HOST`           | `localhost` | clamd host (the `clamav` container in compose). |
| `port`            | `PARKIO_MEDIA_SCANNER_PORT`           | `3310`      | clamd TCP port.                         |
| `connect-timeout` | `PARKIO_MEDIA_SCANNER_CONNECT_TIMEOUT`| `2s`        | TCP connect timeout.                    |
| `read-timeout`    | `PARKIO_MEDIA_SCANNER_READ_TIMEOUT`   | `10s`       | Bounds how long an upload waits on the scan before failing closed. |

**Metrics** (at `/actuator/prometheus`): `media_scan_clean_total`,
`media_scan_rejected_total`, `media_scan_failed_total` (counters), and
`media_pending_scan_count` (gauge of rows in `PENDING_SCAN`; ~0 under the
synchronous flow — exists to detect stuck rows / support a future async pipeline).

> **Known limitation — this is malware scanning, not content moderation.** ClamAV
> detects malware/abuse payloads; it does **not** classify illegal or abusive
> imagery (e.g. CSAM). That still requires a dedicated provider and/or human
> moderation. AI image validation remains **advisory** unless explicitly enforced.
> Metadata stripping and re-encoding reduce privacy and parser risk; they are
> **not** abusive-content detection or CSAM detection.

### HTTP idempotency

`POST /api/v1/media/upload` requires an `Idempotency-Key` of 8-128 characters.
Frontends should generate a UUID for each upload action and reuse it only when
retrying that exact upload. A completed retry returns the original `201` response
and `mediaId` without another metadata row, outbox event, or object-storage write.

The request fingerprint contains the operation path, original filename, declared
content type, file size, and SHA-256 checksum; raw file bytes are never stored in
`idempotency_records`. Reusing a key for different upload metadata/content returns
`409 IDEMPOTENCY_KEY_CONFLICT`.

Records are scoped by authenticated user, HTTP method, operation path, and key.
They expire after `parkio.idempotency.ttl` (default `24h`). Concurrent duplicates
serialize on the database uniqueness constraint. If a persisted request is
unexpectedly still marked in progress, the service returns
`409 IDEMPOTENCY_REQUEST_IN_PROGRESS` rather than storing the upload twice.

### Photos that never became a spot

media-service consumes `parkio.parking.spot` (group `parkio.media.spot`):
`ParkingSpotCreated` marks the spot's photo attached (`attached_spot_id`, `attached_at`),
`ParkingSpotReviewFailed` of the same spot frees it (`released_at`). Events are applied once
(inbox) and in spot-time order. The photo of a spot the automatic check refused stays
single-use: nothing frees it for another upload of the same file.

`UnattachedMediaCleanupJob` (own thread, hourly) handles ready photos no spot is known to
use that are older than `parkio.media.unattached-cleanup.retention` (default `P3D`), in two
steps:

1. **Withdraw.** It asks parking-service (`POST /internal/parking/media-usage`, at most 200
   ids) and withdraws only the photos it clearly reports as unused, each in a short
   transaction behind the owner's erasure fence: the photo is no longer served, its files are
   kept.
2. **Remove**, no sooner than `removal-grace` (default `PT24H`, at least `PT10M`) after the
   withdrawal: parking-service is asked again in that run. A photo now in use is restored and
   served again. For the others the row is marked as being removed, every stored version of
   the photo and of its small copy is deleted, then the row. A marked row is only ever
   finished, never restored, so a crash or a storage failure cannot leave a ready row without
   its files.

**Photos of deleted spots.** `ParkingSpotDeleted` (parking's ended-spot retention, D-C4) frees the
spot's photo and sets `spot_deleted_at`, unless another spot holds the photo. The next run takes
such a photo through the same two steps, with the same questions and the same `removal-grace`,
whatever its age and **also in dry run**: parking-service sends the event only once its own dry
run is off, so that is the switch. `enabled=false` stops these too; they wait and are taken later.

No answer, an unclear answer, an erased owner or a parking-service without the endpoint keeps
the photo. On by default in **dry run** (`parkio.media.unattached-cleanup.dry-run=true`): it
counts and logs and deletes nothing. Gauges:

- `parkio_media_unattached_cleanup_dry_run_candidates`: photos parking-service confirmed as used
  by no spot (what a run would withdraw). A run in which parking-service gave no clear answer
  leaves it unchanged.
- `parkio_media_unattached_cleanup_usage_unknown`: rows skipped in the last run because
  parking-service gave no clear answer (log line "unknown: parking-service gave no answer").
- `parkio.media.unattached.candidates`: all candidates of the last run. A run stops after
  `max-batches-per-run` batches per step; the log line then says the count is capped.

**Owner step:** switch dry run off only when `usage_unknown` is 0, the
`dry_run_candidates` number was read, and moderation-service has no open case left about a photo
no spot uses: the job asks parking-service only, not moderation-service. The automatic check opens
no such case any more; the ones from before are closed with the spot moderation runbook ("Cases of
spots the automatic check refused", step 5). **Switching back:** with dry run on again, or
`enabled=false`, rows already withdrawn stay withdrawn (not served, files kept), neither
restored nor removed, until the job runs with dry run off again (or the owner's account is
erased). A photo whose owner stored the same file again while it was withdrawn and that a spot
turns out to use stays deleted with its files (counter
`parkio_media_unattached_cleanup_restore_conflicts_total`) until that spot is deleted.

| Setting (`parkio.media.unattached-cleanup.*`) | Env | Default |
|---|---|---|
| `enabled` | `PARKIO_MEDIA_UNATTACHED_CLEANUP_ENABLED` | `true` |
| `dry-run` | `PARKIO_MEDIA_UNATTACHED_CLEANUP_DRY_RUN` | `true` |
| `retention` | `PARKIO_MEDIA_UNATTACHED_CLEANUP_RETENTION` | `P3D` |
| `removal-grace` (≥ `PT10M`) | `PARKIO_MEDIA_UNATTACHED_CLEANUP_REMOVAL_GRACE` | `PT24H` |
| `batch-size` (≤ 200) | `PARKIO_MEDIA_UNATTACHED_CLEANUP_BATCH_SIZE` | `100` |
| `fixed-delay-ms` | `PARKIO_MEDIA_UNATTACHED_CLEANUP_FIXED_DELAY_MS` | `3600000` |

parking-service is reached at `parkio.parking.client.base-url` (`PARKIO_PARKING_SERVICE_URI`)
with the internal gateway secret. Deploy parking-service with or before media-service.

### Events (outbox)

`MediaUploadedEvent` is written to the outbox in the same transaction as a successful
upload; `MediaRejectedEvent` is recorded (in its own transaction) on rejection.
An upload that returned the owner's existing media writes neither. `MediaOutboxRelay`
publishes relayable rows to Kafka using the local
transport `EventEnvelope`; consumers must ignore unknown envelope fields for
forward compatibility.

## Configuration

Object storage is configured via `parkio.media.storage.*` (`endpoint` for internal SDK
ops, `public-endpoint` for presigned GET URL host, `bucket`, `access-key`,
`secret-key`, `region`). Credentials are injected via environment variables; the
defaults are **local-dev only** and must be overridden elsewhere (ai-context/07).
In Docker compose, use `PARKIO_MEDIA_STORAGE_ENDPOINT=http://minio:9000` and
`PARKIO_MEDIA_STORAGE_PUBLIC_ENDPOINT=http://localhost:9000` so SigV4-signed URLs
match the browser host.

Upload image-normalization limits are configured with `parkio.media.max-image-width`,
`parkio.media.max-image-height`, and `parkio.media.max-image-pixels`. Keep these
bounded in production to avoid decompression bombs and excessive memory use.

## Run locally

From the repository root:

```bash
./gradlew :services:media-service:bootRun
```

The malware scanner is **enabled by default** and fails closed, so `bootRun`
without a reachable clamd will reject uploads with `503`. For local dev either run
the `clamav` compose service (`docker compose up clamav`) and point the scanner at
it, or disable scanning explicitly:

```bash
PARKIO_MEDIA_SCANNER_ENABLED=false ./gradlew :services:media-service:bootRun
```

The H2-based test suite runs with the scanner disabled; scan behaviour is covered
by unit tests with a fake scanner and by `MediaScanUploadTest` with a mocked one.

## Build & test

```bash
./gradlew :services:media-service:build
```

The normal build uses H2 and does not require Docker. The opt-in infrastructure
test starts PostgreSQL 16 and MinIO, runs all Flyway migrations with Hibernate
validation enabled, and exercises upload/stat/delete plus presigned GET URL
generation (including an unauthenticated fetch of the signed URL) through the
real `MinioMediaStorageAdapter`:

```bash
./gradlew :services:media-service:integrationTest
```

The integration test uses only disposable test credentials and a test bucket,
and is skipped cleanly when Docker is unavailable.

## Docker

```bash
docker build -f services/media-service/Dockerfile -t parkio/media-service .
docker run -p 8084:8084 parkio/media-service
```
