#!/usr/bin/env python3
"""Alerts, recording rules, dashboards and operator documents read only metrics that something exports.

promtool accepts any name, so a renamed metric leaves an alert that can never fire and a panel that is always
empty (AuthLoginFailuresHigh read parkio_auth_login_failure_count_total for months after the rename).
"""
import json
import re
import unittest
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
STRING = re.compile(r'"((?:[^"\\\n]|\\.)*)"')
NAME = re.compile(r"[a-zA-Z_:][a-zA-Z0-9_:]*")
# What Micrometer adds to the name of a counter or a timer.
SUFFIX = re.compile(r"(_total|_info|(_seconds|_bytes)(_count|_sum|_max|_bucket)?)$")
# Exported by Micrometer's and Spring's own bindings, the exporters, Prometheus and Alertmanager.
FOREIGN = re.compile(
    r"^(up|ALERTS|ALERTS_FOR_STATE|scrape_\w+|probe_\w+|node_\w+|kafka_\w+|alertmanager_\w+|prometheus_\w+|jvm_\w+"
    r"|process_\w+|system_\w+|hikaricp_\w+|http_server_requests_\w+|http_client_requests_\w+|resilience4j_\w+"
    r"|disk_\w+|logback_\w+|tomcat_\w+|executor_\w+|spring_\w+|lettuce_\w+|redis_\w+)$")
FUNCTIONS = set("""abs absent absent_over_time and avg avg_over_time bool bottomk by ceil changes clamp clamp_max clamp_min count
count_over_time count_values day_of_month day_of_week delta deriv floor group group_left group_right histogram_quantile
hour idelta ignoring increase inf irate label_join label_replace last_over_time ln log10 max max_over_time min
min_over_time minute month nan offset on or predict_linear present_over_time quantile quantile_over_time rate resets round scalar sort
sort_desc sqrt stddev stdvar sum sum_over_time time timestamp topk unless vector without year Inf NaN""".split())


def exported(root):
    """Every string of the services that can be a metric name, and every word of the scripts that write textfiles."""
    names = set()
    for path in list(root.glob("services/*/src/main/java/**/*.java")) + list(root.glob("platform/**/src/main/java/**/*.java")):
        for text in STRING.findall(path.read_text(encoding="utf-8")):
            names.add(re.sub(r"[.-]", "_", text))
    for path in root.glob("scripts/**/*"):
        if path.suffix in {".sh", ".py"} and not path.name.startswith(("test_", "test-")):
            names.update(NAME.findall(path.read_text(encoding="utf-8", errors="replace")))
    return names


def gauges(root):
    """The gauges the services register: Prometheus gets their names without _total."""
    names, counters = set(), set()
    for path in list(root.glob("services/*/src/main/java/**/*.java")) + list(root.glob("platform/**/src/main/java/**/*.java")):
        source = path.read_text(encoding="utf-8")
        constants = dict(re.findall(r'\bString\s+(\w+)\s*=\s*"([^"\n]*)"', source))
        for kind, argument in re.findall(r'\b([Gg]auge|[Cc]ounter)(?:\s*\.builder)?\(\s*("[^"\n]*"|\w+)', source):
            name = argument.strip('"') if argument.startswith('"') else constants.get(argument)
            if name:
                (names if kind.lower() == "gauge" else counters).add(re.sub(r"[.-]", "_", name))
    return names - counters


def metrics(expression):
    """The metric names in a PromQL expression."""
    expression = re.sub(r"#[^\n]*", " ", expression)
    expression = re.sub(r"\$\{?\w+(?::\w+)?\}?", "1", expression)
    expression = STRING.sub('""', re.sub(r"'[^']*'", '""', expression))
    expression = re.sub(r"\{[^}]*\}", " ", expression)
    expression = re.sub(r"\b(by|without|on|ignoring|group_left|group_right)\s*\([^)]*\)", " ", expression)
    expression = re.sub(r"\[[^\]]*\]", " ", expression)
    expression = re.sub(r"\boffset\s+\w+", " ", expression)
    expression = re.sub(r"(?<![\w:])[0-9][\w.]*", " ", expression)
    return {name for name in NAME.findall(expression) if name not in FUNCTIONS}


def rules(root):
    for path in sorted(root.glob("docker/prometheus/*.yml")):
        for group in (yaml.safe_load(path.read_text(encoding="utf-8")) or {}).get("groups") or []:
            for rule in group["rules"]:
                yield path.name, rule


def panels(root):
    def expressions(value):
        if isinstance(value, dict):
            if isinstance(value.get("expr"), str):
                yield value["expr"]
            for item in value.values():
                yield from expressions(item)
        elif isinstance(value, list):
            for item in value:
                yield from expressions(item)

    for path in sorted(root.glob("docker/grafana/provisioning/dashboards/*.json")):
        for expression in expressions(json.loads(path.read_text(encoding="utf-8"))):
            if "|=" not in expression and "| json" not in expression and '{job="docker' not in expression:
                yield path.name, expression


class PrometheusMetricNamesTest(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        cls.known = exported(ROOT)
        cls.not_counters = {f"{name}_total" for name in gauges(ROOT)}
        cls.recorded = {rule["record"] for _, rule in rules(ROOT) if "record" in rule}

    def unknown(self, names):
        return sorted(name for name in names if name not in self.recorded and not FOREIGN.match(name)
                      and name not in self.known
                      and (name in self.not_counters or SUFFIX.sub("", name) not in self.known))

    def test_the_parser_finds_the_metrics_of_an_expression(self):
        self.assertEqual({"a_total", "b:c"}, metrics('sum by (le) (rate(a_total{x="y_z"}[5m])) / on(k) b:c > 0.5'))

    def test_a_wrong_ending_is_not_an_exported_name(self):
        self.assertEqual([], self.unknown({"login_failures_total", "parkio_media_rejected_count_total"}))
        wrong = ["login_failures_count", "parkio_media_rejected_total"]
        self.assertEqual(wrong, self.unknown(set(wrong)))

    def test_a_gauge_has_no_total(self):
        self.assertEqual([], self.unknown({"parkio_outbox_deadlettered_count", "parkio_outbox_deadlettered_total"}))
        wrong = ["parkio_outbox_deadlettered_count_total", "parkio_redis_memory_used_total"]
        self.assertEqual(wrong, self.unknown(set(wrong)))

    def test_rules_read_exported_metrics(self):
        for file, rule in rules(ROOT):
            with self.subTest(file=file, rule=rule.get("alert") or rule.get("record")):
                self.assertEqual([], self.unknown(metrics(str(rule["expr"]))))

    def test_dashboards_read_exported_metrics(self):
        for file, expression in panels(ROOT):
            with self.subTest(file=file, expression=expression):
                self.assertEqual([], self.unknown(metrics(expression)))

    def test_buckets_are_read_only_where_a_service_publishes_them(self):
        # Micrometer exports _count, _sum and _max; buckets need a setting of the service.
        gateway = yaml.safe_load(
            (ROOT / "services/gateway-service/src/main/resources/application.yml").read_text(encoding="utf-8"))
        slo = gateway["management"]["metrics"].get("distribution", {}).get("slo", {})
        published = {"http_server_requests_seconds_bucket"} if "[http.server.requests]" in slo else set()
        read = [(file, str(rule["expr"])) for file, rule in rules(ROOT)] + list(panels(ROOT))
        for file, expression in read:
            buckets = {name for name in metrics(expression) if name.endswith("_bucket")}
            if buckets:
                with self.subTest(file=file, expression=expression):
                    self.assertLessEqual(buckets, published)
                    self.assertIn('service="gateway-service"', expression)

    def test_operator_documents_name_exported_metrics(self):
        documents = sorted(ROOT.glob("docs/operations/**/*.md")) + [ROOT / "docs/architecture/observability-metrics.md"]
        for path in documents:
            raw = path.read_bytes()
            text = raw.decode("utf-16" if raw[:2] in (b"\xff\xfe", b"\xfe\xff") else "utf-8", errors="replace")
            names = set(re.findall(r"\bparkio_[a-z0-9_]+_(?:total|count|sum|max|bucket|seconds)\b(?!\*)", text))
            with self.subTest(document=path.relative_to(ROOT).as_posix()):
                self.assertEqual([], self.unknown(names))


if __name__ == "__main__":
    unittest.main()
