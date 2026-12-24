#!/usr/bin/env python3
"""Where the Gradle builds download from: the Gradle distribution.

    python3 -m unittest scripts/ci/test_gradle_supply.py
"""
from __future__ import annotations

import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


class DistributionTest(unittest.TestCase):
    def test_the_wrapper_checks_the_distribution_it_downloads(self):
        text = (ROOT / "gradle" / "wrapper" / "gradle-wrapper.properties").read_text(encoding="utf-8")
        properties = dict(line.split("=", 1) for line in text.splitlines() if "=" in line)
        self.assertRegex(properties["distributionUrl"],
                         r"^https\\://services\.gradle\.org/distributions/gradle-[^/]+-bin\.zip$")
        # Gradle publishes the value beside the archive, as <distributionUrl>.sha256.
        self.assertRegex(properties.get("distributionSha256Sum", ""), r"^[0-9a-f]{64}$")


if __name__ == "__main__":
    unittest.main()
