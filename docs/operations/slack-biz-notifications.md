# Parkio Slack business notifications (Y03 / Y03A)

**Status:** Delivery core + three event families + Y03A reliability corrections.  
**Disabled by default.** Real Slack: NOT activated.  
**Alertmanager:** Unchanged (`PARKIO_ALERT_SLACK_*`).

## Guarantees (honest)

| Claim | Actual |
|-------|--------|
| At-least-once to Slack | **Best-effort** with durable queue; **not** exactly-once |
| Ambiguous timeout | **Bounded retry with duplicate risk**, then terminal `delivery_unknown` — **never** confirmed `delivered` |
| Dedup admission | Separate from delivery outcome; 168h retention window |
| Workers | **Single worker enforced** (SQLite `worker_lock`); second worker rejected |
| Registration path | Envelope adapter + **file-inbox consumer** implemented; **live Kafka consumer ABSENT** unless bootstrap + kafka-python |

## Delivery states

`queued` → `in_flight` → `delivered` | `retry` | `dead` | `delivery_unknown`

- `delivered`: confirmed HTTP success (`ok`)
- `delivery_unknown`: ambiguous exhausted; operator-visible (`--list-unknown`, `--resolve-unknown`)
- `dead`: refused for good (4xx), or not accepted in `PARKIO_SLACK_BIZ_MAX_ATTEMPTS` attempts.
  With the default of 5 the pauses are about 2 s, 14 s, 98 s and 11 minutes, so a short outage of
  Slack or DNS does not end here. A copy stays in the dead-letter table (`--list-dlt`), and
  `--requeue-dead` sends the event again
- Lease expiry (worker crash / kill mid-send) is an **ambiguous** attempt:
  `in_flight` → `retry`, or → `delivery_unknown` once `PARKIO_SLACK_BIZ_MAX_ATTEMPTS`
  is used up
- Attempts are counted when a row is **claimed**, one row at a time right
  before its own HTTP send (committed first). Rows later in the same batch stay
  `queued`/`retry`, unleased and uncharged, until their turn; a crash after
  that claim still spends the attempt even if the HTTP send never completed. The
  `PARKIO_SLACK_BIZ_MAX_ATTEMPTS` send budget holds across
  exceptions, restarts and lease reclaim. A message is POSTed at most that many
  times before an operator decision (`--resolve-unknown ... --resolution requeue`
  resets the budget and may duplicate)
- Malformed / unparseable Slack responses (`http.client.HTTPException`) and
  unexpected per-message worker exceptions are ambiguous, not crashes; other
  queued messages in the batch continue
- A queued row whose payload cannot be decoded is dead-lettered
  (`undecodable_payload:*`)

## Configuration

See env vars in prior Y03 docs plus:

| Variable | Default | Meaning |
|----------|---------|---------|
| `PARKIO_SLACK_BIZ_AMBIGUOUS_RETRY_BASE` | `2` | Base delay for ambiguous retries |
| `PARKIO_SLACK_BIZ_LEASE_SECONDS` | `30` | Claim lease |
| `PARKIO_SLACK_BIZ_WORKER_STALE_SECONDS` | `60` | Steal stale worker lock |
| `PARKIO_SLACK_BIZ_REGISTRATION_INBOX` | unset | File inbox for `UserRegistered` envelopes |
| `PARKIO_SLACK_BIZ_KAFKA_BOOTSTRAP` | unset | Optional live Kafka |
| `PARKIO_SLACK_BIZ_KAFKA_TOPIC` | `parkio.auth.user` | Auth outbox topic |
| `PARKIO_SLACK_BIZ_KAFKA_GROUP` | `parkio-slack-biz-registration` | Consumer group |
| `PARKIO_SLACK_BIZ_KAFKA_AUTO_OFFSET_RESET` | `latest` | Avoid historical flood on first enable |

## Registration connectivity

```
register() TX + outbox UserRegistered
  → AuthOutboxRelay → parkio.auth.user
  → [file inbox | optional Kafka consumer]
  → durable SQLite enqueue
  → THEN ack/commit offset
  → worker → Slack webhook
```

Disabled integration: worker sends nothing; queue may retain backlog. Do not enable with `earliest` against a populated topic.

## Operator resolve (uncertain)

```bash
python scripts/slack_biz/worker.py --list-unknown
python scripts/slack_biz/worker.py --resolve-unknown EVENT_ID --resolution accept_as_delivered|requeue|discard --operator alice
```

`requeue` may duplicate a Slack message.

## Send a dead event again

After the cause is fixed (webhook address, Slack, DNS). `--list-dlt` shows the reason and the event id:

```bash
python scripts/slack_biz/worker.py --list-dlt
python scripts/slack_biz/worker.py --requeue-dead EVENT_ID --operator alice
```

An event whose reason starts with `delivery_unknown:` is not dead: `--requeue-dead` answers `not_found`,
use `--resolve-unknown` above. A dead event can be posted twice when one of its earlier attempts timed out, so
look in the channel first.

The row goes back into the queue with a new attempt budget and its dead-letter copy is removed; the running
worker sends it. This works for 7 days after the event arrived (`PARKIO_SLACK_BIZ_DEDUP_RETENTION_HOURS`),
then the row is purged. On the host, run both commands as the relay's user and with its settings:

```bash
sudo -u parkio-slackbiz env $(grep -v '^#' /etc/parkio/slack-biz.conf.env | xargs) \
  python3 /opt/parkio/scripts/slack_biz/worker.py --list-dlt
```

## Acceptance

```bash
python scripts/slack_biz/run_acceptance.py              # Y03 mock 15/15
python scripts/slack_biz/run_reliability_acceptance.py  # Y03A fault injection
```

## Waitlist confirmations

Gateway waitlist `waitlist.subscription_confirmed` (file inbox `PARKIO_SLACK_BIZ_WAITLIST_INBOX`, `consume_waitlist.py`): see [waitlist-slack-notifications.md](waitlist-slack-notifications.md).

## Incident production producer

Still an **explicit gap** (synthetic/adapter only).
