#!/usr/bin/env python3
"""Process the durable Slack-biz delivery queue (single-worker enforced)."""

from __future__ import annotations

import argparse
import contextlib
import json
import signal
import sys
import time
from collections.abc import Iterator
from pathlib import Path

_ROOT = Path(__file__).resolve().parent
if str(_ROOT.parent) not in sys.path:
    sys.path.insert(0, str(_ROOT.parent))

from slack_biz.config import load_config  # noqa: E402
from slack_biz.delivery import DeliveryWorker  # noqa: E402
from slack_biz.store import DeliveryStore, WorkerLockError, close_store_on_sigterm  # noqa: E402
from slack_biz.transport import SlackWebhookTransport  # noqa: E402


@contextlib.contextmanager
def _sigterm_held() -> Iterator[None]:
    """Hold SIGTERM back for the block. DeliveryWorker takes the lock inside its constructor, and a
    SIGTERM handled after the lock row commits but before main() binds `worker` skipped worker.close():
    the lock and its fresh heartbeat outlived the worker (#618). Blocked, the signal stays pending and its
    handler runs when the mask is restored, after the assignment. The mask is per thread; the worker runs
    no other thread that could take the signal meanwhile."""
    if not hasattr(signal, "pthread_sigmask"):  # Windows has no signal masks
        yield
        return
    previous = signal.pthread_sigmask(signal.SIG_BLOCK, {signal.SIGTERM})
    try:
        yield
    finally:
        signal.pthread_sigmask(signal.SIG_SETMASK, previous)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Parkio Slack-biz delivery worker")
    parser.add_argument("--once", action="store_true", help="Process one batch and exit")
    parser.add_argument("--loop", action="store_true", help="Poll forever")
    parser.add_argument("--interval", type=float, default=2.0)
    parser.add_argument("--worker-id", default="worker-1")
    parser.add_argument("--list-dlt", action="store_true")
    parser.add_argument("--list-unknown", action="store_true")
    parser.add_argument("--metrics", action="store_true")
    parser.add_argument(
        "--resolve-unknown",
        metavar="EVENT_ID",
        help="Operator resolve delivery_unknown event_id",
    )
    parser.add_argument(
        "--requeue-dead",
        metavar="EVENT_ID",
        help="Operator: send a dead event_id again (see --list-dlt)",
    )
    parser.add_argument(
        "--resolution",
        choices=["accept_as_delivered", "requeue", "discard"],
        default="accept_as_delivered",
    )
    parser.add_argument("--operator", default="operator")
    parser.add_argument(
        "--prune",
        action="store_true",
        help="Apply relay-state retention (terminal rows after dedup window, DLT) and exit",
    )
    parser.add_argument(
        "--discard-backlog",
        metavar="EVENT_TYPE",
        help="Operator: drop queued/retry rows of one event type without sending",
    )
    args = parser.parse_args(argv)

    config = load_config()
    if config.forbid_alertmanager_webhook:
        import os

        am = (os.environ.get("PARKIO_ALERT_SLACK_WEBHOOK_URL") or "").strip()
        for candidate in (config.webhook_url, config.webhook_biz, config.webhook_ops):
            if am and candidate and candidate == am:
                print(
                    "ERROR: PARKIO_SLACK_BIZ_* webhook must not equal "
                    "PARKIO_ALERT_SLACK_WEBHOOK_URL (Alertmanager ownership).",
                    file=sys.stderr,
                )
                return 2

    store = DeliveryStore(
        config.db_path,
        dedup_retention_hours=config.dedup_retention_hours,
        lease_seconds=config.lease_seconds,
        worker_stale_seconds=config.worker_stale_seconds,
    )
    worker = None
    try:
        if args.list_dlt:
            print(json.dumps(store.list_dlt(), indent=2, default=str))
            return 0
        if args.list_unknown:
            print(json.dumps(store.list_uncertain(), indent=2, default=str))
            return 0
        if args.metrics:
            print(json.dumps(store.snapshot_metrics(), indent=2))
            return 0
        if args.prune:
            print(json.dumps(store.prune(dlt_retention_hours=config.dlt_retention_hours)))
            return 0
        if args.discard_backlog:
            out = store.discard_backlog(args.discard_backlog, operator=args.operator)
            print(json.dumps({"event_type": args.discard_backlog, **out}))
            return 0
        if args.requeue_dead:
            out = store.requeue_dead(args.requeue_dead, operator=args.operator)
            print(json.dumps({"event_id": args.requeue_dead, "result": out}))
            return 0 if out == "requeued" else 1
        if args.resolve_unknown:
            out = store.resolve_unknown(
                args.resolve_unknown,
                resolution=args.resolution,
                operator=args.operator,
            )
            print(json.dumps({"event_id": args.resolve_unknown, "result": out}))
            return 0 if out not in {"not_found", "invalid_resolution"} else 1

        if not config.enabled:
            print(
                json.dumps(
                    {
                        "enabled": False,
                        "message": "PARKIO_SLACK_BIZ_ENABLED is false; no outbound delivery",
                        "pending": store.pending_count(),
                        "delivery_unknown": store.count_by_status("delivery_unknown"),
                    }
                )
            )
            if args.once or not args.loop:
                return 0

        try:
            with _sigterm_held():
                worker = DeliveryWorker(
                    config,
                    store,
                    SlackWebhookTransport(timeout_seconds=config.http_timeout_seconds),
                    worker_id=args.worker_id,
                    acquire_lock=True,
                )
        except WorkerLockError as exc:
            print(json.dumps({"error": "worker_lock", "detail": str(exc)}), file=sys.stderr)
            return 3

        if args.once or not args.loop:
            stats = worker.process_once()
            print(
                json.dumps(
                    {
                        "enabled": config.enabled,
                        "activation_ready": config.activation_ready(),
                        "delivered": stats.delivered,
                        "retried": stats.retried,
                        "ambiguous_retried": stats.ambiguous_retried,
                        "delivery_unknown": stats.delivery_unknown,
                        "dead": stats.dead,
                        "pending": store.pending_count(),
                    }
                )
            )
            return 0

        last_prune = 0.0
        while True:
            worker.process_once()
            if time.time() - last_prune >= 600:
                store.prune(dlt_retention_hours=config.dlt_retention_hours)
                last_prune = time.time()
            time.sleep(args.interval)
    finally:
        if worker is not None:
            worker.close()
        store.close()


if __name__ == "__main__":
    close_store_on_sigterm()
    raise SystemExit(main())
