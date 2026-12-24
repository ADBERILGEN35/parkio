#!/usr/bin/env python3
"""The path filters of the long checks cover what those checks read.

A filter that misses a file lets a break through without a run, and one that names too much makes every pull request
wait. So the files that a workflow's steps, its scripts, Compose files and Dockerfiles name are compared with the
filter: a new name must be in the filter, or in this file with the reason why it is not.
"""
import json
import posixpath
import re
import subprocess
import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import ci_gate  # noqa: E402

ROOT = ci_gate.ROOT
WORKFLOWS = ci_gate.load_workflows()
POLICY = json.loads(ci_gate.POLICY.read_text(encoding="utf-8"))
TOKEN = re.compile(r"[\w.*/@-]+")
SCRIPT = re.compile(r"\.(sh|envsh|py|mjs|cjs|js)$")
COMPOSE = re.compile(r"(^|/)(docker-)?compose[^/]*\.ya?ml$")
DOCKERFILE = re.compile(r"(^|/)Dockerfile$")
SLASH_COMMENTS = re.compile(r"\.(mjs|cjs|js|ts|tsx|java)$")


def listed(*paths):
    output = subprocess.run(["git", "ls-files", "-z", "--", *paths], cwd=ROOT, capture_output=True, check=True).stdout
    return output.decode("utf-8").split("\0")[:-1]


FILES = set(listed())
FOLDERS = {}
for _file in FILES:
    for _slash in re.finditer("/", _file):
        FOLDERS.setdefault(_file[:_slash.start()], set()).add(_file)


def code_of(name, text):
    """The text without comments, with @ for each variable, and once more with quoted parts joined: "a" / "b", ("a", "b"), "a"/b."""
    comment = re.compile(r"^\s*(//|/?\*).*|\s//\s.*" if SLASH_COMMENTS.search(name) else r"^\s*#.*|\s#\s.*")
    text = "\n".join(comment.sub("", line) for line in text.splitlines())
    text = re.sub(r"\$\{[^}]*\}|\$\w+", "@", text)
    return text + "\n" + re.sub(r"""["']\s*[,/]\s*["']|(?<=[\w@])["']/(?=[\w@])""", "/", text)


def named(name, text=None):
    """{repository file: whether it is named itself, not only by its folder or a glob} for the code of one file."""
    text = code_of(name, (ROOT / name).read_text(encoding="utf-8", errors="replace") if text is None else text)
    if name.endswith(".py"):
        text += "\n" + "\n".join(f"{module}.py" for module in re.findall(r"^\s*(?:from|import)\s+(\w+)", text, re.M))
    found = {}
    for token in set(TOKEN.findall(text)):
        token = token.rstrip(".")
        if token.startswith("/") or not re.search(r"\w", token):  # "/" starts a path in a container or on a host
            continue
        from_root = posixpath.normpath(re.sub(r"^([@.]+/)+", "", token))
        for path in {from_root, posixpath.normpath(posixpath.join(posixpath.dirname(name), token))}:
            if path in FILES:
                found[path] = True
            elif "/" in token and path in FOLDERS:
                found.update({file: found.get(file, False) for file in FOLDERS[path]})
            elif "*" in token and "/" in token.strip("*/") and not path.startswith(".."):
                rule = ci_gate.glob_regex(path)
                found.update({file: found.get(file, False) for file in FILES if rule.match(file)})
    return found


def reads(workflow, stop=()):
    """{repository file: the files that name it}, from a workflow's steps on through the files they name."""
    definition = WORKFLOWS[workflow]
    steps = [value for job in definition["jobs"].values() for step in job["steps"]
             for value in (step.get("run"), step.get("with"), step.get("env"))]
    found, followed = {}, set(stop)
    waiting = [(f".github/workflows/{workflow}", "\n".join(map(str, [*steps, definition.get("env")])))]
    while waiting:
        name, text = waiting.pop()
        for file, itself in named(name, text).items():
            if itself and file not in followed and any(kind.search(file) for kind in (SCRIPT, COMPOSE, DOCKERFILE)):
                followed.add(file)
                waiting.append((file, None))
            found.setdefault(file, set()).add(name)
    return found


def scope(workflow, step="scope", job="detect"):
    """The rule of a detect job (scripts/ci/detect_path_scope.sh): does a change of this path alone start the work?"""
    job = WORKFLOWS[workflow]["jobs"][job]
    env = {**job.get("env", {}), **next(entry for entry in job["steps"] if entry.get("id") == step).get("env", {})}
    counted, ignored = re.compile(env["PATH_REGEX"]), re.compile(env.get("IGNORE_REGEX") or "$^")
    return lambda path: bool(counted.search(path)) and not ignored.search(path)


def paths_of(workflow, event="pull_request"):
    triggers = WORKFLOWS[workflow].get("on", WORKFLOWS[workflow].get(True))  # YAML 1.1 reads the key `on` as true
    return triggers[event]["paths"]


def required(*changed):
    return set(ci_gate.required_checks(WORKFLOWS, POLICY, "api", list(changed))[0])


class PathFilterTest(unittest.TestCase):
    maxDiff = None


class NamedFiles(PathFilterTest):
    def test_a_file_is_found_however_the_code_puts_its_name_together(self):
        file = "docs/operations/alerting.md"
        for script, code in (("x.sh", f"cat {file}"), ("x.sh", f'cat "$ROOT/{file}"'), ("x.sh", f'cat "$ROOT"/{file}'),
                             ("x.sh", f'cat "${{ROOT}}"/"{file}"'), ("x.sh", f"cat '../'{file}"),
                             ("x.sh", 'cat "$ROOT/docs"/operations/alerting.md'),
                             ("x.py", 'open(ROOT / "docs" / "operations" / "alerting.md")'),
                             ("x.mjs", "readFileSync(path.join(root, 'docs', 'operations/alerting.md'))")):
            with self.subTest(code=code):
                self.assertTrue(named(f"scripts/{script}", code_of(script, code)).get(file))

    def test_a_script_is_followed_also_when_its_folder_was_named_first(self):
        # Which of the two comes first is up to the order of a set, and that differs from run to run.
        names = {".github/workflows/w.yml": {"scripts/a.sh": False, "scripts/b.sh": True},
                 "scripts/b.sh": {"scripts/a.sh": True}, "scripts/a.sh": {"docs/a.md": True}}
        with mock.patch.dict(WORKFLOWS, {"w.yml": {"jobs": {}}}), \
                mock.patch.dict(globals(), named=lambda name, text=None: names[name]):
            self.assertEqual(reads("w.yml"), {"scripts/a.sh": {".github/workflows/w.yml", "scripts/b.sh"},
                                              "scripts/b.sh": {".github/workflows/w.yml"}, "docs/a.md": {"scripts/a.sh"}})


class StackFilters(PathFilterTest):
    """The three checks that build the images and start the Compose stack (18 to 27 minutes each)."""

    STACKS = ("chaos-validation.yml", "runtime-validation.yml", "performance-smoke.yml")
    PINS = listed("docker/docker-compose.*release-pin*.yml")
    MINIO_PINS = "scripts/ci/assert-minio-image-pins.sh"
    # Files that a stack names and no filter lists.
    LEFT_OUT = {
        MINIO_PINS: "a text check of a second; Workflow security runs it on its change",
        "frontend/apps/web/Dockerfile": "the web image: Security CI builds and scans it on a change under frontend/",
        "gradlew": "a source of the images, like services/*/src: Security CI builds and scans what it reaches",
        "gradle/wrapper/gradle-wrapper.properties": "the Gradle that builds the jars: Backend CI runs it on every change",
    }

    def test_a_release_pin_or_a_document_starts_no_stack(self):
        # The stacks build their images. The pin files name the images of a release, and no stack loads one.
        self.assertGreaterEqual(len(self.PINS), 5)
        for path in (*self.PINS, "docker/README.md", "docker/minio/README.md"):
            with self.subTest(path=path):
                self.assertEqual(required(path) & set(self.STACKS), set())

    def test_the_checks_that_read_the_release_pins_still_run(self):
        for path in self.PINS:
            with self.subTest(path=path):
                self.assertLessEqual({"candidate-provenance-acceptance.yml", "registry-pull-recovery.yml",
                                      "invite-production-deploy.yml"}, required(path))

    def test_every_other_file_under_docker_starts_the_stacks(self):
        for path in (*listed("docker"), "docker/new/config.yml", "docker/docker-compose.new.yml"):
            if path not in self.PINS and not path.endswith(".md"):
                with self.subTest(path=path):
                    self.assertLessEqual(set(self.STACKS), required(path))

    def test_every_file_a_stack_names_is_in_its_filter(self):
        missed = {}
        for stack in self.STACKS:
            found = reads(stack, stop={self.MINIO_PINS})
            for known in ("docker/docker-compose.apps.yml", "docker/prometheus/alerts.yml", "scripts/ci/gradle_ro_dep_cache.py",
                          "docker/grafana/provisioning/dashboards/dashboards.yml", "services/auth-service/Dockerfile"):
                self.assertIn(known, found)
            for file, names in found.items():
                # What only a Dockerfile names is a source of its image (LEFT_OUT, gradlew).
                if not ci_gate.filter_matches(file, paths_of(stack)) and not all(DOCKERFILE.search(name) for name in names):
                    missed.setdefault(file, set()).update(names)
        self.assertEqual({file: names for file, names in missed.items() if file not in self.LEFT_OUT}, {},
                         "named by a stack: list it in the pull_request paths, or here with the reason")
        self.assertEqual(sorted(missed), sorted(self.LEFT_OUT))


class AlertingFilters(PathFilterTest):
    """The configuration checks (12 minutes) and the delivery proof (13), which has a workflow of its own."""

    CHECKS, DELIVERY = "observability-validation.yml", "alerting-delivery.yml"
    # What these scripts name under docs/ is a link in a message, an alert or a docstring, or the folder they write to.
    LINKS = {"scripts/alertmanager_slack_preview.py", "scripts/lib/deploy-common.sh", "scripts/lib/disk-space.sh",
             "scripts/lib/parking-session-smoke-config.cjs", "scripts/lib/prod-nonroot-volume-gate.sh",
             "scripts/lib/recovery_evidence_bundle.py", "scripts/ops/verify-real-e2e-accounts.sh",
             "scripts/preflight-hosted-beta.sh", "scripts/restore-drill.sh",
             "scripts/test-alertmanager-slack-render.sh",
             "scripts/test_alertmanager_presentation.py"}

    def test_a_document_that_no_step_opens_starts_neither(self):
        for path in ("docs/operations/alerting.md", "docs/operations/new.md", "docs/architecture/production-readiness.md"):
            with self.subTest(path=path):
                self.assertEqual(required(path) & {self.CHECKS, self.DELIVERY}, set())

    def test_every_document_the_checks_open_starts_them(self):
        found = {file: names - self.LINKS for file, names in reads(self.CHECKS).items() if file.startswith("docs/")}
        self.assertTrue(found["docs/operations/wp-06-01-operational-readiness-production-governance.md"])
        missed = {file: names for file, names in found.items()
                  if names and not ci_gate.filter_matches(file, paths_of(self.CHECKS))}
        self.assertEqual(missed, {}, "named by the checks: list it in both paths, or its script in LINKS")

    def test_every_file_the_delivery_proof_names_starts_it(self):
        found = reads(self.DELIVERY)
        self.assertLessEqual({"docker/prometheus/alerts.yml", "docker/alertmanager/render-config.sh",
                              "docker/docker-compose.alerting-acceptance.yml", "scripts/alerting-acceptance-receiver.py"},
                             found.keys())
        missed = {file: names for file, names in found.items() if not ci_gate.filter_matches(file, paths_of(self.DELIVERY))}
        self.assertEqual(missed, {}, "named by the delivery proof: list it in both paths")

    def test_a_change_of_an_alerting_workflow_starts_the_checks(self):
        # Their step scripts/test_alerting_workflow_safety.py reads all three.
        for workflow in (self.CHECKS, self.DELIVERY, "alerting-operator-acceptance.yml"):
            self.assertIn(self.CHECKS, required(f".github/workflows/{workflow}"), workflow)

    def test_a_push_and_a_pull_request_start_them_alike(self):
        for workflow in (self.CHECKS, self.DELIVERY):
            self.assertEqual(paths_of(workflow, "push"), paths_of(workflow), workflow)


class RecoveryDrillFilter(PathFilterTest):
    """The disposable full-recovery drill (13 to 17 minutes)."""

    def test_a_migration_of_every_database_that_it_restores_starts_it(self):
        script = (ROOT / "scripts/recovery-drill.sh").read_text(encoding="utf-8")
        databases = re.search(r"^PG_SERVICES=\(([^)]+)\)", script, re.M).group(1).split()
        self.assertGreaterEqual(len(databases), 10)
        for database in databases:
            folder = f"services/{database.removeprefix('postgres-')}-service/src/main/resources/db/migration"
            with self.subTest(database=database):
                self.assertTrue(listed(folder))
                self.assertIn("recovery-drill.yml", required(f"{folder}/V999__new.sql"))


class IntegrationScope(PathFilterTest):
    """Backend integration tests (Testcontainers, 12 to 16 minutes): the scope step of the detect job."""

    IN_SCOPE = staticmethod(scope("backend-integration.yml"))
    TAG = '@Tag("integration")'

    def test_a_release_pin_a_document_or_an_alert_rule_starts_no_integration_test(self):
        for path in (*StackFilters.PINS, "docker/README.md", "docker/minio/README.md", "docker/prometheus/alerts.yml"):
            with self.subTest(path=path):
                self.assertFalse(self.IN_SCOPE(path))

    def test_everything_else_under_these_folders_starts_them(self):
        for path in ("services/auth-service/src/main/resources/application.yml", "services/new-service/Dockerfile",
                     "platform/parkio-platform/build.gradle.kts", "tools/dlt-redrive/x", "buildSrc/x", "gradle/libs.versions.toml",
                     "gradlew", "docker/docker-compose.yml", "docker/minio/Dockerfile", "docker/docker-compose.new.yml",
                     "docker/new/config.yml", "scripts/notifications-switch-resync.sh",
                     "scripts/ci/integration_shards.py", ".github/workflows/backend-integration.yml"):
            with self.subTest(path=path):
                self.assertTrue(self.IN_SCOPE(path))

    def test_every_file_an_integration_test_names_is_in_scope(self):
        sources = {file: (ROOT / file).read_text(encoding="utf-8") for file in FILES
                   if re.search(r"/src/test(Fixtures)?/.*\.java$", file)}
        tagged = {file for file, text in sources.items() if self.TAG in text}
        self.assertGreater(len(tagged), 100)
        while more := {file for file in sources.keys() - tagged  # the tag is inherited
                       if {posixpath.basename(parent)[:-5] for parent in tagged}
                       & set(re.findall(r"\bextends\s+(\w+)", sources[file]))}:
            tagged |= more
        classes = {(file.split("/src/")[0], posixpath.basename(file)[:-5]): file for file in sources}
        tagged |= {classes[name] for file in tagged  # it may borrow from a unit test of its module
                   for name in ((file.split("/src/")[0], word) for word in re.findall(r"\b[A-Z]\w+", sources[file]))
                   if name in classes}
        missed, seen = {}, set()
        for file, text in sources.items():
            if re.search(r"@(Parameterized)?Test\b", text) and file not in tagged:
                continue  # a unit test: Backend CI runs it on every pull request
            for name in named(file, text):
                seen.add(name)
                if not self.IN_SCOPE(name):
                    missed.setdefault(name, []).append(file)
        self.assertLessEqual({"docker/docker-compose.yml", "scripts/notifications-switch-resync.sh",
                              "scripts/azure/sql/managed-parking-public-census.sql",
                              "docs/architecture/event-fixtures/NotificationsSwitchChanged.json"}, seen)
        self.assertEqual(missed, {}, "read by integration tests: PATH_REGEX in backend-integration.yml must match it")

    def test_only_other_services_and_docker_leave_the_timing_class_out(self):
        timing = scope("backend-integration.yml", "timing")
        others = {path.split("/")[1] for path in listed("services/*/build.gradle.kts")} - {"auth-service"}
        left_out = {path for path in (*FILES, "services/new-service/Dockerfile") if self.IN_SCOPE(path) and not timing(path)}
        self.assertEqual({path.split("/")[0] for path in left_out}, {"docker", "services"})
        self.assertEqual({path.split("/")[1] for path in left_out if path.startswith("services/")}, others)
        # The class starts auth-service, which is built from no other service. Tests of that module read docker/, but
        # neither this one nor a helper that it could be started with.
        self.assertNotIn('":services:', (ROOT / "services/auth-service/build.gradle.kts").read_text(encoding="utf-8"))
        readers = {file for file in listed("services/auth-service/src") if file.endswith(".java") and left_out & named(file).keys()}
        self.assertIn("InviteOperatorTokenPolicyTest.java", {posixpath.basename(file) for file in readers})
        self.assertEqual([file for file in sorted(readers) if "AccountExistenceTiming" in file
                          or not re.search(r"@(Parameterized)?Test\b", (ROOT / file).read_text(encoding="utf-8"))], [])


class JavaAnalysisScope(PathFilterTest):
    """CodeQL for Java (7 to 11 minutes: it builds the backend): the step `java` of Security CI's selection job."""

    IN_SCOPE = staticmethod(scope("security-ci.yml", "java", job="select"))

    def test_every_source_and_build_file_of_the_backend_starts_it(self):
        build = {file for file in FILES if re.search(r"\.(java|kts?|gradle)$|^gradle", file)}
        self.assertGreater(len(build), 3000)
        self.assertEqual({file.split("/")[0] for file in build} & {"platform", "services", "tools", "buildSrc", "gradle"},
                         {"platform", "services", "tools", "buildSrc", "gradle"})
        for path in (*build, *listed("services", "platform", "tools"), "services/new-service/src/main/resources/x.xml",
                     "platform/parkio-platform/src/main/resources/x.xml", "tools/dlt-redrive/src/main/resources/x.xml",
                     "buildSrc/src/main/resources/x.properties",
                     "new-module/src/main/java/A.java", "new-module/build.gradle", "scripts/New.kt",
                     "scripts/ci/detect_path_scope.sh", ".github/workflows/security-ci.yml"):
            if not self.IN_SCOPE(path):
                self.fail(f"{path}: PATH_REGEX of the step `java` in security-ci.yml must match it")

    def test_a_change_without_java_does_not(self):
        for path in ("frontend/apps/web/src/main.tsx", "frontend/pnpm-lock.yaml", "web/marketing/index.html",
                     "docs/operations/alerting.md", "docker/docker-compose.yml", "docker/prometheus/alerts.yml",
                     "scripts/deploy-hosted-beta.sh", ".github/workflows/frontend-ci.yml"):
            with self.subTest(path=path):
                self.assertFalse(self.IN_SCOPE(path))


class WebScope(PathFilterTest):
    """Frontend CI: PATH_REGEX of the detect job, and the same list as `paths` of the push trigger."""

    IN_SCOPE = staticmethod(scope("frontend-ci.yml"))
    # What Vitest and Playwright load. The scripts beside them are run by other workflows, with their own filters.
    TESTED = re.compile(r"^(frontend/(apps/web/(src|e2e|a11y|acceptance|vite-plugins)/|apps/web/[^/]+\.ts$|packages/)"
                        r"|web/marketing/|scripts/(serve|validate)-marketing-site\.mjs$)")
    CODE = re.compile(r"\.(ts|tsx|mjs|cjs|js)$")

    def test_every_file_that_the_web_tests_name_is_in_scope(self):
        # Runtime validation ran these tests too, on every change under docker/, until it left them to Frontend CI.
        outside = {}
        for file in FILES:
            if self.TESTED.search(file) and self.CODE.search(file):
                for name in named(file):
                    if not name.startswith("frontend/"):
                        outside.setdefault(name, set()).add(file)
        self.assertLessEqual({"docker/caddy/Caddyfile", ".github/workflows/release.yml",
                              "scripts/serve-marketing-site.mjs", "web/marketing/index.html"}, outside.keys())
        self.assertEqual({name: files for name, files in outside.items() if not self.IN_SCOPE(name)}, {},
                         "read by web tests: PATH_REGEX and the push paths in frontend-ci.yml must match it")

    def test_only_a_change_of_phone_files_skips_the_browser_suites(self):
        browsers = scope("frontend-ci.yml", "web")
        for path in (*FILES, "frontend/new", "frontend/apps/new/x.ts", "frontend/apps/mobile-new/x.ts", "web/marketing/new"):
            phone = path.startswith(("frontend/apps/mobile/", "frontend/apps/mobile-v2/"))
            self.assertEqual(browsers(path), self.IN_SCOPE(path) and not phone, path)

    def test_no_browser_suite_reads_a_phone_file(self):
        phone = re.compile(r"\bmobile-v2\b|\bapps/mobile\b|@parkio/mobile\b")
        readers = {file for file in FILES if self.TESTED.search(file) and self.CODE.search(file)
                   and phone.search(code_of(file, (ROOT / file).read_text(encoding="utf-8")))}
        # Vitest runs this one, and its job runs for phone files too.
        self.assertEqual(readers, {"frontend/apps/web/src/appLinks.test.ts"})

    def test_a_push_and_a_pull_request_have_the_same_scope(self):
        for path in (*FILES, "frontend/new", "web/marketing/new"):
            self.assertEqual(ci_gate.filter_matches(path, paths_of("frontend-ci.yml", "push")), self.IN_SCOPE(path), path)


class PhoneFilter(PathFilterTest):
    """Mobile CI. Phone tests compare their texts and links with files of the web app and of the landing page."""

    def test_every_file_that_the_phone_apps_name_starts_it(self):
        read = {}
        for file in listed("frontend/apps/mobile", "frontend/apps/mobile-v2", "frontend/packages"):
            if re.search(r"\.(ts|tsx|mjs|cjs|js|json)$", file):
                for name in named(file):
                    if "/" in name:  # without a folder it is the app's own, like gradlew
                        read.setdefault(name, set()).add(file)
        self.assertLessEqual({"frontend/apps/web/src/pages/RegisterPage.tsx",
                              "frontend/apps/web/src/i18n/locales/tr/parking.json"}, read.keys())
        missed = {name: files for name, files in read.items() if not ci_gate.filter_matches(name, paths_of("mobile-ci.yml"))}
        self.assertEqual(missed, {}, "read by phone tests: list it in both paths of mobile-ci.yml")

    def test_a_push_and_a_pull_request_start_it_alike(self):
        self.assertEqual(paths_of("mobile-ci.yml", "push"), paths_of("mobile-ci.yml"))


class BrowserSuites(PathFilterTest):
    """Frontend CI's browser job: a condition that names no part of its matrix would skip a suite in a green job."""

    JOBS = WORKFLOWS["frontend-ci.yml"]["jobs"]
    ELSEWHERE = {"e2e", "e2e:ui",  # by hand
                 "e2e:real", "e2e:map-engines"}  # frontend-real-e2e.yml, web-map-engines.yml

    def test_every_step_after_the_browser_belongs_to_one_part_and_no_part_is_empty(self):
        parts, steps = self.JOBS["e2e-regression"]["strategy"]["matrix"]["suite"], self.JOBS["e2e-regression"]["steps"]
        browser = next(number for number, step in enumerate(steps) if step.get("id") == "browser")
        *suites, results = steps[browser + 1:]
        self.assertEqual(results["if"], "${{ failure() }}")
        used = set()
        for step in suites:
            with self.subTest(step=step["name"]):
                part = re.fullmatch(r"\$\{\{ !cancelled\(\) && steps\.browser\.outcome == 'success' "
                                    r"&& matrix\.suite == '(\w+)' \}\}", step["if"]).group(1)
                self.assertIn(part, parts)
                used.add(part)
        self.assertEqual(used, set(parts))

    def test_every_browser_suite_of_the_web_app_runs_once(self):
        scripts = json.loads((ROOT / "frontend/apps/web/package.json").read_text(encoding="utf-8"))["scripts"]
        suites = {name for name, command in scripts.items() if "playwright test" in command} - self.ELSEWHERE
        self.assertGreaterEqual(len(suites), 13)
        run = [line for job in self.JOBS.values() for step in job["steps"] for line in step.get("run", "").splitlines()]
        for suite in sorted(suites):
            with self.subTest(suite=suite):
                self.assertEqual(sum(f"--filter @parkio/web {suite} " in f"{line} " for line in run), 1)
        self.assertEqual([line for line in run if "playwright test" in line], [], "run it by a script of package.json")

    def test_every_browser_suite_counts_the_tests_that_ran(self):
        # `playwright test` alone is green when every test is skipped.
        scripts = json.loads((ROOT / "frontend/apps/web/package.json").read_text(encoding="utf-8"))["scripts"]
        for name, command in scripts.items():
            runs = command.count("playwright test")
            if not runs or name in self.ELSEWHERE - {"e2e:map-engines"}:
                continue
            with self.subTest(suite=name):
                reports = re.findall(r"\bPLAYWRIGHT_JSON_OUTPUT_NAME=(\S+) playwright test\b[^;&]* --reporter=list,json\b", command)
                self.assertEqual(len(set(reports)), runs, "each run writes a report of its own")
                for report in reports:
                    self.assertRegex(command, rf"(?:&&|;) node scripts/assert-playwright-report\.mjs {re.escape(report)} "
                                              r"--project \S+ --min [1-9]\d*(?: &&|$)")

    def test_each_suite_keeps_its_results(self):
        # Playwright empties its output folder first, and the job uploads the results of every suite at its end.
        scripts = json.loads((ROOT / "frontend/apps/web/package.json").read_text(encoding="utf-8"))["scripts"]
        commands = [scripts[name] for name in scripts if name not in self.ELSEWHERE]
        commands += [step.get("run", "") for step in self.JOBS["e2e-regression"]["steps"]]
        folders = [re.findall(r"--output=(\S+)", command) for command in commands
                   if "playwright test" in command and "playwright.a11y.config.ts" not in command]  # sets its folders itself
        self.assertEqual([found for found in folders if len(found) != 1], [])
        self.assertEqual(len({found[0] for found in folders}), len(folders))

    def test_the_summary_holds_each_job_to_the_scope_that_starts_it(self):
        held = {}
        for step in self.JOBS["summary"]["steps"]:
            if "path_filtered_summary_gate.sh" in step.get("run", ""):
                for job in re.findall(r"needs\.([\w-]+)\.result", step["env"]["WORK_RESULTS"]):
                    held[job] = step["env"]["RUN"]
        self.assertEqual(held, {"frontend-build": "${{ needs.detect.outputs.run }}",
                                "e2e-regression": "${{ needs.detect.outputs.web }}"})
        self.assertEqual({job: self.JOBS[job]["if"] for job in held},
                         {"frontend-build": "needs.detect.outputs.run == 'true'",
                          "e2e-regression": "needs.detect.outputs.web == 'true'"})


if __name__ == "__main__":
    unittest.main()
