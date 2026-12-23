#!/usr/bin/env python3
"""Alerts and runbooks send the operator only to what a service shows.

No service sets management.endpoint.health.show-details, so /actuator/health answers {"status":"UP"} and the
components and details of a HealthIndicator are visible to nobody. A text that names one of them sends the
person who follows an alert to a dead end; metrics, the Grafana dashboards and a query are what exists.
"""
import re
import unittest
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
COMPONENT = re.compile(r'@Component\("(\w+)"\)')
PREFIXED_DETAIL = re.compile(r'withDetail\(\s*prefix\s*\+\s*"(\w+)"')
PREFIX = re.compile(r'appendSourceDetails\(builder, "(\w+)"')
HEALTH_ENDPOINT = re.compile(r"actuator[ /]health", re.IGNORECASE)


def health_names(root):
    """The components and the per-source details, such as izumLastRunStatus."""
    names = set()
    for path in root.glob("services/*/src/main/java/**/*HealthIndicator.java"):
        source = path.read_text(encoding="utf-8")
        names.update(COMPONENT.findall(source))
        names.update(prefix + detail for prefix in PREFIX.findall(source) for detail in PREFIXED_DETAIL.findall(source))
    return names


class OperatorHealthReferencesTest(unittest.TestCase):

    def test_the_names_are_read_from_the_indicators(self):
        self.assertLessEqual({"municipalSources", "municipalRegistry", "izumLastRunStatus", "isparkConsecutiveFailures"},
                             health_names(ROOT))

    def test_no_service_shows_health_details(self):
        # If this changes on purpose, the port also serves the containers' network: decide that first.
        for path in ROOT.glob("services/*/src/main/resources/application*.yml"):
            for document in yaml.safe_load_all(path.read_text(encoding="utf-8")):
                health = (((document or {}).get("management") or {}).get("endpoint") or {}).get("health") or {}
                self.assertFalse({"show-details", "show-components"} & health.keys(), path.relative_to(ROOT))

    def test_no_alert_sends_to_the_health_endpoint(self):
        for path in sorted(ROOT.glob("docker/prometheus/*rules.yml")) + [ROOT / "docker/prometheus/alerts.yml"]:
            for group in yaml.safe_load(path.read_text(encoding="utf-8"))["groups"]:
                for rule in group["rules"]:
                    for key, text in (rule.get("annotations") or {}).items():
                        with self.subTest(alert=rule.get("alert"), annotation=key):
                            self.assertNotRegex(text, HEALTH_ENDPOINT)

    def test_no_runbook_names_a_health_field(self):
        names = health_names(ROOT)
        for path in sorted(ROOT.glob("docs/operations/**/*.md")):
            with self.subTest(document=path.relative_to(ROOT).as_posix()):
                raw = path.read_bytes()
                text = raw.decode("utf-16" if raw[:2] in (b"\xff\xfe", b"\xfe\xff") else "utf-8", errors="replace")
                self.assertEqual([], sorted(names & set(re.findall(r"\w+", text))))


if __name__ == "__main__":
    unittest.main()
