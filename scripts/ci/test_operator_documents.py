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


def anchors(text):
    """The anchors GitHub gives the headings of a page, and the ones set by hand."""
    found = set(re.findall(r'<a id="([^"]+)"', text))
    for heading in re.findall(r"^#+ (.*?)\s*$", text, re.MULTILINE):
        plain = re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", heading).lower()
        found.add(re.sub(r"[^\w\- ]", "", plain).replace(" ", "-"))
    return found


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

    def test_the_link_of_every_alert_leads_to_its_section(self):
        for path in sorted((ROOT / "docker/prometheus").glob("*.yml")):
            for group in (yaml.safe_load(path.read_text(encoding="utf-8")) or {}).get("groups") or []:
                for rule in group["rules"]:
                    if "alert" not in rule:
                        continue
                    with self.subTest(alert=rule["alert"]):
                        link = rule.get("annotations", {}).get("runbook_url", "")
                        self.assertTrue(link.startswith(BLOB), link)
                        page, _, anchor = link[len(BLOB):].partition("#")
                        self.assertTrue((ROOT / page).is_file(), page)
                        if anchor:
                            self.assertIn(anchor, anchors(read(ROOT / page)))

    def test_no_heading_uses_an_anchor_syntax_github_does_not_know(self):
        for path in sorted(OPERATIONS.rglob("*.md")):
            with self.subTest(document=path.name):
                self.assertNotRegex(read(path), r"(?m)^#+ .*\{#[\w-]+\}")

    def test_a_runbook_of_an_alert_asks_no_port_production_does_not_publish(self):
        published = {"3000", "9090", "9093", "9100", "9115", "9308"}
        for name in ("alert-response-runbook.md", "parking-session-stale-runbook.md"):
            for line in read(OPERATIONS / name).splitlines():
                ports = set(re.findall(r"(?:127\.0\.0\.1|localhost):(\d+)", line))
                if "docker exec" not in line and "local stack" not in line.lower():
                    with self.subTest(document=name, line=line.strip()[:120]):
                        self.assertEqual(set(), ports - published)

    def test_the_operator_guide_teaches_no_refused_rollback(self):
        guide = read(ROOT / "HOSTED-BETA-RUNBOOK.md")
        self.assertNotRegex(guide, r"rollback-hosted-beta\.sh[^\n]*--manifest|rollback by manifest")
        self.assertIn("docs/beta/rollback-runbook.md", guide)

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
