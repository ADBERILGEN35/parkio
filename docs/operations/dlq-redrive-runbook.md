# DLQ / DLT Redrive Runbook

This runbook is for operators with shell access to the Parkio host. Recovery tools are intentionally private; there are no public HTTP recovery endpoints.

**An alert led you here?** `OutboxDeadletterAgeHigh`, `OutboxDeadletterGrowing`, `OutboxRedriveStillDeadlettered`:
[Outbox Inspection](#outbox-inspection) shows what was put aside. `KafkaDltGrowing`:
[Running the Kafka tool on the production host](#running-the-kafka-tool-on-the-production-host). Read the
[rules](#decision-rules) before you send anything again.

## Current Model

- **Outbox dead-lettering:** relayable rows live in each producer service database. After `parkio.kafka.relay.max-attempts`, relays set `dead_lettered = true` and stop claiming the row. The original `event_id`, payload, aggregate metadata and trace/correlation metadata stay unchanged.
- **Outbox recovery metadata:** relay-owning services store `recovery_attempt_count`, acknowledgment fields, last recovery action fields, and immutable `outbox_recovery_audit` rows.
- **Kafka DLT:** consumers publish a record they give up on to `parkio.dlt.<service>` via `DeadLetterPublishingRecoverer`, with the value they received. How long they try first is in [kafka-transport.md](../architecture/kafka-transport.md#consumer-error-handling). Letters written by older images are stored differently: see [Letters stored as a JSON string](#letters-stored-as-a-json-string). DLT depth is observed through Kafka exporter retained offset depth, not an app counter.
- **Traceability:** redrive preserves Kafka headers, including `traceparent`, `tracestate`, `baggage`, `eventId` and legacy `traceId` correlation id. DLT redrive adds `parkio-redrive-*` audit headers.

## Decision Rules

- Retry/redrive only after the cause is understood or fixed.
- Acknowledge only when the event is obsolete, superseded, manually remediated, or intentionally not safe to replay. Never acknowledge an erasure message (see [Erasure messages](#erasure-messages)).
- Do not repeatedly retry unchanged poison records. If the same row dead-letters again after recovery, escalate to a code/config fix.
- Never edit event payloads in place. Preserve the original event contract and event id.
- Consumers are idempotent by `eventId`; redrive may duplicate delivery, but handlers must tolerate it.
- **Gamification events** (`PointsEarned`, `PointsDeducted`, `UserLevelChanged`, `TrustScoreUpdated`)
  in `parkio.dlt.user`, or in gamification's dead-lettered outbox rows, are not protected by
  `eventId` alone. Before redriving or retrying them, read "Ordering (U12)" and "Backup and restore
  ordering (U12)" in [event-contracts.md](../architecture/event-contracts.md):
  - a version-less (pre-U12) event can overwrite a newer value;
  - after a restore, an event produced after the backup can put user-service ahead of gamification.
- **Notifications switch** (`NotificationsSwitchChanged` in `parkio.dlt.notification`, or in
  user-service's dead-lettered outbox rows): once the cause is fixed, you can send the user's
  current switch instead of the old event, with
  `scripts/notifications-switch-resync.sh queue --auth-user-id <uuid>`. Its event is newer than the
  old one, so notification-service applies it. See "Notifications switch (#721)" in
  [disaster-recovery-runbook.md](disaster-recovery-runbook.md).

## Outbox Inspection

```bash
PARKIO_ENV_FILE=docker/.env.azure-hosted-beta PARKIO_OPERATOR=<name> \
  scripts/outbox-deadletter-recovery.sh list --service parking --limit 25
```

Filter examples:

```bash
scripts/outbox-deadletter-recovery.sh list --service parking --event-type ParkingSpotCreated
scripts/outbox-deadletter-recovery.sh list --service media --reason-like TimeoutException
scripts/outbox-deadletter-recovery.sh list --service gamification --aggregate-id <uuid>
```

Details are payload-redacted by default:

```bash
scripts/outbox-deadletter-recovery.sh details --service parking --id <outbox-row-id>
```

Only show payload when required for incident response:

```bash
scripts/outbox-deadletter-recovery.sh details --service parking --id <outbox-row-id> --show-payload
```

## Outbox Retry

Retry a single row after the broker/topic/config issue is fixed:

```bash
PARKIO_OPERATOR=<name> scripts/outbox-deadletter-recovery.sh retry \
  --service parking \
  --id <outbox-row-id> \
  --reason "Kafka topic restored" \
  --yes
```

Bulk retry is capped by `--limit` and the script hard-caps at 100:

```bash
PARKIO_OPERATOR=<name> scripts/outbox-deadletter-recovery.sh retry-bulk \
  --service parking \
  --event-type ParkingSpotCreated \
  --limit 25 \
  --reason "topic mapping fixed" \
  --yes
```

The script sets the row back to relayable pending state, increments `recovery_attempt_count`, and inserts an audit row. `PARKIO_OUTBOX_RECOVERY_MAX_ATTEMPTS` defaults to `3`; rows at or above that limit are not retried by the tool.

## Outbox Acknowledge / Suppress

Use acknowledge when a row should remain retained but stop paging:

```bash
PARKIO_OPERATOR=<name> scripts/outbox-deadletter-recovery.sh acknowledge \
  --service parking \
  --id <outbox-row-id> \
  --reason "obsolete; superseded by manual correction in incident INC-123" \
  --yes
```

Acknowledged rows remain `dead_lettered = true`, but `acknowledged_deadletter = true` excludes them from open dead-letter gauges and alerts.

## Erasure messages

Account erasure (PRIV-001, U05) uses the same outbox and DLT machinery as other events. These
messages need a redrive. They are never suppressed.

| Where | What | Event type |
|---|---|---|
| auth-service outbox | the erasure command to every participant | `UserErasureRequested`, `UserErasureRestoreReplayRequested` |
| participant outboxes (user, parking, media, moderation, gamification, notification, analytics, ai-validation) | the participant's ACK to auth | `UserErasureAcknowledged`, `UserErasureRestoreAcknowledged` |
| `parkio.dlt.user`, `parkio.dlt.parking`, `parkio.dlt.media`, `parkio.dlt.moderation`, `parkio.dlt.gamification`, `parkio.dlt.notification`, `parkio.dlt.analytics`, `parkio.dlt.aivalidation` | a participant's consumer failed on an erasure command from `parkio.privacy.erasure` | the original Kafka record |
| `parkio.dlt.auth` | auth-service's consumer failed on a participant's ACK from `parkio.privacy.erasure` | the original Kafka record |

**Why they matter.**
- A command that is never delivered leaves the participant's data in place.
- An ACK that is never delivered keeps the request `IN_PROGRESS`.

Either way, `AccountErasureStuck` fires once a request has been past its 1-hour SLA for
15 minutes. A dead-lettered outbox row also fires `OutboxDeadlettered`.

**Transient broker failures defer, then count.** After R-07 / N-12:
- Only `RetriableException` / `TimeoutException` (including when wrapped in
  `KafkaProducerException`) are treated as transient broker failures.
- Those failures **defer** the row without consuming the dead-letter budget until
  `parkio.kafka.relay.max-transient-deferral-ms` has elapsed since
  `first_transient_failure_at` (default **900000** ms / 15 minutes).
- After that ceiling, each subsequent failed poll counts toward
  `parkio.kafka.relay.max-attempts`, and the row dead-letters when attempts are
  exhausted — even if the payload is fine. Outages longer than 15 minutes therefore
  still need operator attention: clear the broker issue, watch the relay / DLQ
  alerts, and redrive dead-lettered erasure ACK rows per this runbook.

**Nothing removes them on its own.**
- The outbox retention job deletes only published rows. A dead-lettered row stays until an
  operator acts.
- DLT records are kept for the topic retention: 14 days (`docs/architecture/kafka-transport.md`,
  DLT retention). Redrive them before then. This includes `parkio.dlt.media`, which
  media-service provisions with the same 14 days since #199.

Steps:

1. Make sure the cause is gone: `KafkaBrokerUnavailable` has cleared, or the code or
   configuration fix is deployed.
2. List the erasure rows of each affected service:

   ```bash
   PARKIO_OPERATOR=<name> scripts/outbox-deadletter-recovery.sh list \
     --service notification --event-type UserErasureAcknowledged
   PARKIO_OPERATOR=<name> scripts/outbox-deadletter-recovery.sh list \
     --service auth --event-type UserErasureRequested
   ```

3. Retry them. Bulk retry is capped at 100:

   ```bash
   PARKIO_OPERATOR=<name> scripts/outbox-deadletter-recovery.sh retry-bulk \
     --service notification --event-type UserErasureAcknowledged --limit 25 \
     --reason "broker outage over" --yes
   ```

4. For a DLT record, run the redrive back to `parkio.privacy.erasure` as a dry run first,
   here from notification's DLT. On the production host put `--in-docker` first and leave
   `--bootstrap-servers` out ([how](#running-the-kafka-tool-on-the-production-host)):

   ```bash
   scripts/kafka-dlt-redrive.sh --bootstrap-servers localhost:29092 \
     --source-topic parkio.dlt.notification --target-topic parkio.privacy.erasure \
     --event-id <eventId>
   ```

   Then run the same selection with `--execute`, which also needs the operator and a reason:

   ```bash
   PARKIO_OPERATOR=<name> scripts/kafka-dlt-redrive.sh --execute \
     --bootstrap-servers localhost:29092 \
     --source-topic parkio.dlt.notification --target-topic parkio.privacy.erasure \
     --event-id <eventId> --reason "erasure command redrive after consumer fix"
   ```

5. Check that `parkio_erasure_stuck` returns to 0 and the request reaches `COMPLETE`.
   Participants and auth deduplicate by event id, so a second delivery is harmless.
6. If the same row dead-letters again, stop retrying and escalate for a code or configuration
   fix.

**Never acknowledge an erasure row.** Acknowledging hides the dead-letter from the alerts, but
the erasure stays incomplete: either the participant keeps the data, or auth never records its
ACK. The only exception is a row for a request that auth-service already shows as `COMPLETE`,
such as a duplicate ACK. Confirm that first, and state it in `--reason`.


### Media: an object that cannot be confirmed gone (U05)

A stuck request can have nothing dead-lettered. media-service keeps its own erasure job
(`media_erasure_jobs`) pending and retrying, with no attempt cap, until every object of the user is
confirmed gone and every write of unknown outcome has been observed
(`docs/architecture/erasure-ack-outbox-contract.md`, "Terminal failure").

**How it shows:**
- only the `media` ACK is missing;
- `parkio.media.erasure.jobs.pending` (Prometheus: `parkio_media_erasure_jobs_pending`) stays above zero;
- for a write of unknown outcome, `parkio.media.object_writes.outcome_unknown`
  (Prometheus: `parkio_media_object_writes_outcome_unknown`) stays above zero too.

1. Confirm that the request waits for media only (auth database, read-only):

   ```sql
   SELECT service_name, status FROM erasure_service_acks WHERE erasure_request_id = '<request id>';
   ```

2. Read the job and the user's writes (media database, read-only). `last_error` says why the last
   attempt did not finish:

   ```sql
   SELECT attempts, last_error, next_attempt_at, updated_at
     FROM media_erasure_jobs WHERE erasure_request_id = '<request id>';
   SELECT state, bucket_name, count(*) FROM media_object_writes
    WHERE owner_user_id = '<auth user id>' GROUP BY state, bucket_name;
   SELECT bucket_name, count(*) FROM media_files
    WHERE owner_user_id = '<auth user id>' GROUP BY bucket_name;
   ```

   `APPLIED` writes are normal: every photo with a small copy keeps one until its row goes. Only a
   `PENDING` write is one of unknown outcome.

3. Act on the cause:

   | Cause | How it shows | Action |
   |---|---|---|
   | Storage outage | `MinIODown`; storage errors in `last_error` | Bring the MinIO service back. That is not a data restore. The job retries on its own. |
   | Object-lock retention | a retention error in `last_error`; the bucket has object lock | Do not shorten or bypass the retention. The job finishes once the retention ends; escalate if that is far off. On 2026-10-12 the deployed bucket had object lock disabled (U05 media check). |
   | An object in another bucket | `bucket_name` in `media_files` or `media_object_writes` differs from media-service's configured bucket; `last_error` contains "Object is stored in bucket '…', not the configured bucket '…'; its deletion cannot be confirmed" | Escalate: this is a configuration decision. Do not move or delete objects by hand. |
   | A write of unknown outcome | `last_error` reports object writes of unknown outcome that SUCCESS waits for; `PENDING` rows in `media_object_writes` | No resolution has been decided: it is the contract's open decision. Record it and escalate to the data/privacy owner. |

4. **Never:**
   - delete or change `media_erasure_jobs`, `media_object_writes` or media rows by SQL;
   - insert ACK rows, or set the request to `COMPLETE`;
   - acknowledge an erasure message;
   - delete objects outside media-service.

   Each of these can report an erasure that did not happen, or lose the record of one that did. An
   object's key does not tell whose it is: without its row or its recorded write, nothing leads to it.
5. **Record** in the incident: the request id, the auth user id, the job's attempts and
   `last_error`, the cause, and who decided what.

## Running the Kafka tool on the production host

Kafka has no open port on the host, and there is no build there. `--in-docker` runs the built tool in the network
`parkio-backend` against `kafka:9092`, with the Java of the notification-service image that is already on the host.
It pulls nothing, publishes no port, and is limited to 384 MB.

1. On a workstation, in a checkout of the current `api`, build the tool and pack its libraries (about 25 MB):

   ```bash
   ./gradlew :tools:dlt-redrive:installDist
   tar -C tools/dlt-redrive/build/install/dlt-redrive -czf dlt-redrive-lib.tgz lib
   ```

2. Copy `dlt-redrive-lib.tgz` to the host and unpack it there. The tool runs as uid 10001, so the files must be
   readable for everyone:

   ```bash
   mkdir -p /tmp/dlt-redrive && tar -xzf dlt-redrive-lib.tgz -C /tmp/dlt-redrive && chmod -R a+rX /tmp/dlt-redrive
   ```

3. Dry run, in `/opt/parkio`:

   ```bash
   sudo PARKIO_DLT_REDRIVE_LIB=/tmp/dlt-redrive/lib scripts/kafka-dlt-redrive.sh --in-docker \
     --source-topic parkio.dlt.notification --target-topic parkio.parking.spot --max-records 10
   ```

4. The same selection for real:

   ```bash
   sudo PARKIO_OPERATOR=<name> PARKIO_DLT_REDRIVE_LIB=/tmp/dlt-redrive/lib scripts/kafka-dlt-redrive.sh --in-docker \
     --execute --source-topic parkio.dlt.notification --target-topic parkio.parking.spot --max-records 10 \
     --reason "notification consumer fixed"
   ```

5. Remove `/tmp/dlt-redrive` and the archive.

Every other `kafka-dlt-redrive.sh` command on this page works the same way on the host: start the line as in step 3
or 4, put `--in-docker` first and leave `--bootstrap-servers` out.

If the host's checkout has no `--in-docker` yet, the script answers with a Gradle error and has done nothing. A
letter that would expire before the next release (14 days) need not wait for it: copy `scripts/kafka-dlt-redrive.sh`
to the host with the archive and run the copy. With `PARKIO_DLT_REDRIVE_LIB` set it needs nothing from the checkout.

## Kafka DLT Dry-Run

These commands are for a broker with an open port, such as the local stack; on the production host use the section
above. Always inspect first:

```bash
scripts/kafka-dlt-redrive.sh \
  --bootstrap-servers localhost:29092 \
  --source-topic parkio.dlt.notification \
  --target-topic parkio.parking.spot \
  --max-records 10
```

Dry-run is the default. The tool reads the DLT topic using a unique non-committing consumer group and prints a `SELECTION` line, then event id, trace headers, source partition/offset and payload size per record, and a `SUMMARY` line at the end. It reads only records present when the run starts (up to the end offsets at that moment). It does not delete or commit DLT records.

Select only what needs replaying (selectors combine):

```bash
# One partition, an inclusive offset range in it
scripts/kafka-dlt-redrive.sh \
  --source-topic parkio.dlt.notification --target-topic parkio.parking.spot \
  --partition 2 --from-offset 1840 --to-offset 1845

# Records whose eventId header matches (any partition, or with --partition)
scripts/kafka-dlt-redrive.sh \
  --source-topic parkio.dlt.notification --target-topic parkio.parking.spot \
  --event-id 6f9619ff-8b86-4d01-b42d-00cf4fc964ff
```

`--from-offset`/`--to-offset` need `--partition` and must lie within that partition's current offsets; a partition that does not exist, an empty or reversed range, a blank `--event-id` and any unknown option (for example `--partitions`) are refused before anything is read or written. Run the same selection with `--execute` after the dry-run output matches what you intend to replay.

What the last two fields of a `DRY_RUN` line and the `SUMMARY` line say:

| Field | Meaning | What to do |
|---|---|---|
| `unwrapped=0 redrivable=true` | the value is the event as its topic carried it. The attempts and the original topic are checked only with `--execute` | redrive |
| `unwrapped=<n> redrivable=true` | the value was stored as a JSON string, `n` layers deep; the tool sends the event inside | redrive |
| `redrivable=false` | there is no JSON object inside, so no consumer could read it. `--execute` refuses the whole selection | leave it out of the selection and escalate: the producer sent something unreadable |
| `SUMMARY records=… unwrapped=… notRedrivable=…` | how many records the selection holds, how many of them get unwrapped, how many cannot be redriven | `notRedrivable` must be 0 before `--execute` |

### Letters stored as a JSON string

Service images from before `EventValueSerializer` stored a dead letter as a JSON string: the value is
`"{\"eventId\":…}"` instead of `{"eventId":…}`. Such a value cannot be read by any consumer. A redrive with a
tool of that time copied it unchanged, so every consumer group of the topic failed on it and wrote a dead letter
of its own, one string layer deeper.

The tool takes the layers off and sends the text inside unchanged. Nothing has to be edited by hand. This holds
for every letter in the topics, whichever image wrote it, also for one written during a release or after a
rollback to an older image.

- **Use the tool of this version or a later one.** `scripts/kafka-dlt-redrive.sh` builds it from the checkout it
  runs in; `--in-docker` takes the libraries you built. If the dry run lists records but prints no `SUMMARY` line, the tool is too
  old: do not run it with `--execute`.
- **One event, several letters.** After an old redrive the same `eventId` can lie in the DLT of every service that
  reads the topic. Redrive one of them, not all: one record on the original topic reaches every consumer group,
  and a consumer that has handled the event ignores it. Look for the `eventId` in the other DLTs first
  (`--event-id`), and note the letters you leave as handled.
- **Attempts used up.** An old redrive counted as an attempt although it could not succeed. When the tool refuses
  a record as over `--max-redrive-attempts` and its line shows `unwrapped` above 0, one more attempt is
  justified: pass the limit one higher.

## Kafka DLT Redrive

Redrive only after confirming the target original topic and fixing the consumer problem:

```bash
PARKIO_OPERATOR=<name> scripts/kafka-dlt-redrive.sh \
  --execute \
  --bootstrap-servers localhost:29092 \
  --source-topic parkio.dlt.notification \
  --target-topic parkio.parking.spot \
  --max-records 10 \
  --reason "notification consumer fixed"
```

Safety controls:

- `--execute` requires `--reason` and `PARKIO_OPERATOR` or `--operator`.
- `--target-topic` cannot be `parkio.dlt.*`.
- `--max-records` is capped at 100.
- Existing headers are preserved; `parkio-redrive-source-topic`, `parkio-redrive-source-partition`, `parkio-redrive-source-offset`, `parkio-redrive-attempt`, `parkio-redrive-operator`, and `parkio-redrive-reason` are added.
- `--max-redrive-attempts` defaults to 3 and prevents endless replay loops. Every selected record is checked before the first one is produced: if any is over the limit, nothing is redriven.
- Every selected record must carry an unambiguous `kafka_dlt-original-topic` equal to `--target-topic`. Missing, blank, conflicting, or mismatched headers refuse the whole batch before any send.
- Every selected value must hold a JSON object, directly or inside JSON strings. Anything else refuses the whole batch before any send.
- A replay keeps the `eventId` header; consumers deduplicate by it, so replaying the same selection twice is absorbed downstream.
- notification-service gives a redriven event's notice the time of the event, not of the redrive, and sends no push when the event is older than `parkio.notification.delivery.push.max-age` (60 minutes): redriving yesterday's letters fills the users' lists and unread counts and rings no phone.
- Selection and replay are covered by `KafkaDltRedriveToolIT` on a disposable Kafka broker (`./gradlew :tools:dlt-redrive:integrationTest`).

## Verification

After retry/redrive:

1. Check service logs by `eventId` and `correlationId`.
2. Search the logs of the services for the `traceId` or `traceparent` (`docker logs ... | grep <traceId>`; Tempo is off in production).
3. Confirm `parkio_outbox_deadlettered_count` returns to 0 for outbox recovery.
4. Confirm Kafka exporter DLT retained offset depth stops growing. DLT records remain until topic retention removes them; depth may not immediately go to zero.
5. Confirm target consumer inbox/dedup table contains the `eventId` when processing succeeds.

## A handled dead letter keeps the alert on

`KafkaDltMessagesPresent` counts the records the topic still holds. A redriven or obsolete record
stays there until its retention ends (14 days, up to 7 more when later records share its segment), and
the critical alert repeats every hour until then. When every record of the topic is handled:

1. Write down the record's partition, offset and `eventId`, and whether it was redriven or why it is
   obsolete.
2. Silence the alert in the Alertmanager UI for this topic only: `alertname=KafkaDltMessagesPresent` and
   `topic=parkio.dlt.<service>`, with the note as the comment and the end of the record's retention as
   the end. The alert has no `service` label; without `topic` the silence covers the dead letters of all
   services.
3. While the silence is on, a new dead letter in this topic is reported by `KafkaDltGrowing` only, as a
   warning. It resolves by itself after about an hour although the letter is still there. Handle the letter
   like the first one, and extend the silence.

## Rollback

- Outbox retry rollback is operational: if a retried row dead-letters again, do not retry repeatedly. Acknowledge only after manual remediation or escalate to a code/config fix.
- Kafka DLT redrive cannot remove already-produced target records. Rely on consumer idempotency and stop further redrive. If a bad redrive used the wrong topic, pause the affected consumer and escalate.

## Escalation

Escalate to engineering when:

- failure reason is deterministic payload/contract parsing;
- the row exceeds `PARKIO_OUTBOX_RECOVERY_MAX_ATTEMPTS`;
- DLT dry-run shows missing required event headers or unknown event types;
- redrive succeeds at produce time but the same consumer sends the record back to DLT.
