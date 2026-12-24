#!/usr/bin/env python3
"""What an operator meets in an incident works: titles, links of alerts, and the way a setting is applied."""
import json
import re
import subprocess
import unittest
from pathlib import Path
from urllib.parse import unquote

import yaml

ROOT = Path(__file__).resolve().parents[2]
OPERATIONS = ROOT / "docs/operations"
BLOB = "https://github.com/ADBERILGEN35/parkio/blob/api/"

# What cannot work on the production host, or does harm there, and why.
WRONG_ON_THE_HOST = {
    r"sha256sum -c \S*/": "SHA256SUMS holds relative names, so it runs inside the folder",
    r"-U parkio(?!_)\b": "no database has this role",
    r"image prune\b.* -a\b|volume prune|(?i:free|prune) .*volumes|(?i:restart) Docker\b": "takes the way back or data, or stops everything",
    r"restore-drill(-minio|-offsite|-failure-modes)?\.sh": "writes test rows into the databases it runs on",
    r"(?i)restore vs rollback|restore from backup(?! is (blocked|not))": "production refuses a restore and a rollback",
}
# The same for the runbooks. Other guides may also mean a local stack or a new host.
WRONG_IN_A_RUNBOOK = {
    r"docker/\.env(?![.\w])": "the env file is docker/.env.azure-hosted-beta",
    r"docker compose (?!.*--env-file)(-f|ps|up|down|logs|exec|restart|stop|start|run|pull|build|cp|rm)\b":
        "stops at the first variable without a default; use docker ps, docker logs or parkio-prod-compose.sh",
    r"smoke-hosted-beta\.sh(?!.* --no-account)": "signs in with an account that production does not have",
}
# A line is no order for the production host when it, or a heading above it, forbids or names another place.
NO_ORDER = re.compile(r"\b(never|do not|local|CI|staging|invite|your own)\b", re.IGNORECASE)
# The mark of a finished phase, right under the title. Nobody works with the commands of such a page any more.
HISTORY = re.compile(r"^> .*\bhistory\b", re.IGNORECASE | re.MULTILINE)


# Pages of finished phases, besides the "Records" of the operations index. A reader who comes from a search has to see it.
FINISHED = ("docs/azure/*.md", "docs/audit/*.md", "docs/certification/*.md", "docs/planning/*.md", "docs/releases/RC*.md",
            "docs/releases/KNOWN-ISSUES.md", "docs/releases/HOSTINGER-LANDING-DEPLOYMENT.md",
            "docs/releases/PUBLIC-EXPLORE-CUTOVER-INPUTS.md", "docs/architecture/production-readiness.md",
            "docs/architecture/wp-07-*.md", "docs/beta/parking-session-web-status.md", "docs/beta/CLOSED_BETA_CHECKLIST.md",
            "docs/beta/TESTER_INVITE_MESSAGE.md", "infra/README.md", "SECURITY_AND_QUALITY_AUDIT.md",
            "PARKIO-DESIGN-PROGRESS.md", "PARKIO-PROJECT-DEFINITION.md", "docs/design/*.md",
            "docs/startup/13-landing-page-copy.md", "docs/brand/05-*.md", "docs/brand/07-*.md", "docs/brand/09-*.md",
            "docs/brand/12-*.md", "docs/brand/15-*.md", "docs/mobile-*.md", "docs/beta/mobile-release.md",
            "frontend/apps/mobile/README.md")
# What people read first, or send to others.
FRONT_PAGES = ("*.md", "docs/README.md", "docs/architecture/README.md", "docs/startup/*.md", "docs/brand/*.md")
# The lists that docs/ai-context/02-domain-rules.md gives in full, each with the service that owns it.
DOMAIN_LISTS = {"parking": ("ParkingSpotStatus", "ParkingContext", "LegalStatus", "ViolationReason", "VerificationResult",
                            "CommunityWarning", "VehicleType"),
                "user": ("VehicleType",), "moderation": ("ModerationAction",)}


def read(path):
    raw = path.read_bytes()
    if b"\0" in raw[:100]:
        return raw.decode("utf-16" if raw[:2] in (b"\xff\xfe", b"\xfe\xff") else "utf-16-le", errors="replace")
    return raw.decode("utf-8", errors="replace")


def finished(text):
    return HISTORY.search(text[:900]) is not None


def prose_paragraphs(text):
    return [" ".join(block.split()) for block in re.split(r"\n\s*\n|\n(?=\s*[-*|\d])", text.replace("\r", ""))]


def documents():
    """The tracked documents, without the records of finished runs."""
    listed = subprocess.run(["git", "ls-files", "-z", "--", "*.md"], cwd=ROOT, capture_output=True, check=True)
    return [name for name in listed.stdout.decode("utf-8").split("\0")
            if name and not name.startswith(("agent-tools/", "docs/evidence/"))]


def orders(text):
    """The lines that tell an operator what to do on the production host, each with the headings above it."""
    headings, fenced = {}, False
    for line in re.sub(r"\\\n\s*", "", text.replace("\r", "")).split("\n"):
        fenced ^= line.lstrip().startswith(("```", "~~~"))
        heading = None if fenced else re.match(r"(#+) (.*)", line)
        if heading:
            headings = {level: title for level, title in headings.items() if level < len(heading[1])}
            headings[len(heading[1])] = heading[2]
        if not any(NO_ORDER.search(part) for part in (line, *headings.values())):
            yield line, headings.values()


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

    def test_every_operations_page_is_in_the_index(self):
        linked = set(re.findall(r"\]\(([^)#]+\.md)", read(OPERATIONS / "README.md")))
        pages = {path.relative_to(OPERATIONS).as_posix() for path in OPERATIONS.rglob("*.md")} - {"README.md"}
        self.assertEqual([], sorted(pages - linked))

    def test_every_script_of_an_operations_page_is_in_the_list_of_scripts(self):
        named = set()
        for path in [ROOT / "HOSTED-BETA-RUNBOOK.md", *sorted(OPERATIONS.rglob("*.md")), *sorted((ROOT / "docs/beta").glob("*.md"))]:
            if not finished(read(path)):
                named |= {name for name in re.findall(r"(?<![\w-])scripts/([\w.-]+\.(?:sh|py|mjs))\b", read(path))
                          if (ROOT / "scripts" / name).is_file() and not name.startswith(("test-", "test_"))}
        listed = set(re.findall(r"^\| `([\w./-]+)`", read(ROOT / "scripts/README.md"), re.MULTILINE))
        self.assertEqual([], sorted(named - listed))

    def test_a_page_of_a_finished_phase_says_so_in_its_first_lines(self):
        records = re.findall(r"\]\(([^)#/]+\.md)\)", read(OPERATIONS / "README.md").split("\n## Records", 1)[1].split("\n## ", 1)[0])
        self.assertGreater(len(records), 30)
        for path in [OPERATIONS / name for name in records] + [path for pattern in FINISHED for path in sorted(ROOT.glob(pattern))]:
            with self.subTest(document=path.relative_to(ROOT).as_posix()):
                self.assertRegex(read(path)[:900], HISTORY)

    def test_no_front_page_calls_the_running_product_undeployed(self):
        for path in [path for pattern in FRONT_PAGES for path in sorted(ROOT.glob(pattern))]:
            text = read(path)
            if path.name != "CHANGELOG.md" and not finished(text):
                with self.subTest(document=path.relative_to(ROOT).as_posix()):
                    self.assertNotRegex(text, r"(?i)not yet deployed|not live yet|preparing for hosted beta|"
                                              r"hosted-beta preparation|certified for hosted-beta")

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
            for names in re.findall(r'alertname=~?"?([\w.*]+(?:\|[\w.*]+)*)', read(path)):
                with self.subTest(document=path.name, names=names):
                    self.assertEqual([], [name for name in names.split("|") if not any(re.fullmatch(name, alert) for alert in known)])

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
        for name in documents():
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

    def test_a_full_link_to_this_repository_leads_to_a_file(self):
        found = subprocess.run(["git", "grep", "-hIoE", r"github\.com/ADBERILGEN35/parkio/(blob|tree|raw|edit)/[^]\[ )\"'<>`,]+",
                                "--", ".", ":!agent-tools", ":!docs/evidence"], cwd=ROOT, capture_output=True, check=True)
        links = {link.partition("#")[0].rstrip(".") for link in found.stdout.decode("utf-8").split() if "{" not in link}
        self.assertGreater(len(links), 5)
        for link in sorted(links):
            branch, _, path = link.split("/", 4)[4].partition("/")
            with self.subTest(link=link):
                self.assertIn(branch, ("api", "master"))
                self.assertTrue((ROOT / unquote(path)).exists())

    def test_the_versions_in_the_documents_are_those_of_the_build(self):
        package = json.loads(read(ROOT / "frontend/package.json"))
        spring = re.search(r'(?m)^springBoot = "(\d+\.\d+)', read(ROOT / "gradle/libs.versions.toml"))[1]
        java = re.search(r"JavaLanguageVersion\.of\((\d+)\)",
                         read(ROOT / "buildSrc/src/main/kotlin/parkio.spring-service.gradle.kts"))[1]
        built = {r"\b(?:Java|JDK) (\d+)\b": java, r"\bSpring Boot (\d+\.\d+)": spring,
                 r"\bNode(?:\.js)? (\d+\.\d+)": package["engines"]["node"].lstrip(">=^~"),
                 r"\bpnpm (\d[\d.]*\d)": package["packageManager"].partition("@")[2]}
        named = set()
        for name in documents():
            text = read(ROOT / name)
            if finished(text) or not re.match(r"[A-Z]+\.md$|frontend/README\.md$|docs/(ai-context|startup)/", name):
                continue
            for pattern, version in built.items():
                for match in re.finditer(pattern, text):
                    named.add(pattern)
                    with self.subTest(page=name, text=match[0]):
                        self.assertEqual(match[1], version)
        self.assertEqual(named, set(built))

    def test_the_domain_page_names_what_the_code_has(self):
        page = read(ROOT / "docs/ai-context/02-domain-rules.md")
        code = [read(path) for path in ROOT.glob("services/*/src/main/java/**/*.java")]
        code += [read(path) for path in (ROOT / "frontend/packages").glob("*/src/**/*.ts")]
        known = set(re.findall(r"\b[A-Z][A-Z0-9_]{2,}\b", "\n".join(code)))
        for name in sorted(set(re.findall(r"`([A-Z][A-Z0-9_]{2,})`", page))):
            if not name.startswith("PARKIO_"):
                with self.subTest(name=name):
                    self.assertIn(name, known, "no such name in the code")
        for service, lists in DOMAIN_LISTS.items():
            for title in lists:
                path = next((ROOT / f"services/{service}-service/src/main/java").glob(f"**/domain/{title}.java"))
                body = re.sub(r"/\*.*?\*/|//[^\n]*", "", read(path), flags=re.DOTALL).partition("{")[2]
                values = re.findall(r"[A-Z][A-Z0-9_]+", re.sub(r"\([^()]*\)", "", re.split(r"[;}]", body)[0]))
                self.assertGreater(len(values), 1, title)
                for value in values:
                    with self.subTest(list=title, value=value):
                        self.assertIn(f"`{value}`", page)

    def test_a_decision_that_the_code_names_by_its_number_is_written_down(self):
        named = subprocess.run(["git", "grep", "-ohIE", r"\bADR-[0-9]{3}\b", "--", ".", ":!agent-tools"],
                               cwd=ROOT, capture_output=True, check=True).stdout.decode().split()
        self.assertIn("ADR-014", named)
        for number in sorted(set(named)):
            with self.subTest(decision=number):
                self.assertEqual(1, len(list((ROOT / "docs/architecture/adr").glob(f"{number}-*.md"))))

    def test_every_event_and_topic_has_a_section(self):
        """A consumer copies the contract from the page, so an event, a field or a topic that is not there does not exist for it."""
        contracts = {name: part for part in re.split(r"(?m)^(?=##? )", read(ROOT / "docs/architecture/event-contracts.md").replace("\r", ""))
                     for name in re.findall(r"(\w+)Event\b", part.split("\n", 1)[0])}
        events = {}
        for path in sorted(ROOT.glob("services/*/src/main/java/**/domain/event/*Event.java")):
            record = re.search(r"public record (\w+)Event\((.*?)\)\s*(?:implements \w+\s*)?\{", read(path), re.DOTALL)
            if record:
                events.setdefault(record[1], set()).update(re.findall(r"(\w+)\s*(?:,|$)", re.sub(r"/\*.*?\*/|//.*", "", record[2])))
        self.assertGreater(len(events), 40)
        for event, fields in sorted(events.items()):
            with self.subTest(event=event):
                self.assertIn(event, sorted(contracts))
                documented = "".join(re.findall(r"(?m)^\|([^|]*)\|", contracts[event]))
                self.assertEqual(set(), fields - set(re.findall(r"`(\w+)`", documented)))
        topics = set()
        for path in ROOT.glob("services/*/src/main/java/**/KafkaTopicsConfig.java"):
            names = dict(re.findall(r'String (\w+) = "(parkio\.[\w.]+)"', "".join(map(read, path.parents[2].rglob("*Config.java")))))
            topics |= {(names[topic], partitions, days) for topic, partitions, days in
                       re.findall(r"topic\((?:\w+\.)?(\w+), (\d+), Duration\.ofDays\((\d+)\)\)", read(path))}
        self.assertGreater(len(topics), 15)
        page = read(ROOT / "docs/architecture/kafka-transport.md").replace("*", "")
        self.assertEqual(topics, set(re.findall(r"(?m)^\| `(parkio\.[\w.]+)` \| [\w-]+ (?:\([^)]*\) )?\| (\d+) \| (\d+)d \|", page)))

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

    def test_no_page_orders_what_cannot_work_on_the_production_host(self):
        wrong = []
        for name in documents():
            text = read(ROOT / name)
            if not name.startswith(("docs/operations/", "docs/beta/", "docs/azure/", "docker/", "scripts/", "HOSTED-BETA-")) \
                    or finished(text):
                continue
            for line, headings in orders(text):
                rules = dict(WRONG_ON_THE_HOST)
                if name.startswith("docs/operations/") or {"Rollback Checklist", "Incident Checklist"} & set(headings):
                    rules.update(WRONG_IN_A_RUNBOOK)
                wrong += [f"{name}: {line.strip()[:150]} ({reason})" for pattern, reason in rules.items()
                          if re.search(pattern, line)]
        self.assertEqual([], wrong)

    def test_a_forward_fix_fetches_the_images_and_stays_signed_in(self):
        guide = read(ROOT / "HOSTED-BETA-RUNBOOK.md").replace("\r", "")
        checklist = re.search(r"^## Rollback Checklist\n(.*?)^## ", guide, re.MULTILINE | re.DOTALL)[1]
        for step in ("5-bring-the-files", "6-fetch-the-images", "7-roll-out"):
            self.assertIn(f"docs/operations/production-release-runbook.md#{step}", checklist)
        steps = read(OPERATIONS / "production-release-runbook.md").replace("\r", "")
        # The wrapper refuses every `up` while one image of the model is missing, a database's or the proxy's as well.
        every_image = r"(?:parkio-prod-compose\.sh|\$w) config --images[^`]*docker pull"
        # git skips the files of a folder that belongs to root and still ends with exit 0, so the folders go to its user first.
        files = r"g checkout.*echo \"\$line\" >> docker/compose\.production\.files"
        # Many containers are older than the files, so only the lists before and after the checkout show what a release changes.
        before, after = r"config --hash '\*' \| sort > ", r"config --hash '\*' \| sort \| diff "
        self.assertRegex(steps, rf"(?s)g fetch.*{before}.*chown \"\$owner\".*{files}.* DOCKER_CONFIG=.*{every_image}.*{after}"
                                r".*--dry-run up -d.*\$w up -d --no-build")
        self.assertRegex(read(OPERATIONS / "registry-pull-recovery.md"), every_image)
        for name in documents():
            text = read(ROOT / name).replace("\r", "")
            with self.subTest(document=name):
                if name.startswith(("docs/operations/", "docs/beta/")) and re.search(r"deploy of[\s>]+corrected pins", text):
                    self.assertIn("HOSTED-BETA-RUNBOOK.md#rollback-checklist", text)
                # The deployment wrapper reads the signatures of the images with this sign-in at every `up`.
                self.assertNotRegex("".join(re.findall(r"^ *```\w+\n(.*?)^ *```", text, re.MULTILINE | re.DOTALL)), "docker logout")

    def test_a_start_in_production_comes_with_the_sign_in_it_needs(self):
        """The wrapper refuses `up` and `run` without the registry sign-in, and root has none of its own."""
        for name in documents():
            text = re.sub(r"\\\n\s*", "", read(ROOT / name).replace("\r", ""))
            for section in [] if finished(text) else re.split(r"^(?=## )", text, flags=re.MULTILINE):
                if re.search(r"(?:parkio-prod-compose\.sh|\$w) (--\S+ )*(up -d|run --rm|create )", section):
                    with self.subTest(document=name, section=section.split("\n", 1)[0]):
                        self.assertRegex(section, r"DOCKER_CONFIG|#commands-on-the-production-host|#6-fetch-the-images-and-rehearse")
                for block in re.findall(r"^ *```bash\n(.*?)^ *```", section, re.MULTILINE | re.DOTALL):
                    if re.search(r"(?s)(\.sh|\$w) stop .*(\.sh|\$w) (run|up) ", block):
                        with self.subTest(document=name, block=block[:120]):  # a refusal must come before the stop
                            self.assertRegex(block, r"--dry-run up [^&]*&& \S+ stop ")

    def test_new_alert_rules_go_live_only_on_purpose(self):
        """A start of Prometheus loads them. Whoever copies a block has run all of it before reading on."""
        starts = []
        for path in sorted(OPERATIONS.rglob("*.md")):
            parts = re.split(r"(?m)^ *```.*$", read(path).replace("\r", ""))
            for above, block in zip(parts[::2], parts[1::2]):
                if re.search(r"(?:restart|up -d)\b.*[ -]prometheus\b", block):
                    starts.append(path.name)
                    with self.subTest(page=path.name):
                        self.assertIn("owner's yes", above.strip().rsplit("\n\n", 1)[-1])
                        self.assertNotRegex(block, r"(?:restart|up -d)\b.*[ -](?:blackbox-exporter|caddy|alertmanager)\b")
        self.assertTrue(starts)

    def test_a_sum_of_the_consumer_lag_leaves_out_partitions_without_an_offset(self):
        # kafka-exporter gives -1 for them: a plain sum is not 0 when nothing waits, and can be 0 when something does.
        for name in documents():
            with self.subTest(page=name):
                self.assertNotRegex(read(ROOT / name), r"sum(?: by \([^)]*\))? ?\(\s*kafka_consumergroup_lag")

    def test_every_secret_of_production_has_a_row_that_says_how_it_is_changed(self):
        page = read(OPERATIONS / "runbooks/secret-expiration.md")
        files = re.findall(r"^docker/\S+\.yml", read(ROOT / "docker/compose.production.files"), re.MULTILINE)
        # The example env file as well: no container reads the passphrase of the backups.
        named = {secret for name in files + ["docker/.env.azure-hosted-beta.example"] for secret in re.findall(
            r"(?m)(?:\$\{|^(?:# *)?)(\w+?(?:PASSWORD|PASSPHRASE|SECRET|(?<!LOG_)TOKEN|API_KEY|HMAC_KEY|KEY_PEM|WEBHOOK_URL|HEARTBEAT_URL))\b",
            read(ROOT / name))}
        self.assertGreater(len(named), 30)
        self.assertEqual(set(), {secret for secret in named if f"`{secret}`" not in page})

    def test_no_pin_record_says_what_is_still_to_come(self):
        # Nobody goes back to a record after the release. What ran is in docs/releases/README.md.
        for path in sorted((ROOT / "docs/releases").glob("pin-evidence-*.md")):
            with self.subTest(record=path.name):
                self.assertNotRegex(read(path), r"\| (?:merge \| pending|deploy \| not deployed: deploying)")

    def test_a_list_that_starts_the_databases_names_them_all(self):
        """The drills stop at the first database that is not there."""
        databases = set(re.findall(r"container_name: parkio-(postgres-[\w-]+)", read(ROOT / "docker/docker-compose.yml")))
        self.assertGreater(len(databases), 5)
        for name in documents():
            for command in re.findall(r"\bup -d\b(?:[^\n]*\\\n)+[^\n]*", read(ROOT / name).replace("\r", "")):
                started = set(re.findall(r"\bpostgres-[\w-]+", command))
                if len(started) > 1:
                    with self.subTest(page=name):
                        self.assertEqual(databases, started)

    def test_a_page_that_starts_the_whole_local_stack_leaves_out_the_host_exporter(self):
        """With Docker Desktop node-exporter cannot start, and Compose then starts nothing."""
        starts = []
        for name in documents():
            text = read(ROOT / name).replace("\r", "")
            blocks = "".join(re.findall(r"(?ms)^ *```\w*\n(.*?)^ *```", text)).replace("\\\n", " ")
            # No service is named after the options, so all of them start.
            if not finished(text) and not name.startswith("benchmarks/reports/") \
                    and re.search(r"(?m)^ *docker compose\b.* up(?: +-{1,2}\S+(?:=\S+)?| +node-exporter=0)* *(?:#.*)?$", blocks):
                starts.append(name)
                with self.subTest(page=name):
                    self.assertIn("--scale node-exporter=0", text)
        self.assertGreater(len(starts), 3)

    def test_a_changed_setting_is_applied_by_recreating_the_container(self):
        # `docker compose restart` keeps the environment of the existing container.
        for name in documents():
            path = ROOT / name
            for paragraph in prose_paragraphs(read(path)):
                if re.search(r"\b(set|restore|change)\b[^.]*\b(PARKIO_[A-Z0-9_]+\s*=|env overlay)", paragraph, re.IGNORECASE) \
                        and re.search(r"\brestart", paragraph, re.IGNORECASE) \
                        and "PARKIO_SLACK_BIZ_" not in paragraph:  # a systemd unit, which reads its file at each start
                    with self.subTest(document=name, paragraph=paragraph[:120]):
                        self.assertRegex(paragraph.lower(), r"recreat|not a restart|restart keeps|force-recreate")


if __name__ == "__main__":
    unittest.main()
