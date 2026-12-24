# Erasure participant ACK outbox contract (U05)

A participant may report `SUCCESS` for an erasure request only after its local
erase has committed. Sending the ACK from inside the erase transaction (the
original `AuthErasureAckClient` call) is unsafe: a rollback or commit failure
after the call leaves the coordinator with a `SUCCESS` for data that still
exists. An `afterCommit` callback is not enough either: a crash between commit
and send loses the ACK.

This contract reuses each service's existing transactional outbox and relay and
auth's existing Kafka ACK consumer. It adds no new framework or topic. Two
participants add schema. Media adds three tables or columns:
- `media_erasure_jobs` (V14) for object deletion that is still pending;
- a claim token on it (V15);
- the object write ledger `media_object_writes` (V16).

Analytics adds DLQ columns to its existing outbox for its new relay (V10).

## Rollout status (deployed 2026-10-12; production acceptance 2026-10-12)

Source merge, deployment and production acceptance are separate states.

| Participant | PR | Source on `api` | Deployed image id (parkio-civo-prod, release PIN `f888a81b`) | Production acceptance |
|-------------|----|-----------------|--------------------------------------------------------------|-----------------------|
| gamification | #132 | merged (`1146211f`) | `sha256:adb2efbca96b` | PASS, 2026-10-12 |
| user | #133 | merged (`5e417266`) | `sha256:f699b9866e1e` | PASS, 2026-10-12 |
| moderation | #135 | merged (`6ac15ad8`) | `sha256:0d77f5cbab95` | PASS, 2026-10-12 |
| parking | #137 | merged (`5617866c`) | `sha256:3888df056491` | PASS, 2026-10-12 |
| analytics | #138 | merged (`294dd4c9`) | `sha256:86ffd98aab28` | PASS, 2026-10-12 |
| ai-validation | #139 | merged (`f3778407`) | `sha256:c9ee9a69e5df` | PASS, 2026-10-12 |
| notification | #140 | merged (`89f66ca4`) | `sha256:df23b8da8c97` | PASS, 2026-10-12 |
| media | #141 | merged (`01f7e442`) | `sha256:db3065e39a70` | PASS, 2026-10-12 |

- **Deployed.** Release PIN `f888a81b113c0c486ea0949067779443857e644d`, deployed 2026-10-12:
  - media and parking: published images built from `504b9cb4`, D6a and D6b;
  - the other six: built on the host from the PIN, D7.

  Every participant's migrations are applied. The image ids are those of the host's deployed manifest (final
  acceptance E, 2026-10-12T14:07:07Z):
  - gamification: `sha256:adb2efbca96b1d84bcff51b4890afd5d4cdf0fbb45556112d584a252244f8fc1`
  - user: `sha256:f699b9866e1e54a2f8c93038bb96912dc00a5a1912ff4b21b7dd9a77c5bc837e`
  - moderation: `sha256:0d77f5cbab954d746f068ce2342dd3b092a75215a27dff0f464a4dd25be1b7af`
  - parking: `sha256:3888df0564910477d376a7d8ed8f6c4991e02e66a643f67ca8f2de5a067f96a9`
  - analytics: `sha256:86ffd98aab2871be4f939aa281b6e3df5a7fc46d29ee69ef0de712180a87146b`
  - ai-validation: `sha256:c9ee9a69e5dfb03982339e04a058ea7bed186f0d2af15411126228151baf1043`
  - notification: `sha256:df23b8da8c9751a44d90e971071ee6d35c90277108b3c2291d66e839f61244c1`
  - media: `sha256:db3065e39a7086e6c740980de0ad2b3c0abda14676e3398d65d43e720e9b7c72`
- **Production acceptance (PRIV-001A, 2026-10-12).**
  - One synthetic principal was registered through the invite route and deleted canonically.
  - The request reached `COMPLETE` with a `SUCCESS` ACK from all eight participants. The account ended `ERASED`,
    with its tombstone email.
  - Request id `c741c998-9c77-4d34-8188-3be88e92772d`; window run `20261012T222911Z`.
  - The window's temporary settings were restored, and the snapshot comparison found every other container
    unchanged.
- **A failed or unconfirmable participant (criterion 3).** This was proven without stopping a production service,
  by coordinator-level fault injection on the deployed commit together with the participants' SUCCESS-only ACK
  code:
  - `AccountErasureParticipantContractPostgresIT` at `f888a81b`: 57 tests, 0 failures. A missing ACK, for every
    participant, leaves the request `IN_PROGRESS`; a `FAILED` ACK gives `FAILED_RETRYING`; invalid statuses and
    duplicate ACKs never count. None of them reaches `COMPLETE`.
  - The Backend integration tests on `f888a81b` (CI run 38238604432) passed.
  - Participants ACK only `SUCCESS`, after their erase commits, so a failing participant sends no ACK.
- **No HTTP ACK.** No participant's source on `api` sends the HTTP ACK any more. A service still running an image
  built from earlier source would keep the HTTP ACK inside its erase transaction (the U05 defect) until it is
  redeployed.

## Participant side

1. In the same `@Transactional` method as the local erase (tombstone first, then
   deletes/anonymization), append one outbox row:

   | Column | Value |
   |--------|-------|
   | `aggregate_type` | `AccountErasure` |
   | `aggregate_id` | `erasureRequestId` |
   | `event_type` | `UserErasureAcknowledged` |
   | `event_id` | `nameUUIDFromBytes("<requestEventId>:<erasureRequestId>:<service>:ack")` |
   | `payload` | `{eventId, erasureRequestId, authUserId, serviceName, status, occurredAt}` |

   `status` is `SUCCESS`. A handler that fails throws; its transaction rolls back
   with the outbox row, and the erase command is retried by the consumer (then
   dead-lettered by the service's container factory). No `SUCCESS` is ever
   written for work that did not commit.

2. The service's outbox relay publishes only committed rows. Rows with
   `aggregate_type = AccountErasure` go to `parkio.privacy.erasure` (owned and
   provisioned by auth), keyed by `erasureRequestId`, wrapped in the standard
   `EventEnvelope` with `eventType` header `UserErasureAcknowledged`. A row is
   marked published only after the broker ack; otherwise it stays queued and
   the next poll retries it. Delivery is at-least-once.

3. Nothing else sends the ACK. The participant no longer calls
   `POST /internal/erasure/acks`.

### Event identity and duplicates

- The ACK `eventId` is derived from the **incoming request event's** `eventId`,
  plus the request id and service name.
  - Kafka redelivery of the same request event re-runs the full erase
    (idempotent: tombstone upsert, deletes, sentinel rewrite) and re-derives the
    same ACK `eventId`. The outbox appender skips an `eventId` that is already
    present, so the redelivery adds no second row. It cannot skip unfinished
    work: an ACK row exists only if an earlier transaction committed the erase
    together with it, and the erase itself is always re-run.
  - A coordinator replay (`replayTombstones` / Kafka republish) carries a **new**
    request `eventId`, so it queues a fresh ACK. That lets a coordinator whose
    ACK state was lost (for example after a restore) still converge.
- `serviceName` is the participant's configured name (`gamification`); it must
  match an entry in auth's `parkio.privacy.account-erasure.participants`.

## Coordinator side (auth, unchanged code)

`ErasureAckKafkaConsumer` → `AccountErasureApplicationService.handleAcknowledgement`,
one transaction:

- inbox claim by `eventId` (duplicate `eventId` → no-op);
- ACKs from names outside the configured participant set are ignored;
- upsert `erasure_service_acks` by `(erasure_request_id, service_name)`, so a
  replayed ACK with a new `eventId` does not add a row;
- `FAILED` → request `FAILED_RETRYING`, never `COMPLETE`;
- a status outside `SUCCESS`/`FAILED` violates `chk_erasure_service_acks_status`,
  the transaction (inbox claim included) rolls back, the consumer rethrows and
  the auth container factory retries and dead-letters it;
- `COMPLETE` only when the `SUCCESS` count reaches the configured participant
  count (default eight: `user, parking, media, moderation, gamification,
  notification, analytics, ai-validation`).

`AccountErasureParticipantContractPostgresIT` pins this on PostgreSQL for every
participant: missing, `FAILED`, unknown status, duplicate and replayed ACKs.

## Terminal failure

- **Erase fails permanently:** no ACK row, so no `SUCCESS`; the request stays
  `IN_PROGRESS` and the `AccountErasureStuck` alert fires.
- **Media objects cannot be confirmed gone** (storage outage, object-lock
  retention, an object in another bucket), **or a media PUT of the user could
  still be applied** (a write of unknown outcome whose object has not been
  observed):
  - the media job stays pending and retries with backoff, with no attempt cap;
  - there is no `SUCCESS`, and the request stays `IN_PROGRESS`;
  - `AccountErasureStuck` fires;
  - `parkio.media.erasure.jobs.pending` stays above zero; for unknown-outcome
    writes, `parkio.media.object_writes.outcome_unknown` does too.
- **ACK row cannot be published:** deterministic poison counts toward
  `parkio.kafka.relay.max-attempts` and is dead-lettered
  (`parkio.outbox.deadlettered`) for redrive. Transient broker failures
  (`RetriableException` / `TimeoutException`, including inside
  `KafkaProducerException`) defer without consuming that budget until
  `parkio.kafka.relay.max-transient-deferral-ms` (default 900000 ms / 15 minutes)
  since `first_transient_failure_at`; after the ceiling, polls count again and
  the row can dead-letter (R-07). The request stays `IN_PROGRESS` until a
  successful publish, so the failure is safe: no false `COMPLETE`.

### Broker outage vs poison (CL-N12 / B11 / R-07)

Relay send failures are classified:

- **Transient broker failures** — only `RetriableException` and
  `TimeoutException` (also when nested in `KafkaProducerException`). The row
  stays unpublished; `first_transient_failure_at` / last-failure metadata are
  recorded. The dead-letter attempt budget is **not** consumed until
  `parkio.kafka.relay.max-transient-deferral-ms` (default **15 minutes**) has
  elapsed. After that ceiling each failed poll counts toward
  `parkio.kafka.relay.max-attempts` and the row can dead-letter even if the
  payload is fine. Operators must clear the outage and redrive per
  `docs/operations/dlq-redrive-runbook.md`. No false `COMPLETE`.
- **Deterministic poison** (unroutable aggregate type, unreadable payload):
  counts toward `parkio.kafka.relay.max-attempts` and dead-letters when
  exhausted; retained for redrive.

Participant inventory (nine copy-pasted relays): auth, user, parking, media,
moderation, notification, gamification, analytics, ai-validation. All share this
classification after CL-N12 / R-07.

## Rolling out to another participant

Per participant subtask:

1. Append the ACK event to that service's outbox in the erase transaction, with
   the `eventId` derivation above; remove the in-transaction HTTP ACK call.
2. Make the service's outbox append skip an existing `eventId`. Where the
   existing outbox port is typed to one domain event (user-service), add a
   dedicated ACK port/adapter over the same `outbox_events` table instead of
   widening that port.
3. Route `AccountErasure` rows to `parkio.privacy.erasure` in the relay.
4. Add a PostgreSQL + Kafka IT mirroring `AccountErasureAckOutboxPostgresIT`
   (gamification, user): commit failure → no row and no record; publisher
   failure → retried by a fresh relay; duplicate and replayed delivery. Give
   the real-broker test producer a realistic `max.block.ms` (first send to a
   not-yet-created topic can exceed a couple of seconds).
5. Media must additionally cover object-storage delete before `SUCCESS`
   (see media under "Participant specifics").
6. Inspect the full erase scope, not only the handler's statements: copies of
   the user id inside JSON/text columns, ids derived from the user id, and
   uniqueness constraints that make a sentinel rewrite skip or fail a row. A
   whole-schema residue scan in the IT (every uuid/text/json column) catches
   these; see "What remains after SUCCESS" for what each scan may exclude.

## Participant specifics

- **moderation (V14):** `uq_user_reports_reporter_target_reason` and
  `uq_appeals_case_user` are partial unique indexes that exempt the erased-user
  sentinel, so identity rewrites are unconditional. The former `NOT EXISTS`
  guards left the real user id behind when the sentinel already held an
  equivalent row, and a reporter's reports against two erased users failed the
  second erase. Real-user uniqueness is unchanged.
- **parking:** the shadow ledgers serialize the subject into JSON
  (`trust_ledger`, `trust_snapshot`, `fraud_evaluation_ledger`,
  `pending_reward_ledger`); anonymization rewrites the id there too. A trust
  snapshot's id is derived from its subject, so the user's snapshot is re-keyed
  to the sentinel-derived id, or deleted when the sentinel already has one.
  The shadow jobs read an outcome's owner when they claim a batch and write
  each row later; each row passes the owner write fence in its own transaction,
  so an outcome claimed before an erasure is not written under the erased user
  after it.
- **analytics (V10):** analytics had the outbox table but no relay; it now has
  `AnalyticsOutboxRelay` (same shape as the other relays, DLQ columns via V10)
  and publishes only erasure ACKs.
- **media (V14–V16): owner write fence, object write ledger, two-phase erase,
  metadata deleted.** PRIV-001's policy matrix says "User-owned media: delete
  metadata + object storage". The old handler only soft-deleted the rows, which
  kept `owner_user_id`, the object key (it embedded the user id), the checksum and
  the perceptual hash.

  **Storage write-completion contract.** The guarantee below rests on these
  facts about PUT and DELETE requests to an S3-compatible store. Request
  authentication, request acceptance, client timeout and server-side completion
  are four different things:
  - **Authentication and acceptance.** SigV4 bounds when a request may still be
    *accepted*: AWS says a request "must reach AWS within five minutes of the
    time stamp". MinIO RELEASE.2024-09-13T20-26-02Z rejects a request whose
    `x-amz-date` is more than 15 minutes from its clock. It checks this once,
    when the request is dispatched, before the handler reads the body
    (`cmd/auth-handler.go`, `globalMaxSkewTime` in `cmd/globals.go`).
    Nothing ties the completion of an accepted request to its signature date.
    MinIO's own request deadline only limits time spent waiting in its queue.
  - **Client timeout.** OkHttp's call timeout bounds how long *the client*
    waits ("the entire call ... server processing, and reading the response
    body"). It says nothing about what the server does. A request whose client
    timed out, or whose connection broke after sending, may still be applied,
    including after a delay in the network path. A TCP-relay test shows exactly
    that.
  - **Server-side completion.** S3 "never adds partial objects; if you receive
    a success response, Amazon S3 added the entire object". Neither AWS nor
    MinIO documents an upper bound on when an accepted PUT completes. Go's HTTP
    server cancels a request's context when the client disconnects; MinIO does
    not document that it abandons a PUT then.
  - **Client retries.** One upload call can transmit its PUT more than once
    without the caller seeing it. OkHttp 4.12 (`RetryAndFollowUpInterceptor`)
    has three such paths:
    - *recovery*: after a failed attempt it may send the request again on a new
      connection, even once the body was sent, unless the body is one-shot;
    - *follow-ups that resend the body*: a 503 with `Retry-After: 0`, a 408, a
      421 on a coalesced HTTP/2 connection, a 307 or 308 redirect, and an
      authentication challenge (401/407) when an authenticator is configured.
      OkHttp skips each of these when the request body is one-shot;
    - *redirects that drop the body*: a 300, 301, 302 or 303 turns the PUT
      into a GET, whose reply then stands for the PUT. That GET has no body, so
      a one-shot body does not stop it; only a client that follows no
      redirects does.

    The MinIO Java SDK 8.6.0 turns off only recovery, and only for PUT/POST
    bodies that are not byte arrays (S3Base, "Issue #924"). Its request body is
    not one-shot: it re-reads the buffered part. The SDK itself repeats no PUT;
    its only own retry is a second HEAD after a region redirect, which a
    configured region (default `us-east-1`) never triggers. The upload code
    calls the store once per upload; the idempotency wrapper runs the upload at
    most once per request. An independent review showed the consequence: a 503
    with `Retry-After: 0`, then a 403 to the resent PUT. The 403 was read as a
    rejection, the write was forgotten, and `SUCCESS` was queued while the first
    transmission could still be applied.

  Conclusion: no finite time bound makes a PUT of unknown outcome harmless.
  Media does not wait out a time window. It records such writes and keeps
  `SUCCESS` blocked until each one is accounted for.

  1. **Owner write fence.** Every write path for a user's media starts by
     joining that user's fence: upload, claimed-region update and owner delete.
     - The fence is a PostgreSQL transaction-scoped advisory lock (class
       `MED1`, key = hash of the user id) taken shared.
     - Under it the write reads the user's tombstone. If the tombstone exists,
       the write is refused with `ACCOUNT_ERASED` (HTTP 403) before it stores
       anything. Its transaction, the idempotency claim included, rolls back.
     - An admitted write holds the fence until its transaction ends.
     - The erasure takes the same lock exclusively. There is no in-memory lock:
       PostgreSQL releases it on commit, rollback or a lost connection.
     - Two users whose keys collide only wait for each other; the tombstone
       check is per user.

     The fence orders database transactions only. A storage request that
     outlives its transaction is not covered by it; the next item covers that.
  2. **Object write ledger (V16).** An upload records its PUT in
     `media_object_writes` as `PENDING` before sending it, in a transaction of
     its own that survives the upload's rollback or a crash.
     - **One PUT per upload, transmitted at most once.**
       - The part size is at least the content length, so there is no
         multipart upload.
       - The storage client's single-transmission guard
         (`SingleTransmissionInterceptor`) makes every request body one-shot.
         OkHttp then does not send the body again: no recovery once the body
         went out, and none of the follow-ups that resend it.
       - Redirects are stopped separately. The client is built with
         `followRedirects(false)` and `followSslRedirects(false)`, so it
         follows no 3xx reply, including a 300, 301, 302 or 303 that would turn
         the PUT into a GET. It also uses no proxy (`Proxy.NO_PROXY`).
       - Each upload uses a fresh key.

       Regression tests run the production client and SDK against scripted
       replies (`MediaObjectWriteRetryIT`, `StorageClientSingleTransmissionTest`).
       Each sees one transmission:
       - without these settings, a 503 with `Retry-After: 0`, a 307 and a 308
         resent the PUT with its body, and a 301, 302 and 303 replaced it with a
         GET;
       - a 401 and a 408 were not resent even before: no authenticator is
         configured, and the SDK's per-call setting already blocked the 408
         retry;
       - after a reply, no second connection is opened.

       A 300, a 407 proxy challenge and a 421 on a coalesced HTTP/2 connection
       were checked against the OkHttp source only, with no runtime test.
       OkHttp handles a 300 in the same branch as a 301. Without a proxy, it
       treats a 407 as a protocol error, and it skips a 421 follow-up for a
       one-shot body. A PUT whose connection breaks after sending is also sent
       once (`MediaDelayedObjectWriteIT`).

       A request without a body is not guarded. Listings, HEAD and
       version-specific deletes keep OkHttp's recovery (falling back to a
       host's other addresses, replacing stale pooled connections) and its
       follow-ups for a 503 with `Retry-After: 0`, a 408, or a 421 on a
       coalesced HTTP/2 connection, so one such call can transmit its request
       more than once. Repeating them is harmless.
       For the PUT the SDK turns recovery off, so an upload to a host whose
       first address refuses fails with nothing sent.
     - **Confirmed.** When the store confirms the PUT, the write becomes
       `APPLIED`, and the committed media row takes over from it. The photo's
       write is deleted in that row's transaction. The write of its small copy
       stays `APPLIED` until the row goes: the row names the copy too, but the
       erasure of the version before random keys (below) looks only at the
       photo a row names, the owner namespace and this ledger, and one step
       back must not leave the copy behind.
     - **Rolled back.** If the upload rolls back, its cleanup deletes the
       object and then forgets the write.
     - **Rejected.** A write the store certainly did not apply is forgotten at
       once. The adapter judges this from the guard's evidence about every
       transmission of the call, never from the last reply alone. A write
       counts as rejected in two cases only:
       - no attempt sent any byte of the body;
       - the store answered the body's only transmission with a 4xx, and no
         follow-up request was made.

       A reply to a later request, or a failed later connection, never counts.
     - **Unknown.** Every other failure leaves the write `PENDING` with an
       unknown outcome: a timeout, a broken connection after sending, a 5xx or
       3xx reply, a crash.
  3. **Phase 1.** One short transaction, with no storage I/O and no ACK.
     - It takes the fence exclusively first, so it waits for every admitted
       write transaction to commit or roll back.
     - It then writes the tombstone, soft-deletes the user's media rows (no
       longer served), deletes the user's idempotency records, and opens a
       `media_erasure_jobs` row keyed by the ACK event id. On redelivery the
       row is kept and attempted again.
     - From its commit on, every media write of the user is refused, and no new
       ledger entry can appear for the user.
  4. **Phase 2.** `MediaObjectErasureWorker` claims the job (a `claim_token`
     plus a lease end in `next_attempt_at`) and works outside any transaction.
     - **Media rows.** For each media row, soft-deleted ones included, it lists
       the versions and delete markers of exactly the keys the row names: the
       photo and its small copy. Each lookup fetches one page: one
       ListObjectVersions call with the key as prefix (see "Bounded attempts"
       for what one call means on the wire). Keys are listed in order, and a key
       sorts before every longer key it prefixes, so the key's own entries come
       first. Keys that only share the prefix are never paged through. The
       worker removes each entry by version id until a fresh listing is empty;
       for a key, an empty listing is backed by a HEAD. Then a short
       transaction deletes the row and its validation results.
     - **Owner namespace.** Earlier versions stored every object of a user under
       `media/<userId>/`. It then empties that namespace the same way, one
       listing call per page. An orphan's absence there rests on the prefix
       listing alone, with no HEAD, because no key is known for it.
       - A newer key is random and tells nobody whose object it is: the key is
         part of the address that everyone who sees the photo gets. Such an
         object has no namespace to find it by. From before its PUT until it is
         confirmed gone, a ledger entry or a media row names it.
       - An object version found there proves that every recorded write of its
         key was applied. A delete marker proves nothing: a delete made it.
       - Before the version is removed, the worker commits that observation for
         all of the user's `PENDING` writes of that key (by user and key, in
         the database).
       - A failure or restart between the two steps keeps the observation.
     - **Ledger entries.** Last, it goes through all of the user's ledger
       entries, 100 per query:
       - an `APPLIED` write is forgotten once its key is confirmed empty;
       - a `PENDING` write is settled only once an object version of its key
         has been observed: the worker commits it as `APPLIED`, removes the
         object, then forgets the write;
       - while a `PENDING` write's object has never been seen, the attempt
         queues no `SUCCESS`. It records "N object write(s) of unknown
         outcome; SUCCESS waits until each is observed" on the job and retries
         with capped backoff.
  5. **Completion.** One transaction:
     - takes the fence exclusively;
     - requires that this attempt still holds its claim and that the lease has
       not expired;
     - re-checks that the user owns no media row and no ledger entry;
     - then deletes late idempotency records, queues the ACK and deletes the
       job.

     An expired or taken-over claim never finalizes, and cannot record a
     retry or release.

  Every storage delete removes versions by version id. That covers the
  worker, the upload's rollback cleanup and the owner delete, which removes the
  object only after its soft delete committed; the HEAD fallback
  uses the current version id. So a delete that reaches the store late can only
  remove data; it can never add a delete marker. AWS documents that a simple
  DELETE in a versioning-enabled bucket inserts a delete marker. The tested
  MinIO release added none for a key without versions.

  **What `SUCCESS` means for media.** A media `SUCCESS` is queued only when
  all of the following hold at its commit:
  - the user owns no media row and no ledger entry;
  - no media write transaction of the user is open, and none can be admitted;
  - every PUT the user's uploads ever sent is accounted for:
    - committed with a row that the erasure deleted after removing its
      versions;
    - or rejected by the store: no byte of it was sent, or its only
      transmission got a 4xx;
    - or applied, with its object observed and removed;
  - the worker removed every listed version of each of the user's keys and of
    the owner namespace, and saw a fresh empty listing afterwards (HEAD-backed
    for keys).

  No media metadata, ledger entry or job state of the user outlives `SUCCESS`,
  apart from the tombstone and the transport copies listed below. Never
  `SUCCESS` while either of these holds:
  - an object cannot be confirmed gone (object-lock retention, another bucket,
    an object still listed after its delete, a storage outage);
  - a PUT of the user could still be applied.

  **Bounded attempts.** An attempt checks its deadline (`attempt-budget-ms`,
  60 s) before every storage call.
  - A storage call is one delete or one listing. A listing fetches exactly one
    page of at most `listing-page-size` entries: one SDK ListObjectVersions
    invocation, which is one OkHttp call. The SDK's listing iterator, which
    starts a new call for each further page on its own, is not used. An
    exact-key lookup adds a HEAD call when it lists nothing.
  - One OkHttp call is not one HTTP transmission. Listing, HEAD and DELETE
    requests have no body. Within one call, OkHttp may send such a request
    again after a failed attempt, or as a follow-up to a 503 with
    `Retry-After: 0`, a 408, or a 421 on a coalesced HTTP/2 connection. An
    independent review reproduced it: one listing call sent two GETs after a
    503 with `Retry-After: 0`.
  - Each call is bounded by the end-to-end `call-timeout` (15 s), including
    every transmission and follow-up within it. OkHttp: "If the call requires
    redirects or retries all must complete within one timeout period."
  - With a configured region (default `us-east-1`), the storage work left when
    the budget runs out is at most two calls, a key listing and its HEAD, each
    within `call-timeout`. This is what the startup rule below reserves. No
    bound on the number of transmissions is claimed, and database work is not
    covered.
  - Without a configured region, the SDK adds a GetBucketLocation call for a
    bucket it has not cached yet, and after a region redirect it repeats a HEAD
    with a fresh lookup. The two-call bound then does not hold.
  - Progress needs no listing marker: the next listing starts afresh and shows
    what is left after the removals. A version listed again after its removal
    fails the attempt.
  - The service refuses to start unless all of these hold:
    - `attempt-budget-ms` > 0;
    - `lease-ms` > 0;
    - all four storage timeouts > 0 (OkHttp reads 0 as "no timeout");
    - `lease-ms` >= `attempt-budget-ms` + 2 x `call-timeout` + 10 s. The
      defaults give 120 s >= 100 s.
  - A budget stop releases the claim and keeps the progress made so far; no
    failure is counted.
  - Database statements are not on the budget: the fence wait, row deletes,
    ledger updates and the completion transaction. A late completion is
    refused by the lease check.
  - The Kafka consumer thread runs phase 1, which can wait for the user's
    admitted write transactions, and one immediate attempt.

  Metrics:
  - `parkio.media.erasure.jobs.pending`
  - `parkio.media.object_writes.outcome_unknown` (ledger entries of unknown
    outcome, all users)
  - `parkio.media.erasure.object.delete.failed`
  - `parkio.media.erasure.attempt.failed`
  - `parkio.media.erasure.attempt.budget_exhausted`

  **Known limitations (media).**
  - **A write of unknown outcome can block erasure indefinitely.** A `PENDING`
    write whose object never appears keeps its owner's erasure pending. That
    happens when the request was lost, or the process crashed between
    recording and sending. No automated rule settles it, because no evidence
    shows that the request can no longer be applied. It stays observable:
    - the request stays `IN_PROGRESS`;
    - `AccountErasureStuck` fires;
    - the outcome-unknown gauge stays above zero;
    - `last_error` says why.

    How operators may resolve such a write is an open decision. It is not
    decided here.
  - **Topology assumptions.** "Observed once" settles a write only if its PUT
    is applied at most once.
    - The client side is enforced and tested: one PUT per upload, transmitted
      at most once (the guard; no redirect; no proxy), and a fresh key per
      upload.
    - The network path cannot be enforced by the client. HTTP treats PUT as
      idempotent, so a proxy, load balancer or service-mesh retry policy may
      repeat it, and that would break the assumption.
    - The supported deployment connects media-service directly to MinIO. Any
      intermediary in between, and its retry behaviour, must be checked at
      rollout.
  - **PUT address fallback.** The MinIO SDK turns OkHttp's recovery off for
    the PUT. An upload to a host whose first address refuses the connection
    therefore fails (nothing sent, recorded as rejected) instead of trying
    the host's next address. Other storage calls keep the fallback.
  - **H2.** The fence is PostgreSQL-only. On the H2 database of the context
    tests only the tombstone check runs. Every deployed profile uses
    PostgreSQL.
  - **Stuck jobs.** There is no terminal attempt cap. A job that can never be
    confirmed retries with capped backoff (object-lock retention, another
    bucket, a write of unknown outcome). The request stays `IN_PROGRESS` and
    `AccountErasureStuck` fires. How operators resolve a stuck job is an open
    decision. Until it is made, operators diagnose and escalate per
    `docs/operations/dlq-redrive-runbook.md`, "Media: an object that cannot be
    confirmed gone".
  - **V14 edited in place.** V14 changed after its first review, while no
    release contained it. Check at rollout that no database applied an earlier
    V14. V15 and V16 only add.

  Storage topology: the checked-in Compose bucket is unversioned
  (`docker/docker-compose.yml`, `minio-setup`), while
  `production-readiness.md` recommends versioning. Deletes work by version, so
  enabled and suspended versioning are handled. An object-lock bucket fails
  closed while a retention period holds. The deployed bucket mode and the
  service's bucket permissions (version listing and deletion) are not recorded
  in the repository; check them at rollout.

### Participant inventory

| Participant | ACK path | Relay | PR |
|-------------|----------|-------|----|
| user | outbox (`ErasureAckOutbox` port) | `UserOutboxRelay` | #133 |
| parking | outbox + ledger JSON scrub | `ParkingOutboxRelay` | #137 |
| media | outbox after every stored version is confirmed gone and every recorded object write is accounted for, under the owner write fence and a live claim; metadata deleted | `MediaOutboxRelay` | #141 |
| moderation | outbox + sentinel-exempt uniqueness (V14) | `ModerationOutboxRelay` | #135 |
| gamification | outbox (pilot) | `GamificationOutboxRelay` | #132 |
| notification | outbox | `NotificationOutboxRelay` | #140 |
| analytics | outbox | `AnalyticsOutboxRelay` (new, V10) | #138 |
| ai-validation | outbox | `AiValidationOutboxRelay` | #139 |

## What remains after SUCCESS

| Data | Where | Why | Until |
|------|-------|-----|-------|
| `auth_user_id`, `erased_at` | `erased_user_tombstones` (each participant) | Resurrection prevention (PRIV-001) | Tombstone retention, longer than backup retention |
| ACK row (`erasureRequestId`, `authUserId`) | participant `outbox_events` | Auth's ACK contract | Published rows: the existing outbox retention (`RetentionCleanupJob`, P7D, [kafka-transport.md](kafka-transport.md)) |
| Event copies written before the erase, e.g. `MediaUploaded` (`ownerUserId`, object key, checksum) | participant `outbox_events`, Kafka topics | Event transport, not product state | The same outbox retention; topic retention (Kafka records are not erased) |
| Sentinel-rewritten shared facts (spots, moderation records, point transactions, AI requests) | participant tables | PRIV-001 matrix: retain, identities → sentinel | Retained, without the user id |
| Staff `moderator_id` on decisions | moderation | Audit (PRIV-001) | Retained |

Only media has pending state between its commit and its `SUCCESS`:
- the job;
- the soft-deleted rows;
- the user's object write ledger entries.

They hold the user id and object keys. They are needed to finish the erasure
and are deleted before the ACK. A PUT that could still be applied blocks
`SUCCESS` instead of leaving an object behind it.

Transport retention predates U05 and applies to every service; U05 adds no
retention period and changes none. Owner decision B6 (2026-10-03) accepts the
source-policy bounds for the erasure transport copies:
- published outbox rows: P7D;
- `parkio.privacy.erasure`: 14 days;
- the eight provisioned DLT topics: 14 days.

PRIV-001 ("Transport copies") lists them, and records three further points:
- B6 named the eight DLT topics provisioned when it was taken. Since #199,
  media-service also provisions `parkio.dlt.media`, with the same 14 days.
- The domain topics (7 or 30 days) also carry earlier event copies, and B6 does
  not cover them.
- Kafka deletes by segment, and the live broker's topic configuration has not
  been checked.

The decision is not a legal approval.

How the per-service ITs check this (whole-schema residue scan, every
uuid/text/json column):

- media: excludes only this erasure's ACK row, and also proves that the
  retention job removes the published transport rows;
- moderation, parking, analytics, ai-validation and notification: exclude the
  tombstone table and the whole `outbox_events` table;
- gamification and user (merged): no whole-schema scan.
