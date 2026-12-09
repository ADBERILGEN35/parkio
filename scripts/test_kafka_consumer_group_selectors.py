#!/usr/bin/env python3
"""Every Kafka consumer group a service declares must be kept by kafka-exporter's group filter and
selected by both consumer-lag alert rules; otherwise lag for that group is never exported or alerted.

Run from the repository root: python3 scripts/test_kafka_consumer_group_selectors.py
"""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LAG_ALERTS = ("KafkaConsumerLagHigh", "KafkaConsumerLagSustained")


def fail(message):
    print(f"FAIL: {message}")
    sys.exit(1)


def declared_groups():
    groups = set()
    for path in sorted((ROOT / "services").glob("*/src/main/java/**/*.java")):
        text = path.read_text(encoding="utf-8")
        groups.update(re.findall(r'\b\w*GROUP\w*\s*=\s*"([^"]+)"', text))
        groups.update(re.findall(r'groupId\s*=\s*"([^"]+)"', text))
    # A SpEL or property expression picks one of the constants above; it is not a group id itself.
    return {g for g in groups if not g.startswith(("#{", "${"))}


def exporter_filter():
    compose = (ROOT / "docker/docker-compose.yml").read_text(encoding="utf-8")
    found = re.findall(r"--group\.filter=(\S+)", compose)
    if len(found) != 1:
        fail(f"expected one kafka-exporter --group.filter in docker/docker-compose.yml, found {found}")
    return found[0]


def rule_selectors():
    rules = (ROOT / "docker/prometheus/alerts.yml").read_text(encoding="utf-8")
    selectors = {}
    for name in LAG_ALERTS:
        match = re.search(r"- alert: " + name + r"\s*\n(.*?)(?=\n\s*- alert: |\Z)", rules, re.S)
        if not match:
            fail(f"alert {name} not found in docker/prometheus/alerts.yml")
        sel = re.search(r'consumergroup=~"([^"]+)"', match.group(1))
        if not sel:
            fail(f"alert {name} has no consumergroup=~ selector")
        # PromQL double-quoted strings use Go escapes: "\\." is the regex \. .
        selectors[name] = sel.group(1).replace("\\\\", "\\")
    return selectors


def main():
    groups = declared_groups()
    if len(groups) < 10:
        fail(f"found only {len(groups)} consumer group ids; the scan no longer matches the listeners")
    exporter = exporter_filter()
    # kafka-exporter applies the filter with Go's regexp MatchString (unanchored unless the pattern is).
    missing = sorted(g for g in groups if not re.search(exporter, g))
    if missing:
        fail(f"kafka-exporter --group.filter={exporter} drops {missing}")
    for name, selector in rule_selectors().items():
        # Prometheus label regexes are fully anchored.
        missing = sorted(g for g in groups if not re.fullmatch(selector, g))
        if missing:
            fail(f"{name} selector consumergroup=~\"{selector}\" misses {missing}")
    print(f"PASS: {len(groups)} consumer group ids kept by the exporter filter and selected by "
          f"{', '.join(LAG_ALERTS)}")


if __name__ == "__main__":
    main()
