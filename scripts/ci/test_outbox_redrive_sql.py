#!/usr/bin/env python3
"""A redriven outbox row starts without any memory of the failure it died of.

The relay measures the 15 minutes that a transient failure may last from first_transient_failure_at. A row that
keeps the old value is over that limit at the first short broker failure after the redrive and dies again.
"""
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts/outbox-deadletter-recovery.sh"
ADDED = re.compile(r"ALTER TABLE\s+(?:IF EXISTS\s+)?outbox_events\s+(.*?);", re.IGNORECASE | re.DOTALL)
COLUMN = re.compile(r"ADD COLUMN\s+(?:IF NOT EXISTS\s+)?(\w+)", re.IGNORECASE)
RETRY = re.compile(r"UPDATE outbox_events o\s+SET(.*?)FROM target", re.DOTALL)


class OutboxRedriveSqlTest(unittest.TestCase):

    def test_a_retry_resets_every_failure_column(self):
        columns = set()
        for path in ROOT.glob("services/*/src/main/resources/db/migration/*.sql"):
            for statement in ADDED.findall(path.read_text(encoding="utf-8")):
                columns.update(name for name in COLUMN.findall(statement) if "fail" in name)
        self.assertLessEqual({"failure_count", "first_transient_failure_at"}, columns)

        retries = [body for body in RETRY.findall(SCRIPT.read_text(encoding="utf-8")) if "'RETRY'" in body]
        self.assertTrue(retries)
        for body in retries:
            self.assertEqual(set(), columns - set(re.findall(r"(\w+)\s*=\s*(?:NULL|0)\b", body)))


if __name__ == "__main__":
    unittest.main()
