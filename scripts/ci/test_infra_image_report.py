#!/usr/bin/env python3
"""Unit tests for scripts/ci/infra_image_report.py on a small Compose model and small Trivy results."""
import datetime
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path

import yaml

sys.path.insert(0, str(Path(__file__).resolve().parent))
import infra_image_report as report  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
TODAY = datetime.date(2026, 12, 24)
CADDY, REDIS, KAFKA = (f"{name}@sha256:{digit * 64}" for name, digit in (("caddy", "a"), ("redis", "b"), ("confluentinc/cp-kafka", "c")))
MODEL = {"services": {
    "caddy": {"image": CADDY, "ports": [{"target": 443, "published": "443"}]},
    "redis": {"image": REDIS}, "redis-copy": {"image": REDIS},
    "kafka": {"image": KAFKA, "ports": [{"target": 9092, "host_ip": "127.0.0.1"}]},
    "auth-service": {"image": "ghcr.io/x/auth-service:tag"}, "web": {"image": "ghcr.io/x/web:tag"}}}


def finding(identifier, severity="HIGH", fixed="2.0", package="stdlib"):
    return {"VulnerabilityID": identifier, "PkgName": package, "InstalledVersion": "1.0", "FixedVersion": fixed, "Severity": severity}


def scan(image, *findings, built="2026-12-01T10:00:00Z", system=None):
    return {"ArtifactName": image, "Results": [{"Target": "x", "Vulnerabilities": list(findings)}],
            "Metadata": {"ImageConfig": {"created": built}, "OS": system or {"Family": "alpine", "Name": "3.23"}}}


class InfraImageReportTest(unittest.TestCase):
    def setUp(self):
        self.scans = {report.name_of(CADDY): scan(CADDY), report.name_of(REDIS): scan(REDIS), report.name_of(KAFKA): scan(KAFKA),
                      "proxy-newest": scan("caddy:2")}

    def write(self):
        return report.report(report.infrastructure(MODEL), self.scans, TODAY)

    def run_main(self, *arguments, model=MODEL):
        with tempfile.TemporaryDirectory() as folder:
            place = Path(folder)
            (place / "scans").mkdir()
            (place / "model.json").write_text(json.dumps(model), encoding="utf-8")
            for name, result in self.scans.items():
                (place / "scans" / f"{name}.json").write_text(json.dumps(result), encoding="utf-8")
            out, error = io.StringIO(), io.StringIO()
            extra = ["--scans", str(place / "scans"), "--out", str(place / "report.md")] if arguments[0] == "report" else []
            with redirect_stdout(out), redirect_stderr(error):
                code = report.main([arguments[0], str(place / "model.json"), *extra, *arguments[1:]])
            return code, out.getvalue() + error.getvalue()

    def test_each_image_is_listed_once_without_our_own(self):
        self.assertEqual(report.infrastructure(MODEL), {CADDY: ["caddy"], KAFKA: ["kafka"], REDIS: ["redis", "redis-copy"]})
        code, out = self.run_main("images")
        self.assertEqual((code, out.splitlines()), (0, [f"caddy-{'a' * 12} {CADDY}", f"confluentinc-cp-kafka-{'c' * 12} {KAFKA}",
                                                        f"redis-{'b' * 12} {REDIS}", "proxy-newest caddy:2"]))

    def test_an_image_without_a_digest_is_refused(self):
        model = {"services": {**MODEL["services"], "redis": {"image": "redis:7-alpine"}}}
        self.assertEqual(self.run_main("images", model=model)[0], 2)

    def test_a_second_service_on_the_internet_is_refused(self):
        model = {"services": {**MODEL["services"], "grafana": {"image": REDIS, "ports": [{"target": 3000, "host_ip": "0.0.0.0"}]}}}
        code, out = self.run_main("images", model=model)
        self.assertEqual(code, 2)
        self.assertIn("['caddy', 'grafana']", out)

    def test_the_table_has_the_age_the_system_and_what_has_a_fix(self):
        self.scans[report.name_of(REDIS)] = scan(
            REDIS, finding("CVE-1", "CRITICAL"), finding("CVE-2"), finding("CVE-2"), finding("CVE-3", fixed=""), finding("CVE-4", "MEDIUM"),
            built="2024-10-14T00:00:00Z", system={"Family": "debian", "Name": "11.11", "EOSL": True})
        text, old, behind = self.write()
        self.assertIn("| redis (redis, redis-copy) | 2024-10-14 | **801** | debian 11.11 (out of support) | 1 | 1 |", text)
        self.assertIn("| confluentinc/cp-kafka (kafka) | 2026-12-01 | 23 | alpine 3.23 | 0 | 0 |", text)
        self.assertIn("- CRITICAL CVE-1: `stdlib` 1.0, fixed in 2.0", text)
        self.assertNotIn("CVE-3", text)
        self.assertEqual((old, behind), (["redis (redis, redis-copy): 801 days, system out of support"], ""))

    def test_the_proxy_comes_first_and_the_worst_next(self):
        self.scans[report.name_of(KAFKA)] = scan(KAFKA, finding("CVE-1"))
        rows = [line.split(" ")[1] for line in self.write()[0].splitlines() if line.startswith("| ") and "Image" not in line]
        self.assertEqual(rows, ["caddy", "confluentinc/cp-kafka", "redis"])

    def test_only_the_proxy_fails_and_only_when_an_update_helps(self):
        self.scans[report.name_of(REDIS)] = scan(REDIS, finding("CVE-9", "CRITICAL"), built="2020-01-01T00:00:00Z")
        self.scans[report.name_of(CADDY)] = scan(CADDY, finding("CVE-1"), finding("CVE-2"))
        self.scans["proxy-newest"] = scan("caddy:2", finding("CVE-1"), finding("CVE-2"), finding("CVE-3"))
        self.assertEqual(self.run_main("report", "--strict")[0], 0, "the newest image has the same findings")
        self.scans["proxy-newest"] = scan("caddy:2", finding("CVE-1"))
        code, out = self.run_main("report", "--strict")
        self.assertEqual(code, 1)
        self.assertIn("::error title=The proxy needs an update::1 fixable HIGH or CRITICAL findings", out)
        self.assertIn("for example CVE-2", out)
        code, out = self.run_main("report")
        self.assertEqual(code, 0, "a pull request only gets the warning")
        self.assertIn("::warning title=The proxy needs an update::", out)

    def test_an_incomplete_scan_fails(self):
        for change in ({}, scan(KAFKA), {**scan(REDIS), "Results": []}):
            for strict in ((), ("--strict",)):
                with self.subTest(change=change, strict=strict):
                    self.scans[report.name_of(REDIS)] = change
                    self.assertEqual(self.run_main("report", *strict)[0], 2)

    def step_that_writes_the_report(self):
        workflow = yaml.safe_load((ROOT / ".github/workflows/dependency-vulnerability-report.yml").read_text(encoding="utf-8"))
        steps = workflow["jobs"]["infrastructure"]["steps"]
        return next(step for step in steps if "infra_image_report.py report" in step.get("run", ""))

    def test_every_run_but_a_pull_request_is_strict(self):
        write = self.step_that_writes_the_report()
        self.assertEqual(write["env"], {"STRICT": "${{ github.event_name != 'pull_request' && '--strict' || '' }}"})
        self.assertIn("$STRICT", write["run"])

    def test_a_red_run_writes_the_summary_too(self):
        with tempfile.TemporaryDirectory() as folder:
            place = Path(folder)
            (place / "infra-image-report").mkdir()
            (place / "python3").write_text("#!/bin/sh\necho the table > infra-image-report/report.md\nexit 1\n", encoding="utf-8")
            (place / "python3").chmod(0o755)
            # GitHub starts a step with -e, so the first command that fails ends it.
            run = subprocess.run(["bash", "--noprofile", "--norc", "-eo", "pipefail", "-c", self.step_that_writes_the_report()["run"]],
                                 cwd=place, env={"PATH": f"{place}{os.pathsep}{os.environ['PATH']}", "RUNNER_TEMP": folder,
                                                 "GITHUB_STEP_SUMMARY": str(place / "summary.md"), "STRICT": "--strict"})
            self.assertEqual(run.returncode, 1)
            self.assertEqual((place / "summary.md").read_text(encoding="utf-8"), "the table\n")


if __name__ == "__main__":
    unittest.main()
