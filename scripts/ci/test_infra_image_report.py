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
        """(exit code, output); the written report is in self.text."""
        with tempfile.TemporaryDirectory() as folder:
            place = Path(folder)
            (place / "scans").mkdir()
            (place / "model.json").write_text(json.dumps(model), encoding="utf-8")
            for name, result in self.scans.items():
                if result is not None:
                    text = result if isinstance(result, str) else json.dumps(result)
                    (place / "scans" / f"{name}.json").write_text(text, encoding="utf-8")
            out, error = io.StringIO(), io.StringIO()
            extra = ["--scans", str(place / "scans"), "--out", str(place / "report.md")] if arguments[0] == "report" else []
            with redirect_stdout(out), redirect_stderr(error):
                code = report.main([arguments[0], str(place / "model.json"), *extra, *arguments[1:]])
            self.text = (place / "report.md").read_text(encoding="utf-8") if (place / "report.md").exists() else None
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
        text, unread, old, behind = self.write()
        self.assertIn("| redis (redis, redis-copy) | 2024-10-14 | **801** | debian 11.11 (out of support) | 1 | 1 |", text)
        self.assertIn("| confluentinc/cp-kafka (kafka) | 2026-12-01 | 23 | alpine 3.23 | 0 | 0 |", text)
        self.assertIn("- CRITICAL CVE-1: `stdlib` 1.0, fixed in 2.0", text)
        self.assertNotIn("CVE-3", text)
        self.assertEqual((unread, old, behind), ([], ["redis (redis, redis-copy): 801 days, system out of support"], ""))

    def test_an_image_is_old_by_its_age_or_by_its_system(self):
        self.scans[report.name_of(REDIS)] = scan(REDIS, built="2025-12-23T00:00:00Z")
        self.scans[report.name_of(KAFKA)] = scan(KAFKA, system={"Family": "alpine", "Name": "3.19.1", "EOSL": True})
        self.assertEqual(self.write()[2], ["confluentinc/cp-kafka (kafka): 23 days, system out of support", "redis (redis, redis-copy): 366 days"])
        code, out = self.run_main("report", "--strict")
        self.assertEqual(code, 0)
        self.assertIn("::warning title=Old infrastructure images::confluentinc/cp-kafka (kafka): ", out)

    def test_it_says_what_it_reads_and_what_the_scanner_does_not_judge(self):
        text = self.write()[0]
        self.assertIn("from the pins on this branch, not from the host: a container keeps its old image until it is made again there.", text)
        self.assertIn("only the packages around them, so read their release notes: confluentinc/cp-kafka, redis.", text)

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

    def test_an_image_without_a_complete_scan_fails_and_hides_nothing_else(self):
        self.scans[report.name_of(CADDY)] = scan(CADDY, finding("CVE-1"))
        self.scans[report.name_of(KAFKA)] = scan(KAFKA, finding("CVE-2"))
        for change in (None, {}, scan(KAFKA), {**scan(REDIS), "Results": []}, '{"ArtifactName": "cut o'):
            for strict in ((), ("--strict",)):
                with self.subTest(change=change, strict=strict):
                    self.scans[report.name_of(REDIS)] = change
                    code, out = self.run_main("report", *strict)
                    self.assertEqual(code, 2)
                    self.assertIn("::error title=Infrastructure images::not read, so this report is incomplete: redis (redis, redis-copy)\n", out)
                    self.assertIn(" title=The proxy needs an update::1 fixable", out)
                    self.assertIn("**Not read, so this report is incomplete: redis (redis, redis-copy).**", self.text)
                    self.assertIn("| redis (redis, redis-copy) | **not read** | ? | ? | ? | ? |", self.text)
                    self.assertRegex(self.text, r"\| confluentinc/cp-kafka \(kafka\) \| 2026-12-01 \| .* \| 0 \| 1 \|")

    def test_the_proxy_is_not_called_current_when_one_of_the_two_images_was_not_read(self):
        for name, title in ((report.name_of(CADDY), "caddy (caddy)"), ("proxy-newest", "caddy:2")):
            with self.subTest(title):
                self.setUp()
                self.scans[name] = None
                code, out = self.run_main("report", "--strict")
                self.assertEqual(code, 2)
                self.assertIn(f"::error title=Infrastructure images::not read, so this report is incomplete: {title}\n", out)
                self.assertIn("The proxy: not compared with caddy:2, because one of the two images was not read.", self.text)

    def step(self, command):
        workflow = yaml.safe_load((ROOT / ".github/workflows/dependency-vulnerability-report.yml").read_text(encoding="utf-8"))
        return next(step for step in workflow["jobs"]["infrastructure"]["steps"] if command in step.get("run", ""))

    def run_step(self, command, place, **programs):
        """The step with this command and stand-ins for programs, as GitHub starts it: with -e, so the first command that fails ends it."""
        for name, body in programs.items():
            (place / name).write_text(f"#!/bin/sh\n{body}\n", encoding="utf-8")
            (place / name).chmod(0o755)
        return subprocess.run(["bash", "--noprofile", "--norc", "-eo", "pipefail", "-c", self.step(command)["run"]], cwd=place,
                              env={"PATH": f"{place}{os.pathsep}{os.environ['PATH']}", "RUNNER_TEMP": str(place), "TRIVY_IMAGE": "trivy",
                                   "GITHUB_STEP_SUMMARY": str(place / "summary.md"), "STRICT": "--strict"}).returncode

    def test_every_run_but_a_pull_request_is_strict(self):
        write = self.step("infra_image_report.py report")
        self.assertEqual(write["env"], {"STRICT": "${{ github.event_name != 'pull_request' && '--strict' || '' }}"})
        self.assertIn("$STRICT", write["run"])

    def test_a_red_run_writes_the_summary_too(self):
        with tempfile.TemporaryDirectory() as folder:
            place = Path(folder)
            (place / "infra-image-report").mkdir()
            code = self.run_step("infra_image_report.py report", place, python3="echo the table > infra-image-report/report.md; exit 1")
            self.assertEqual((code, (place / "summary.md").read_text(encoding="utf-8")), (1, "the table\n"))

    def test_an_image_that_fails_is_tried_again_and_does_not_end_the_scans(self):
        with tempfile.TemporaryDirectory() as folder:
            place = Path(folder)
            (place / "infra-image-report").mkdir()
            (place / "infra-image-report/images.txt").write_text("a image-a\nb image-b\nc image-c\n", encoding="utf-8")
            code = self.run_step("--image-src remote", place, sleep=":",
                                 docker='for image; do :; done; echo "$image" >> tried; [ "$image" != image-b ]')
            self.assertEqual((code, (place / "tried").read_text(encoding="utf-8").split()), (0, ["image-a", "image-b", "image-b", "image-c"]))


if __name__ == "__main__":
    unittest.main()
