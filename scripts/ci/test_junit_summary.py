#!/usr/bin/env python3
"""Unit tests for scripts/ci/junit_summary.py on synthetic Gradle result folders."""
from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import ci_gate  # noqa: E402
import junit_summary  # noqa: E402


def write(root: Path, module: str, task: str, name: str, tests: int, failures=0, errors=0, skipped=0):
    folder = root / module / "build" / "test-results" / task
    folder.mkdir(parents=True, exist_ok=True)
    (folder / f"TEST-{name}.xml").write_text(
        f'<testsuite name="{name}" tests="{tests}" failures="{failures}" errors="{errors}" skipped="{skipped}"/>',
        encoding="utf-8",
    )


class Summary(unittest.TestCase):
    def test_sums_suites_per_task_and_counts_modules(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            write(root, "services/auth-service", "test", "A", 10, skipped=1)
            write(root, "services/auth-service", "test", "B", 5, failures=1)
            write(root, "services/user-service", "test", "C", 7)
            write(root, "services/user-service", "integrationTest", "D", 3)
            totals = junit_summary.summarize(root, "test")
            self.assertEqual(totals, {"ran": 21, "failures": 1, "errors": 0, "skipped": 1, "modules": 2})
            self.assertEqual(
                junit_summary.evidence_line("Unit test", totals),
                "Unit test evidence: 21 tests ran in 2 modules (1 failures, 0 errors; 1 skipped, not counted)",
            )

    def test_a_module_that_skipped_all_its_tests_does_not_count(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            write(root, "services/auth-service", "test", "A", 5, skipped=5)
            write(root, "services/user-service", "test", "B", 2, skipped=1)
            self.assertEqual(junit_summary.summarize(root, "test"),
                             {"ran": 1, "failures": 0, "errors": 0, "skipped": 6, "modules": 1})

    def test_the_gate_fails_a_job_that_skipped_all_its_tests(self):
        # What Gradle writes for a class that is @Disabled, or that skips itself because Docker is missing.
        rules = {rule["label"]: rule for rule in json.loads(ci_gate.POLICY.read_text(encoding="utf-8"))["evidence"]}
        for label, task, name in (("Unit test", "test", "unit tests"), ("Integration test", "integrationTest", "integration tests")):
            with self.subTest(label=label), tempfile.TemporaryDirectory() as tmp:
                root, rule = Path(tmp), rules[name]
                write(root, "services/auth-service", task, "Skipped", 5, skipped=5)
                line = junit_summary.evidence_line(label, junit_summary.summarize(root, task))
                self.assertLess(ci_gate.evidence_count(line, rule["pattern"]), rule["min"], line)
                write(root, "services/auth-service", task, "Ran", 1)
                line = junit_summary.evidence_line(label, junit_summary.summarize(root, task))
                self.assertEqual(ci_gate.evidence_count(line, rule["pattern"]), 1, line)

    def test_no_results_report_zero(self):
        with tempfile.TemporaryDirectory() as tmp:
            totals = junit_summary.summarize(Path(tmp), "test")
            self.assertEqual(junit_summary.evidence_line("Unit test", totals),
                             "Unit test evidence: 0 tests ran in 0 modules (0 failures, 0 errors; 0 skipped, not counted)")


if __name__ == "__main__":
    unittest.main()
