#!/usr/bin/env python3
"""What the Gradle builds get: the Gradle distribution, Maven Central's copy, and in an image build the sources.

How Gradle itself behaves with the copy is tested in test_gradle_dependency_retry.py.

    python3 -m unittest scripts/ci/test_gradle_supply.py
"""
from __future__ import annotations

import os
import re
import subprocess
import tempfile
import unittest
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
WORKFLOWS = ROOT / ".github" / "workflows"
INIT_SCRIPT = ROOT / "gradle" / "maven-central-mirror.init.gradle.kts"
ON_THE_RUNNER = "bash gradle/maven-central-mirror.sh"
FOR_IMAGE_BUILDS = "python3 scripts/ci/gradle_ro_dep_cache.py stage "


class DistributionTest(unittest.TestCase):
    def test_each_wrapper_checks_the_distribution_it_downloads(self):
        files = subprocess.run(["git", "-C", str(ROOT), "ls-files", "*gradle-wrapper.properties"], check=True,
                               capture_output=True, text=True).stdout.splitlines()
        self.assertLessEqual({"gradle/wrapper/gradle-wrapper.properties",
                              "frontend/apps/mobile-v2/android/gradle/wrapper/gradle-wrapper.properties"}, set(files))
        for file in files:
            with self.subTest(file=file):
                text = (ROOT / file).read_text(encoding="utf-8")
                properties = dict(line.split("=", 1) for line in text.splitlines() if "=" in line)
                self.assertRegex(properties["distributionUrl"],
                                 r"^https\\://services\.gradle\.org/distributions/gradle-[^/]+-bin\.zip$")
                # Gradle publishes the value beside the archive, as <distributionUrl>.sha256.
                self.assertRegex(properties.get("distributionSha256Sum", ""), r"^[0-9a-f]{64}$")


@unittest.skipUnless(os.name == "posix", "runs the scripts with the runner's bash")
class MirrorScriptTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory(prefix="maven-central-mirror-")
        self.addCleanup(folder.cleanup)
        self.work = Path(folder.name)
        (self.work / "bin").mkdir()

    def stand_in(self, path: str, script: str) -> None:
        (self.work / path).write_text(f"#!/usr/bin/env bash\n{script}\n", encoding="utf-8")
        (self.work / path).chmod(0o755)

    def run_script(self, script: str, *arguments: str, **settings: str) -> str:
        env = {**os.environ, "PATH": f"{self.work / 'bin'}{os.pathsep}{os.environ['PATH']}", **settings}
        done = subprocess.run(["bash", str(ROOT / "gradle" / script), *arguments], cwd=self.work, env=env, text=True,
                              stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=60)
        self.assertEqual(done.returncode, 0, done.stdout)
        return done.stdout

    def test_gradle_gets_the_script_when_the_copy_answers(self):
        self.stand_in("bin/curl", f'echo "$*" > "{self.work}/asked"')
        home = self.work / "home"
        self.run_script("maven-central-mirror.sh", GRADLE_USER_HOME=str(home))
        self.assertEqual((home / "init.d" / INIT_SCRIPT.name).read_bytes(), INIT_SCRIPT.read_bytes())
        # It asks the address that the script gives to Gradle.
        address = (self.work / "asked").read_text(encoding="utf-8").split()[-1]
        copy, _, file = address.partition("junit/junit/")
        self.assertTrue(file)
        self.assertIn(f'= "{copy}"\n', INIT_SCRIPT.read_text(encoding="utf-8"))

    def test_the_job_goes_on_without_the_script_when_the_copy_does_not_answer(self):
        self.stand_in("bin/curl", "exit 22")
        output = self.run_script("maven-central-mirror.sh", str(self.work / "home"))
        self.assertIn("does not answer, so Gradle reads Maven Central itself", output)
        self.assertFalse((self.work / "home").exists())

    def test_an_image_build_takes_the_script_from_its_context_only(self):
        self.stand_in("gradlew", 'ls "$GRADLE_USER_HOME/init.d" 2>/dev/null || echo "no init scripts"')
        settings = {"GRADLE_USER_HOME": str(self.work / "home"), "GRADLE_RO_DEP_CONTEXT": str(self.work / "context")}
        (self.work / "context").mkdir()
        self.assertEqual(self.run_script("image-build.sh", "help", **settings), "no init scripts\n")
        self.stand_in("bin/curl", "exit 0")
        self.run_script("maven-central-mirror.sh", str(self.work / "context"))
        self.assertEqual(self.run_script("image-build.sh", "help", **settings), f"{INIT_SCRIPT.name}\n")


class BuildContextTest(unittest.TestCase):
    """CI's stacks start with jars that the runner built from the whole checkout. The published images build theirs
    from what .dockerignore leaves, and a resource that it drops fails no build: only the running service misses it."""

    INPUTS = re.compile(r"(services|platform)/[^/]+/(src/main/.+|build\.gradle\.kts)|buildSrc/.+\.kts|[^/]+\.gradle\.kts"
                        r"|gradle/.+\.(kts|sh|toml|jar|properties)|gradlew|gradle\.properties")

    WILDCARDS = {"**/": "(.*/)?", "**": ".*", "*": "[^/]*", "?": "[^/]"}

    def rules(self, text: str) -> list:
        """(keeps, pattern) of each line of a .dockerignore."""
        found = []
        for line in (line.strip() for line in text.splitlines()):
            if not line or line.startswith("#"):
                continue
            pattern = line.lstrip("!").strip("/")
            self.assertNotRegex(pattern, r"[\[\\]|\*\*[^/]", "a pattern that this test cannot read")
            parts = re.split(r"(\*\*/|\*\*|\*|\?)", pattern)
            regex = "".join(self.WILDCARDS.get(part, re.escape(part)) for part in parts)
            found.append((line.startswith("!"), re.compile(regex)))
        return found

    @staticmethod
    def left_out(path: str, rules: list) -> bool:
        # A pattern that matches a folder takes everything in it. The last pattern that matches decides.
        parts = path.split("/")
        names = ["/".join(parts[:end]) for end in range(1, len(parts) + 1)]
        out = False
        for keeps, pattern in rules:
            if any(pattern.fullmatch(name) for name in names):
                out = not keeps
        return out

    def test_the_patterns_are_read_as_docker_reads_them(self):
        rules = self.rules("# comment\n\nout/\n*.sql\n**/build/\n**/.env.*\n!**/.env.*.example\nlogs/**\n")
        for path, expected in {"out/a": True, "services/out/a": False, "dump.sql": True, "services/a/V1__a.sql": False,
                               "build/a": True, "services/a/build/b/c": True, "services/a/build.gradle.kts": False,
                               "docker/.env.local": True, "docker/.env.local.example": False, "logs/a/b": True}.items():
            with self.subTest(path=path):
                self.assertEqual(self.left_out(path, rules), expected)

    def test_an_image_builds_from_every_file_that_a_jar_is_made_of(self):
        tracked = subprocess.run(["git", "-c", "core.quotePath=false", "ls-files"], cwd=ROOT, check=True,
                                 stdout=subprocess.PIPE).stdout.decode("utf-8").splitlines()
        inputs = [path for path in tracked if self.INPUTS.fullmatch(path)]
        self.assertGreater(len(inputs), 2000)
        rules = self.rules((ROOT / ".dockerignore").read_text(encoding="utf-8"))
        self.assertEqual([path for path in inputs if self.left_out(path, rules)][:10], [])


class WiringTest(unittest.TestCase):
    """The jobs that read the shared dependency cache ask the copy first, and nothing that gets published does."""

    # release.yml and the candidate builds make the published images, supply-chain.yml their SBOMs.
    PUBLISHING = ("release.yml", "supply-chain.yml", "candidate-images.yml", "candidate-publish.yml")

    @staticmethod
    def jobs():
        for path in sorted(WORKFLOWS.glob("*.yml")):
            for name, job in (yaml.safe_load(path.read_text(encoding="utf-8")).get("jobs") or {}).items():
                yield path.name, name, job.get("steps") or []

    @staticmethod
    def positions(steps: list, matches) -> list:
        return [index for index, step in enumerate(steps) if matches(step)]

    def test_every_job_with_the_shared_entry_or_a_gradle_call_asks_the_copy_first(self):
        found = set()
        for workflow, job, steps in self.jobs():
            if workflow in self.PUBLISHING:
                continue
            restores = self.positions(steps, lambda step: str(step.get("uses", "")).startswith("actions/cache/restore@")
                                      and step["with"]["key"].startswith("gradle-deps-"))
            calls = self.positions(steps, lambda step: re.search(r"\./gradlew |gradle/image-build\.sh ", step.get("run", "")))
            if not restores and not calls:
                continue
            with self.subTest(workflow=workflow, job=job):
                found.add(workflow)
                asks = self.positions(steps, lambda step: step.get("run", "").strip() == ON_THE_RUNNER
                                      or FOR_IMAGE_BUILDS in step.get("run", ""))
                self.assertEqual(len(asks), 1, "one step that lets Gradle ask the copy first")
                self.assertTrue(all(restore < asks[0] for restore in restores))
                if ON_THE_RUNNER in steps[asks[0]]["run"]:
                    # Directly after the entry, so before any step that may start Gradle, through a script as well.
                    self.assertTrue(all(asks[0] == restore + 1 for restore in restores))
                    self.assertTrue(all(asks[0] < call for call in calls))
        self.assertLessEqual({"backend-ci.yml", "backend-integration.yml", "security-ci.yml", "recovery-drill.yml",
                              "minio-upgrade-drill.yml", "chaos-validation.yml", "frontend-real-e2e.yml"}, found)

    def test_no_job_builds_every_service_image_at_once(self):
        # Ten Gradle builds at once need more memory than the runner has, and the job is lost (#510).
        # compose_image_identity.py and runtime validation build two at a time.
        at_once = {(workflow, step.get("name")) for workflow, _, steps in self.jobs() for step in steps
                   if re.search(r"\bup\b.*--build\b", step.get("run", "").replace("\\\n", " "))}
        # Only when somebody asks for the journeys, and the job goes on without the stack.
        self.assertEqual(at_once, {("staging-verification.yml", "Note journey capability")})

    def test_what_gets_published_reads_the_declared_repositories_only(self):
        for path in (*(WORKFLOWS / name for name in self.PUBLISHING),
                     *sorted((ROOT / ".github" / "actions").glob("candidate-*/action.yml"))):
            with self.subTest(path=path.relative_to(ROOT).as_posix()):
                text = path.read_text(encoding="utf-8")
                self.assertNotIn("maven-central-mirror", text)
                self.assertNotIn(FOR_IMAGE_BUILDS.strip(), text)

    def test_the_script_is_part_of_the_key_of_the_shared_entries(self):
        self.assertTrue(INIT_SCRIPT.name.endswith(".gradle.kts"))
        self.assertIn("hashFiles('**/*.gradle.kts', ", (WORKFLOWS / "backend-ci.yml").read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
