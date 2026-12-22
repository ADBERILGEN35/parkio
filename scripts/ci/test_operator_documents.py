#!/usr/bin/env python3
"""What an operator meets in an incident works: titles, links of alerts, and the way a setting is applied."""
import re
import unittest
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
OPERATIONS = ROOT / "docs/operations"
BLOB = "https://github.com/ADBERILGEN35/parkio/blob/api/"


def read(path):
    raw = path.read_bytes()
    if b"\0" in raw[:100]:
        return raw.decode("utf-16" if raw[:2] in (b"\xff\xfe", b"\xfe\xff") else "utf-16-le", errors="replace")
    return raw.decode("utf-8", errors="replace")


def prose_paragraphs(text):
    return [" ".join(block.split()) for block in re.split(r"\n\s*\n|\n(?=\s*[-*|\d])", text.replace("\r", ""))]


class OperatorDocumentsTest(unittest.TestCase):

    def test_every_runbook_has_a_readable_title(self):
        for path in sorted(OPERATIONS.rglob("*.md")):
            with self.subTest(document=path.name):
                title = next((line for line in read(path).lstrip("\ufeff").splitlines() if line.strip()), "")
                self.assertRegex(title, r"^(# \w|<!--|---)")
                self.assertNotRegex(title, r"\.Value|ToUpper")

    def test_every_incident_runbook_names_alerts_that_exist(self):
        known = {rule["alert"] for path in (ROOT / "docker/prometheus").glob("*.yml")
                 for group in (yaml.safe_load(path.read_text(encoding="utf-8")) or {}).get("groups") or []
                 for rule in group["rules"] if "alert" in rule}
        for path in sorted((OPERATIONS / "runbooks").glob("*.md")):
            with self.subTest(document=path.name):
                row = re.search(r"^\| Alert \| (.+?) \|\s*$", read(path), re.MULTILINE)
                self.assertIsNotNone(row)
                self.assertTrue(row[1].startswith("None") or set(re.findall(r"`(\w+)`", row[1])) <= known, row[1])
                self.assertTrue(row[1].startswith(("None", "`")), row[1])

    def test_a_changed_setting_is_applied_by_recreating_the_container(self):
        # `docker compose restart` keeps the environment of the existing container.
        for path in sorted(OPERATIONS.rglob("*.md")):
            for paragraph in prose_paragraphs(read(path)):
                if re.search(r"\b(set|restore|change)\b[^.]*\b(PARKIO_[A-Z0-9_]+\s*=|env overlay)", paragraph, re.IGNORECASE) \
                        and re.search(r"\brestart", paragraph, re.IGNORECASE) \
                        and "PARKIO_SLACK_BIZ_" not in paragraph:  # a systemd unit, which reads its file at each start
                    with self.subTest(document=path.name, paragraph=paragraph[:120]):
                        self.assertRegex(paragraph.lower(), r"recreat|not a restart|restart keeps|force-recreate")


if __name__ == "__main__":
    unittest.main()
