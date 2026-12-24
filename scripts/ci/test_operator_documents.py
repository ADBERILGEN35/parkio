#!/usr/bin/env python3
"""What an operator meets in an incident works: titles, links of alerts, and the way a setting is applied."""
import re
import subprocess
import unittest
from pathlib import Path
from urllib.parse import unquote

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


def production_services():
    """Every service of the production file set, with the last value each file gives it."""
    class Loader(yaml.SafeLoader):
        pass

    def plain(loader, _suffix, node):  # !reset and !override of Compose
        if isinstance(node, yaml.ScalarNode):
            return loader.construct_scalar(node)
        if isinstance(node, yaml.SequenceNode):
            return loader.construct_sequence(node, deep=True)
        return loader.construct_mapping(node, deep=True)

    Loader.add_multi_constructor("!", plain)
    listed = (ROOT / "docker/compose.production.files").read_text(encoding="utf-8").splitlines()
    files = [line.strip() for line in listed if line.strip() and not line.startswith("#")]
    services = {}
    # The wrapper of the production host appends this one.
    for name in files + ["docker/docker-compose.civo-alertmanager.yml"]:
        model = yaml.load((ROOT / name).read_text(encoding="utf-8"), Loader)
        for service, settings in (model.get("services") or {}).items():
            services.setdefault(service, {}).update(settings or {})
    return services


def alert_names():
    return {rule["alert"] for path in (ROOT / "docker/prometheus").glob("*.yml")
            for group in (yaml.safe_load(path.read_text(encoding="utf-8")) or {}).get("groups") or []
            for rule in group["rules"] if "alert" in rule}


def mebibytes(limit):
    return int(limit[:-1]) * {"m": 1, "g": 1024}[limit[-1].lower()]


class OperatorDocumentsTest(unittest.TestCase):

    def test_every_runbook_has_a_readable_title(self):
        for path in sorted(OPERATIONS.rglob("*.md")):
            with self.subTest(document=path.name):
                title = next((line for line in read(path).lstrip("\ufeff").splitlines() if line.strip()), "")
                self.assertRegex(title, r"^(# \w|<!--|---)")
                self.assertNotRegex(title, r"\.Value|ToUpper")

    def test_every_incident_runbook_names_alerts_that_exist(self):
        known = alert_names()
        for path in sorted((OPERATIONS / "runbooks").glob("*.md")):
            with self.subTest(document=path.name):
                row = re.search(r"^\| Alert \| (.+?) \|\s*$", read(path), re.MULTILINE)
                self.assertIsNotNone(row)
                self.assertTrue(row[1].startswith("None") or set(re.findall(r"`(\w+)`", row[1])) <= known, row[1])
                self.assertTrue(row[1].startswith(("None", "`")), row[1])

    def test_a_silence_names_alerts_that_exist(self):
        # An alert that was renamed since would be sent although the page calls it quiet.
        known = alert_names()
        for path in sorted(OPERATIONS.rglob("*.md")):
            for names in re.findall(r'alertname=~?"?(\w+(?:\|\w+)*)', read(path)):
                with self.subTest(document=path.name, names=names):
                    self.assertEqual(set(), set(names.split("|")) - known)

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

    def test_every_relative_link_leads_to_a_file_and_its_section(self):
        listed = subprocess.run(["git", "ls-files", "-z", "--", "*.md"], cwd=ROOT, capture_output=True, check=True)
        for name in listed.stdout.decode("utf-8").split("\0"):
            if not name or name.startswith("agent-tools/"):  # records of finished runs
                continue
            text = re.sub(r"```.*?```|~~~.*?~~~|`[^`\n]*`", "", read(ROOT / name), flags=re.DOTALL)
            for link in re.findall(r"\]\(<?([^)\s>]+)", text):
                target, _, anchor = unquote(link).partition("#")
                if re.match(r"[a-z][a-z0-9+.-]*:", target, re.IGNORECASE):
                    continue
                path = ROOT / target.lstrip("/") if target.startswith("/") else (ROOT / name).parent / target
                if not target:
                    path = ROOT / name
                with self.subTest(document=name, link=link):
                    self.assertTrue(path.exists())
                    if anchor and path.suffix == ".md":
                        self.assertIn(anchor, anchors(read(path)))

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
        self.assertNotRegex(guide, r"rollback-hosted-beta\.sh[^\n]*--manifest|rollback by manifest|rollbackCommand")
        self.assertIn("docs/beta/rollback-runbook.md", guide)

    def test_the_sizing_page_gives_the_limits_of_production(self):
        page = read(OPERATIONS / "runtime-sizing.md").replace("\r", "")
        section = re.search(r"^## Production profile\n(.*?)^---$", page, re.MULTILINE | re.DOTALL)
        self.assertIsNotNone(section)
        documented = {name: int(limit) for names, limit in
                      re.findall(r"^\| ([^|]+) \| (\d+) MB \|", section[1], re.MULTILINE)
                      for name in names.split(", ")}
        running = {name: mebibytes(settings["mem_limit"]) for name, settings in production_services().items()
                   if name != "minio-setup"  # runs once
                   and not settings.get("profiles")}
        self.assertEqual(running, documented)
        self.assertIn(f"{sum(running.values()):,} MB", section[1])

    def test_media_service_has_room_for_two_uploads(self):
        def flags(name, service):
            settings = re.search(rf"^  {service}:\n(.*?)(?=^  \S|\Z)", read(ROOT / "docker" / name).replace("\r", ""),
                                 re.MULTILINE | re.DOTALL) if service else [None, read(ROOT / "docker" / name)]
            value = re.search(r"^ +JAVA_TOOL_OPTIONS: \$\{JAVA_TOOL_OPTIONS:-(.+)\}", settings[1], re.MULTILINE)
            self.assertIsNotNone(value, f"{name}: {service}")  # an operator's own JAVA_TOOL_OPTIONS goes first
            return value[1].split()
        own, common = flags("docker-compose.hosted-beta.yml", "media-service"), flags("docker-compose.apps.yml", None)
        self.assertEqual(common[1:], own[1:])
        # No later file of the production set may give the options another value.
        listed = re.findall(r"^docker/(\S+\.yml)", read(ROOT / "docker/compose.production.files"), re.MULTILINE)
        self.assertEqual(["docker-compose.apps.yml", "docker-compose.hosted-beta.yml"],
                         [name for name in listed + ["docker-compose.civo-alertmanager.yml"]
                          if re.search(r"^[^#\n]*JAVA_TOOL_OPTIONS", read(ROOT / "docker" / name), re.MULTILINE)])
        limit = mebibytes(production_services()["media-service"]["mem_limit"])
        heap = limit * float(own[0].removeprefix("-XX:MaxRAMPercentage=")) / 100
        # The rule of MediaInfrastructureConfig.uploadSlotDecision, in MiB; UploadSlotSizingTest has the same figures.
        self.assertGreaterEqual(heap / 2 // 84, 2)
        self.assertGreaterEqual((limit - heap - 256) // 44, 2)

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
