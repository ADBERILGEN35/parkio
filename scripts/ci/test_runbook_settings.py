#!/usr/bin/env python3
"""A setting that a document under docs/operations or docs/architecture names has to reach the container.

A service reads PARKIO_X from its environment, and Compose passes only the names it maps: a value in the
host's env file that no Compose file maps does nothing, without a word. So for every PARKIO_* name of an
application.yml that a document names, one of these holds:

- the production file set (docker/compose.production.files) maps it, for every service that reads it, or only
  for other containers (PARKIO_ENVIRONMENT labels the log shipper's lines and is no switch of the gateway);
- the document passes it to a one-off run itself (``-e PARKIO_X=...``);
- a Compose overlay that the document names maps it;
- a paragraph or table row of the document names it and says "not mapped in Compose".

The kill-switch catalogue names its switches by their property too; those are looked up in
parking-service's application.yml. It is also checked the other way round: every on/off setting that the
production file set maps is on that page. Names that only scripts, CI or other tools read are not settings
of a service and are left out.
"""
import re
import unittest
from collections import defaultdict
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
NAME = re.compile(r"\bPARKIO_[A-Z0-9_]*[A-Z0-9]\b")
PLACEHOLDER = re.compile(r"\$\{(PARKIO_[A-Z0-9_]+)")
OVERLAY = re.compile(r"docker-compose\.[a-z0-9.-]+\.yml")
SWITCH = re.compile(r"\$\{(PARKIO_[A-Z0-9_]+):(?:true|false)\}")
CATALOGUE_KEY = re.compile(r"^\|\s*`?(parkio\.[a-z0-9.-]+)`?\s*\|")
NOT_MAPPED = "not mapped in compose"


class ComposeLoader(yaml.SafeLoader):
    """Compose files with their own tags (!reset, !override)."""


def _any_tag(loader, _suffix, node):
    if isinstance(node, yaml.MappingNode):
        return loader.construct_mapping(node, deep=True)
    if isinstance(node, yaml.SequenceNode):
        return loader.construct_sequence(node, deep=True)
    return loader.construct_scalar(node)


ComposeLoader.add_multi_constructor("!", _any_tag)


def read_document(path):
    raw = path.read_bytes()
    # Only the names matter here, so a broken byte in the prose is no failure.
    return raw.decode("utf-16" if raw[:2] in (b"\xff\xfe", b"\xfe\xff") else "utf-8", errors="replace")


def mapped_names(compose_file):
    """service -> names its environment gets from this Compose file."""
    services = (yaml.load(compose_file.read_text(encoding="utf-8"), ComposeLoader) or {}).get("services") or {}
    mapped = defaultdict(set)
    for service, body in services.items():
        environment = (body or {}).get("environment") or {}
        if isinstance(environment, list):
            environment = [entry.split("=", 1)[0] for entry in environment]
        mapped[service].update(environment)
    return mapped


def production_names(root):
    mapped = defaultdict(set)
    for line in (root / "docker/compose.production.files").read_text(encoding="utf-8").splitlines():
        if line.strip() and not line.startswith("#"):
            for service, names in mapped_names(root / line.strip()).items():
                mapped[service] |= names
    return mapped


def application_settings(root):
    """name -> services whose application.yml reads it.

    A name inside another placeholder (${OWN:${PARKIO_RESEND_API_KEY:}}) is only the fallback for a setting of
    another service, so it counts when no service reads it directly.
    """
    readers, fallbacks = defaultdict(set), defaultdict(set)
    for path in root.glob("services/*/src/main/resources/application.yml"):
        text = path.read_text(encoding="utf-8")
        for match in PLACEHOLDER.finditer(text):
            nested = text[: match.start()].endswith(":")
            (fallbacks if nested else readers)[match[1]].add(path.parents[3].name)
    return defaultdict(set, {**fallbacks, **readers})


def paragraphs(text):
    """Table rows one by one, other text up to the next empty line."""
    block = []
    for line in text.splitlines():
        if line.lstrip().startswith("|"):
            yield line
        elif line.strip():
            block.append(line)
            continue
        if block:
            yield " ".join(block)
            block = []
    if block:
        yield " ".join(block)


def unreachable(document, readers, production, overlay_names):
    """The names of a document that an operator would set in vain, with the services that miss them."""
    missing = {}
    overlays = set()
    for overlay in set(OVERLAY.findall(document)):
        overlays |= overlay_names(overlay)
    declared = set()
    for paragraph in paragraphs(document):
        if NOT_MAPPED in paragraph.lower():
            declared.update(NAME.findall(paragraph))
    for name in (set(NAME.findall(document)) & readers.keys()) - overlays - declared:
        mapped = {service for service, names in production.items() if name in names}
        services = sorted(readers[name] - mapped) if readers[name] & mapped or not mapped else []
        if services and not re.search(rf"-e\s+{name}=", document):
            missing[name] = services
    return missing


def flat(node, prefix=""):
    for key, value in (node or {}).items():
        if isinstance(value, dict):
            yield from flat(value, f"{prefix}{key}.")
        else:
            yield f"{prefix}{key}", value


class RunbookSettingsTest(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        cls.readers = application_settings(ROOT)
        cls.production = production_names(ROOT)

    @staticmethod
    def overlay_names(overlay):
        # A file of the production set is no way around it: what it maps for one service is no help to the other.
        path = ROOT / "docker" / overlay
        if f"docker/{overlay}" in (ROOT / "docker/compose.production.files").read_text(encoding="utf-8").split():
            return set()
        return set().union(*mapped_names(path).values()) if path.exists() else set()

    def test_every_setting_a_document_names_reaches_the_container(self):
        found = {}
        named = set()
        for path in sorted(p for folder in ("operations", "architecture") for p in (ROOT / "docs" / folder).rglob("*.md")):
            document = read_document(path)
            named |= set(NAME.findall(document)) & self.readers.keys()
            missing = unreachable(document, self.readers, self.production, self.overlay_names)
            if missing:
                found[path.relative_to(ROOT).as_posix()] = missing
        self.assertGreater(len(named), 150, "the documents name far fewer settings than expected")
        self.assertEqual({}, found, "map them in docker/ or write 'not mapped in Compose' next to them")

    def test_every_switch_of_the_catalogue_reaches_the_container(self):
        properties = {}
        application = ROOT / "services/parking-service/src/main/resources/application.yml"
        for part in yaml.safe_load_all(application.read_text(encoding="utf-8")):
            for key, value in flat(part):
                properties.setdefault(key, str(value))
        missing = []
        rows = 0
        for line in read_document(ROOT / "docs/operations/kill-switch-catalogue.md").splitlines():
            row = CATALOGUE_KEY.match(line)
            if not row or NOT_MAPPED in line.lower():
                continue
            rows += 1
            names = PLACEHOLDER.findall(properties.get(row[1], ""))
            if not names:  # a plain value: Spring's relaxed name for the property
                names = [row[1].replace("-", "").replace(".", "_").upper(),
                         row[1].replace("-", "_").replace(".", "_").upper()]
            if not set(names) & self.production["parking-service"]:
                missing.append(f"{row[1]} ({names[0]})")
        self.assertGreater(rows, 40)
        self.assertEqual([], missing)

    def test_every_switch_of_the_production_files_is_in_the_catalogue(self):
        mapped = set().union(*self.production.values())
        switches = {match[1]
                    for path in ROOT.glob("services/*/src/main/resources/application.yml")
                    for match in SWITCH.finditer(path.read_text(encoding="utf-8"))} & mapped
        self.assertGreater(len(switches), 100)
        named = set(NAME.findall(read_document(ROOT / "docs/operations/kill-switch-catalogue.md")))
        self.assertEqual([], sorted(switches - named), "say in the catalogue what these switch off, or why they stay")

    def test_a_file_of_the_production_set_is_no_overlay(self):
        self.assertEqual(set(), self.overlay_names("docker-compose.apps.yml"))
        self.assertIn("PARKIO_RESEND_API_KEY", self.readers)
        self.assertEqual({"auth-service"}, self.readers["PARKIO_RESEND_API_KEY"])

    def test_what_counts_as_reaching_the_container(self):
        readers = {"PARKIO_A": {"parking-service", "user-service"}}
        mapped = defaultdict(set, {"parking-service": {"PARKIO_A"}, "user-service": {"PARKIO_A"}})
        half = defaultdict(set, {"parking-service": {"PARKIO_A"}})

        def check(document, production, overlays=frozenset()):
            return unreachable(document, readers, production, lambda _name: set(overlays))

        self.assertEqual({}, check("Set `PARKIO_A=1`.", mapped))
        self.assertEqual({"PARKIO_A": ["user-service"]}, check("Set `PARKIO_A=1`.", half))
        self.assertEqual({}, check("Set `PARKIO_A=1`.", defaultdict(set, {"promtail": {"PARKIO_A"}})))
        self.assertEqual({"PARKIO_A": ["parking-service", "user-service"]}, check("Set `PARKIO_A=1`.", defaultdict(set)))
        self.assertEqual({}, check("run -e PARKIO_A=1 x", half))
        self.assertEqual({}, check("PARKIO_A is\nnot mapped in Compose.", half))
        self.assertEqual({"PARKIO_A": ["user-service"]}, check("PARKIO_A\n\nB is not mapped in Compose.", half))
        self.assertEqual({"PARKIO_A": ["user-service"]},
                         check("| `PARKIO_A` | 1 |\n| `B` | not mapped in Compose |", half))
        self.assertEqual({}, check("PARKIO_A, see docker-compose.extra.yml", half, {"PARKIO_A"}))
        self.assertEqual({}, check("PARKIO_ONLY_A_SCRIPT_READS_THIS=1", half))


if __name__ == "__main__":
    unittest.main()
