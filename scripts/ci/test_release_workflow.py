#!/usr/bin/env python3
"""What .github/workflows/release.yml must keep, since no pull request runs it."""
from __future__ import annotations

import re
import unittest
from pathlib import Path

import yaml

WORKFLOWS = Path(__file__).resolve().parents[2] / ".github" / "workflows"


def jobs(name: str) -> dict:
    return yaml.safe_load((WORKFLOWS / name).read_text(encoding="utf-8"))["jobs"]


def commands(job: dict) -> str:
    return "\n".join(step.get("run", "") for step in job["steps"])


class Release(unittest.TestCase):
    def setUp(self):
        self.jobs = jobs("release.yml")

    def test_nothing_is_built_for_release_before_both_test_jobs_pass(self):
        for job in ("images", "release"):
            self.assertLessEqual({"verify", "verify-integration"}, set(self.jobs[job]["needs"]), job)
            # An `if:` could run the job in spite of a failed need.
            self.assertNotIn("if", self.jobs[job], job)

    def test_the_test_jobs_run_what_they_say_and_cannot_be_skipped(self):
        self.assertRegex(commands(self.jobs["verify"]), r"(?m)^\./gradlew --no-daemon build ")
        integration = commands(self.jobs["verify-integration"])
        self.assertRegex(integration, r"(?m)^\./gradlew --no-daemon integrationTest ")
        for flag in ("-Pparkio.integrationTest.requireDocker=true", "--max-workers=1"):
            self.assertIn(flag, integration)
        for name in ("verify", "verify-integration"):
            job = self.jobs[name]
            self.assertFalse({"if", "continue-on-error"} & job.keys(), name)
            for step in job["steps"]:
                if "gradlew --no-daemon" in step.get("run", ""):
                    self.assertFalse({"if", "continue-on-error"} & step.keys(), step["name"])

    def test_the_whole_integration_run_has_the_nightly_limit(self):
        nightly = jobs("backend-integration.yml")["integration-test"]["timeout-minutes"]
        limit = re.search(r"matrix\.shard == 'all' && (\d+)", nightly).group(1)
        self.assertEqual(self.jobs["verify-integration"]["timeout-minutes"], int(limit))


if __name__ == "__main__":
    unittest.main()
