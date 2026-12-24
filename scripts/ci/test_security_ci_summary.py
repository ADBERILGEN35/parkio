#!/usr/bin/env python3
"""Security CI's gates fail closed (U08). The tests run the steps from security-ci.yml itself: the summary
gate, the container job's report requirement, and the library pass's blocking exit code."""
import json
import os
import re
import subprocess
import tempfile
import unittest
from pathlib import Path

import yaml

WORKFLOW = Path(__file__).resolve().parents[2] / ".github" / "workflows" / "security-ci.yml"
GATE = "Fail summary if a required gate failed"


def gate_step():
    steps = yaml.safe_load(WORKFLOW.read_text(encoding="utf-8"))["jobs"]["summary"]["steps"]
    return next(step for step in steps if step.get("name") == GATE)


def gate_script():
    return gate_step()["run"]


def run_gate(**results):
    env = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "SECRETS_RESULT": "success", "CODEQL_RESULT": "skipped",
           "DEPENDENCIES_RESULT": "success", "SELECT_RESULT": "success", "SELECT_ANY": "true",
           "CONTAINER_RESULT": "success", "CODEQL_ENABLED": "", **results}
    return subprocess.run(["bash", "-c", gate_script()], env=env, capture_output=True, text=True).returncode


class SummaryGateTest(unittest.TestCase):
    def test_every_gate_passing_passes(self):
        self.assertEqual(run_gate(), 0)

    def test_an_empty_selection_may_skip_the_container_scan(self):
        self.assertEqual(run_gate(SELECT_ANY="false", CONTAINER_RESULT="skipped"), 0)

    def test_a_skip_with_images_selected_fails(self):
        self.assertNotEqual(run_gate(SELECT_ANY="true", CONTAINER_RESULT="skipped"), 0)

    def test_a_failed_or_missing_selection_fails_even_when_the_scan_is_skipped(self):
        for select in ("failure", "cancelled", "skipped", ""):
            with self.subTest(select=select):
                self.assertNotEqual(run_gate(SELECT_RESULT=select, SELECT_ANY="", CONTAINER_RESULT="skipped"), 0)

    def test_a_failed_or_cancelled_scan_fails(self):
        for result in ("failure", "cancelled"):
            with self.subTest(result=result):
                self.assertNotEqual(run_gate(CONTAINER_RESULT=result), 0)

    def test_the_other_gates_still_fail_it(self):
        self.assertNotEqual(run_gate(SECRETS_RESULT="failure"), 0)
        self.assertNotEqual(run_gate(DEPENDENCIES_RESULT="failure"), 0)
        self.assertNotEqual(run_gate(CODEQL_RESULT="failure"), 0)

    def test_a_cancelled_gate_is_not_green(self):
        for gate in ("SECRETS_RESULT", "DEPENDENCIES_RESULT", "SELECT_RESULT", "CONTAINER_RESULT", "CODEQL_RESULT"):
            for enabled in ("true", ""):
                with self.subTest(gate=gate, enabled=enabled):
                    results = {"CODEQL_RESULT": "success" if enabled else "skipped", gate: "cancelled"}
                    self.assertNotEqual(run_gate(CODEQL_ENABLED=enabled, **results), 0)

    def test_codeql_may_be_skipped_only_while_it_is_switched_off(self):
        # The same variable decides in the codeql job. Without it here, every skip would pass.
        self.assertEqual(gate_step()["env"]["CODEQL_ENABLED"], "${{ vars.CODEQL_ENABLED }}")
        self.assertEqual(run_gate(CODEQL_ENABLED="false", CODEQL_RESULT="skipped"), 0)
        self.assertEqual(run_gate(CODEQL_ENABLED="true", CODEQL_RESULT="success"), 0)
        for result in ("skipped", "failure", "cancelled", ""):
            with self.subTest(result=result):
                self.assertNotEqual(run_gate(CODEQL_ENABLED="true", CODEQL_RESULT=result), 0)


class CodeqlLanguagesTest(unittest.TestCase):
    """A pull request without a Java, Kotlin or Gradle change has no Java analysis; everything else has both."""

    JAVASCRIPT = {"language": "javascript-typescript", "build-mode": "none"}
    JAVA = {"language": "java-kotlin", "build-mode": "autobuild"}

    def setUp(self):
        self.jobs = yaml.safe_load(WORKFLOW.read_text(encoding="utf-8"))["jobs"]

    def test_only_a_clear_no_leaves_java_out(self):
        # An empty answer (a renamed step, a selection that did not run) must not read as "no Java changed".
        codeql = self.jobs["codeql"]
        choice = re.fullmatch(r"\$\{\{ fromJSON\(needs\.select\.outputs\.java == 'false' && '([^']+)' \|\| '([^']+)'\) \}\}",
                              codeql["strategy"]["matrix"]["include"])
        self.assertIsNotNone(choice, codeql["strategy"]["matrix"])
        self.assertEqual([json.loads(languages) for languages in choice.groups()],
                         [[self.JAVASCRIPT], [self.JAVA, self.JAVASCRIPT]])
        self.assertEqual(codeql["needs"], "select")
        select = self.jobs["select"]
        self.assertEqual(select["outputs"]["java"], "${{ steps.java.outputs.run }}")
        (step,) = [step for step in select["steps"] if step.get("id") == "java"]
        self.assertEqual(step["run"], "bash scripts/ci/detect_path_scope.sh")
        self.assertEqual(step["env"]["EVENT_NAME"], "${{ github.event_name }}")

    def test_the_summary_says_that_java_was_left_out(self):
        (step,) = [step for step in self.jobs["summary"]["steps"] if step.get("name") == "Write summary"]
        self.assertEqual(step["env"]["JAVA"], "${{ needs.select.outputs.java }}")
        with tempfile.TemporaryDirectory() as folder:
            for java, said in (("false", True), ("true", False), ("", False)):
                with self.subTest(java=java):
                    summary = Path(folder, f"summary-{java}.md")
                    env = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "CODEQL_ENABLED": "true", "JAVA": java,
                           "CODEQL_RESULT": "success", "GITHUB_STEP_SUMMARY": str(summary)}
                    subprocess.run(["bash", "-c", step["run"]], env=env, check=True)
                    self.assertEqual("changes no Java, Kotlin or Gradle file" in summary.read_text(encoding="utf-8"), said)


class ImageBuildContextTest(unittest.TestCase):
    def test_the_trivy_database_stays_out_of_the_image_builds(self):
        # The images are built from the workspace. About 1.9 GB of database went into each build and its layer.
        cache = yaml.safe_load(WORKFLOW.read_text(encoding="utf-8"))["env"]["TRIVY_CACHE_DIR"]
        workspace = "${{ github.workspace }}/"
        self.assertTrue(cache.startswith(workspace), cache)
        folder = cache[len(workspace):].split("/")[0]
        ignored = (WORKFLOW.parents[2] / ".dockerignore").read_text(encoding="utf-8").splitlines()
        self.assertIn(f"{folder}/", ignored)
        self.assertEqual([line for line in ignored if line.startswith(f"!{folder}")], [])


class ScannerMountsTest(unittest.TestCase):
    def test_the_scanner_writes_only_its_reports_and_its_database(self):
        # Trivy is an image of somebody else. With the workspace writable it could change what later steps read.
        jobs = yaml.safe_load(WORKFLOW.read_text(encoding="utf-8"))["jobs"]
        scans = [step["run"] for job in jobs.values() for step in job["steps"] if '"${TRIVY_IMAGE}" \\\n' in step.get("run", "")]
        self.assertEqual(len(scans), 5)
        for scan in scans:
            with self.subTest(scan=scan[-300:]):
                mounts = re.findall(r'(?:-v|--volume|--mount)[ =]"?([^" ]+)', scan)
                self.assertEqual(sorted(mounts), ["${GITHUB_WORKSPACE}/trivy-reports:/work/trivy-reports",
                                                  "${GITHUB_WORKSPACE}:/work:ro",
                                                  "${TRIVY_CACHE_DIR}:/root/.cache/trivy"])
                self.assertRegex(scan, r'--output "?trivy-reports/trivy-')


REPORTS = "Require every scan report"
LIBRARY = "Block on high and critical library findings with a fix"
CRITICAL = "Block on critical image findings"
REPORT = "Scan image for high and critical findings"
SAVE = "Save the image for the scans"


def container_step(name):
    steps = yaml.safe_load(WORKFLOW.read_text(encoding="utf-8"))["jobs"]["container-images"]["steps"]
    return next(step["run"] for step in steps if step.get("name") == name)


class ContainerScanStepsTest(unittest.TestCase):
    """#266 review N2: a missing report and S1's library findings must fail the container job."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.dir = Path(self.tmp.name)

    def run_step(self, name, path_prefix=None):
        env = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "SERVICE": "x", "TRIVY_IMAGE": "trivy:test",
               "TRIVY_CACHE_DIR": str(self.dir), "GITHUB_WORKSPACE": str(self.dir)}
        if path_prefix:
            env["PATH"] = f"{path_prefix}:{env['PATH']}"
        return subprocess.run(["bash", "-c", container_step(name)], cwd=self.dir, env=env,
                              capture_output=True, text=True).returncode

    def test_every_report_present_passes_and_a_missing_or_empty_one_fails(self):
        names = ["trivy-image-x.txt", "trivy-image-x.sarif", "trivy-image-x-library.txt", "trivy-image-x-library.sarif"]

        folder = self.dir / "trivy-reports"
        folder.mkdir()

        def leave(present, empty=()):
            for old in folder.glob("trivy-image-*"):
                old.unlink()
            for name in present:
                (folder / name).write_text("" if name in empty else "report\n")
            return self.run_step(REPORTS)

        self.assertEqual(leave(names), 0)
        for missing in names:
            with self.subTest(missing=missing):
                self.assertNotEqual(leave([name for name in names if name != missing]), 0)
        self.assertNotEqual(leave(names, empty={"trivy-image-x-library.sarif"}), 0)

    def run_library_pass(self):
        # A fake docker plays Trivy with findings: it records its arguments, writes the report and exits
        # with --exit-code.
        bin_dir = self.dir / "bin"
        bin_dir.mkdir()
        fake = bin_dir / "docker"
        fake.write_text('#!/usr/bin/env bash\nprintf "%s\\n" "$@" >>calls.log\necho "--end--" >>calls.log\n'
                        'out=""; code=0\n'
                        'while [ $# -gt 0 ]; do case "$1" in --output) out="$2"; shift;; --exit-code) code="$2"; shift;; esac; shift; done\n'
                        'echo "HIGH finding with a fix" >"$out"\nexit "$code"\n')
        fake.chmod(0o755)
        code = self.run_step(LIBRARY, bin_dir)
        calls = [call.strip("\n").split("\n") for call in (self.dir / "calls.log").read_text().split("--end--\n") if call.strip()]
        return code, calls

    def test_library_findings_with_a_fix_fail_after_both_reports_are_written(self):
        code, _ = self.run_library_pass()

        self.assertNotEqual(code, 0)
        self.assertTrue((self.dir / "trivy-reports" / "trivy-image-x-library.txt").is_file())
        self.assertTrue((self.dir / "trivy-reports" / "trivy-image-x-library.sarif").is_file())

    def test_the_library_pass_keeps_the_s1_policy(self):
        """R2-2: library packages only, HIGH and CRITICAL with a fix, the ignore file, and SARIF blocks."""
        _, calls = self.run_library_pass()

        def value(call, flag):
            return call[call.index(flag) + 1] if flag in call else None

        self.assertEqual([value(call, "--format") for call in calls], ["table", "sarif"])
        for call in calls:
            with self.subTest(format=value(call, "--format")):
                self.assertEqual(value(call, "--pkg-types"), "library")
                self.assertEqual(value(call, "--severity"), "HIGH,CRITICAL")
                self.assertIn("--ignore-unfixed", call)
                self.assertEqual(value(call, "--ignorefile"), ".trivyignore.yaml")
                self.assertEqual(value(call, "--scanners"), "vuln")
        self.assertEqual([value(call, "--exit-code") for call in calls], ["0", "1"])

    def docker_calls(self, name):
        """Run an image step with ${{ matrix.service }} set to x and a fake docker; return its calls."""
        bin_dir = self.dir / "bin"
        bin_dir.mkdir(exist_ok=True)
        (self.dir / "calls.log").unlink(missing_ok=True)
        fake = bin_dir / "docker"
        fake.write_text('#!/usr/bin/env bash\nprintf "%s\\n" "$@" >>calls.log\necho "--end--" >>calls.log\n'
                        'out=""; code=0\n'
                        'while [ $# -gt 0 ]; do case "$1" in --output) out="$2"; shift;; --exit-code) code="$2"; shift;; esac; shift; done\n'
                        'if [ -n "$out" ]; then echo "CRITICAL finding with a fix" >"$out"; exit "$code"; fi\n')
        fake.chmod(0o755)
        script = container_step(name).replace("${{ matrix.service }}", "x")
        env = {"PATH": f"{bin_dir}:{os.environ.get('PATH', '/usr/bin:/bin')}", "SERVICE": "x", "TRIVY_IMAGE": "trivy:test",
               "TRIVY_CACHE_DIR": str(self.dir), "GITHUB_WORKSPACE": str(self.dir)}
        code = subprocess.run(["bash", "-c", script], cwd=self.dir, env=env, capture_output=True, text=True).returncode
        return code, [call.strip("\n").split("\n") for call in (self.dir / "calls.log").read_text().split("--end--\n") if call.strip()]

    def image_scan_calls(self, name):
        code, calls = self.docker_calls(name)
        return code, [call for call in calls if "image" in call]

    def test_every_scan_reads_the_saved_image_under_its_name(self):
        """Reports and Code Scanning alerts name what Trivy was given, so the file's path is the image's name."""
        self.assertEqual(self.docker_calls(SAVE), (0, [["save", "parkio/x:security-ci", "-o", "parkio/x:security-ci"]]))
        self.assertTrue((self.dir / "parkio").is_dir())
        for name, scans in ((REPORT, 1), (CRITICAL, 1), (LIBRARY, 2)):
            with self.subTest(step=name):
                _, calls = self.image_scan_calls(name)
                self.assertEqual([call[call.index("image") + 1:call.index("image") + 3] for call in calls],
                                 [["--input", "parkio/x:security-ci"]] * scans)
                for call in calls:  # the relative path starts at the workspace, where the file was saved
                    self.assertEqual((call[call.index("-w") + 1], f"{self.dir}:/work:ro" in call), ("/work", True))

    def test_the_critical_image_gate_applies_only_the_reviewed_ignore_file(self):
        """CVE-2026-47884 (owner decision 2026-10-06): the gate reads .trivyignore.yaml; its threshold is unchanged."""
        code, calls = self.image_scan_calls(CRITICAL)

        def value(call, flag):
            return call[call.index(flag) + 1] if flag in call else None

        self.assertNotEqual(code, 0)
        self.assertEqual(len(calls), 1)
        call = calls[0]
        self.assertEqual(value(call, "--scanners"), "vuln")
        self.assertEqual(value(call, "--severity"), "CRITICAL")
        self.assertIn("--ignore-unfixed", call)
        self.assertEqual(value(call, "--ignorefile"), ".trivyignore.yaml")
        self.assertEqual(value(call, "--exit-code"), "1")

    def test_the_image_report_stays_unfiltered(self):
        """The uploaded report still lists every HIGH and CRITICAL finding, including suppressed ones."""
        code, calls = self.image_scan_calls(REPORT)

        self.assertEqual(code, 0)
        self.assertEqual(len(calls), 1)
        self.assertNotIn("--ignorefile", calls[0])
        self.assertEqual(calls[0][calls[0].index("--severity") + 1], "HIGH,CRITICAL")
        self.assertEqual(calls[0][calls[0].index("--exit-code") + 1], "0")

if __name__ == "__main__":
    unittest.main()
