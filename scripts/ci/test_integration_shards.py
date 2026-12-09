#!/usr/bin/env python3
"""Unit tests for scripts/ci/integration_shards.py and its wiring in backend-integration.yml.

    python3 -m unittest scripts/ci/test_integration_shards.py
"""
from __future__ import annotations

import contextlib
import io
import json
import os
import re
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

import yaml

sys.path.insert(0, str(Path(__file__).resolve().parent))
import ci_gate  # noqa: E402
import integration_shards as shards  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
WORKFLOW = ROOT / ".github" / "workflows" / "backend-integration.yml"
CONVENTION = ROOT / "buildSrc" / "src" / "main" / "kotlin" / "parkio.spring-service.gradle.kts"
# The twelve tasks `./gradlew --dry-run integrationTest` scheduled on 2026-12-05 (Gradle 8.14.6).
MODULES = (":platform:parkio-platform", ":services:ai-validation-service", ":services:analytics-service",
           ":services:auth-service", ":services:gamification-service", ":services:gateway-service",
           ":services:media-service", ":services:moderation-service", ":services:notification-service",
           ":services:parking-service", ":services:user-service", ":tools:dlt-redrive")
FULL = [f"{module}:integrationTest" for module in MODULES]


def dry_run_log(tasks=FULL, success=True) -> str:
    lines = ["> Task :buildSrc:checkKotlinGradlePluginConfigurationErrors SKIPPED", "> Task :buildSrc:jar",
             ":platform:parkio-platform:compileJava SKIPPED", ":services:auth-service:compileTestJava SKIPPED"]
    lines += [f"{task} SKIPPED" for task in tasks]
    lines.append("BUILD SUCCESSFUL in 1m 6s" if success else "BUILD FAILED in 9s")
    return "\n".join(lines) + "\n"


def gradle_log(outcomes: dict[str, str]) -> str:
    lines = ["> Task :platform:parkio-platform:compileJava", "> Task :platform:parkio-platform:jar UP-TO-DATE"]
    for task, outcome in outcomes.items():
        lines.append(f"> Task {task.rsplit(':', 1)[0]}:testClasses")
        lines.append(f"> Task {task}" + (f" {outcome}" if outcome else ""))
        lines.append("2026-12-05T13:31:30Z some test output")
    lines.append("BUILD SUCCESSFUL in 7m 3s")
    return "\n".join(lines) + "\n"


def record(shard: str, full=FULL, selected=None, ran=None) -> dict:
    selected = shards.select(shard, list(full)) if selected is None else selected
    ran = {task: "" for task in selected} if ran is None else ran
    return {"shard": shard, "all": list(full), "selected": selected, "reuse_check": shards.runs_reuse_check(selected),
            "ran": ran}


def pr_records() -> dict:
    return {shard: record(shard) for shard in shards.SHARDS}


class Plan(unittest.TestCase):
    def test_pull_requests_run_the_shards(self):
        for ref in ("refs/pull/840/merge", "refs/heads/api"):
            with self.subTest(ref=ref):
                self.assertEqual(shards.plan("pull_request", ref), ["parking-user", "auth-media-ai", "rest"])

    def test_the_run_that_may_save_the_dependency_cache_runs_everything_in_one_job(self):
        self.assertEqual(shards.plan("workflow_dispatch", "refs/heads/api"), ["all"])
        self.assertEqual(shards.plan("push", "refs/heads/api"), ["all"])

    def test_a_dispatch_elsewhere_runs_the_shards(self):
        self.assertEqual(shards.plan("workflow_dispatch", "refs/heads/feature"), list(shards.SHARDS))

    def test_the_plan_prints_a_github_output_line(self):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            self.assertEqual(shards.main(["plan", "--event", "pull_request", "--ref", "refs/pull/1/merge"]), 0)
        self.assertEqual(out.getvalue(), 'shards=["parking-user","auth-media-ai","rest"]\n')


class Select(unittest.TestCase):
    def test_the_dry_run_gives_the_integration_test_tasks_only(self):
        self.assertEqual(shards.scheduled(dry_run_log()), FULL)

    def test_a_failed_or_empty_dry_run_fails_closed(self):
        with self.assertRaisesRegex(shards.ShardError, "BUILD SUCCESSFUL"):
            shards.scheduled(dry_run_log(success=False))
        with self.assertRaisesRegex(shards.ShardError, "no integrationTest task"):
            shards.scheduled(dry_run_log(tasks=[]))

    def test_the_shards_split_the_full_set_into_disjoint_parts(self):
        parts = {shard: shards.select(shard, FULL) for shard in shards.SHARDS}
        self.assertEqual(parts["parking-user"], [":services:parking-service:integrationTest",
                                                 ":services:user-service:integrationTest"])
        self.assertEqual(parts["auth-media-ai"], [":services:ai-validation-service:integrationTest",
                                                  ":services:auth-service:integrationTest",
                                                  ":services:media-service:integrationTest"])
        self.assertEqual(len(parts["rest"]), 7)
        union = [task for part in parts.values() for task in part]
        self.assertEqual(sorted(union), FULL)
        self.assertEqual(len(union), len(set(union)))
        self.assertEqual(shards.select("all", FULL), FULL)

    def test_a_new_module_lands_in_the_rest_shard(self):
        full = sorted(FULL + [":services:new-service:integrationTest"])
        self.assertIn(":services:new-service:integrationTest", shards.select("rest", full))
        for shard in shards.NAMED:
            self.assertNotIn(":services:new-service:integrationTest", shards.select(shard, full))

    def test_a_named_task_the_build_no_longer_has_fails_closed(self):
        full = [task for task in FULL if "media-service" not in task]
        with self.assertRaisesRegex(shards.ShardError, "media-service:integrationTest, which"):
            shards.select("auth-media-ai", full)

    def test_an_empty_rest_or_an_unknown_shard_fails_closed(self):
        named = sorted(task for tasks in shards.NAMED.values() for task in tasks)
        with self.assertRaisesRegex(shards.ShardError, "shard rest has no task"):
            shards.select("rest", named)
        with self.assertRaisesRegex(shards.ShardError, "unknown shard"):
            shards.select("parking", FULL)

    def test_the_reuse_check_runs_in_exactly_one_shard_of_each_plan(self):
        for event, ref in (("pull_request", "refs/pull/1/merge"), ("workflow_dispatch", "refs/heads/api")):
            with self.subTest(event=event):
                planned = shards.plan(event, ref)
                checkers = [shard for shard in planned if shards.runs_reuse_check(shards.select(shard, FULL))]
                self.assertEqual(checkers, ["rest"] if event == "pull_request" else ["all"])


class Record(unittest.TestCase):
    def test_the_last_header_of_each_integration_test_task_wins(self):
        log = gradle_log({":services:a:integrationTest": "", ":services:b:integrationTest": "UP-TO-DATE"})
        log += "> Task :services:a:integrationTest FAILED\n"
        self.assertEqual(shards.executed(log), {":services:a:integrationTest": "FAILED",
                                                ":services:b:integrationTest": "UP-TO-DATE"})

    def test_a_shard_must_execute_exactly_its_tasks(self):
        selected = [":services:a:integrationTest", ":services:b:integrationTest"]
        self.assertEqual(shards.ran_problems(selected, {task: "" for task in selected}), [])
        problems = shards.ran_problems(selected, {":services:a:integrationTest": "FROM-CACHE",
                                                  ":services:c:integrationTest": ""})
        self.assertEqual(problems, [":services:b:integrationTest did not run",
                                    ":services:a:integrationTest ended FROM-CACHE, it did not execute",
                                    ":services:c:integrationTest ran, but it is not in this shard"])
        for outcome in ("UP-TO-DATE", "SKIPPED", "NO-SOURCE"):
            with self.subTest(outcome=outcome):
                self.assertTrue(shards.ran_problems(selected[:1], {selected[0]: outcome}))


class Verify(unittest.TestCase):
    def test_shards_that_together_ran_every_task_once_pass(self):
        self.assertEqual(shards.verify(list(shards.SHARDS), pr_records(), {"rest"}), [])
        self.assertEqual(shards.verify(["all"], {"all": record("all")}, {"all"}), [])

    def test_a_shard_without_a_record_fails(self):
        records = pr_records()
        del records["auth-media-ai"]
        problems = shards.verify(list(shards.SHARDS), records, {"rest"})
        self.assertIn("shard auth-media-ai left no record", problems)
        self.assertIn(":services:auth-service:integrationTest ran in no shard", problems)

    def test_a_record_outside_the_matrix_or_without_its_run_fails(self):
        records = pr_records()
        records["all"] = record("all")
        self.assertIn("a record from shard all, which this run's matrix does not have",
                      shards.verify(list(shards.SHARDS), records, {"rest"}))
        records = pr_records()
        del records["rest"]["ran"]
        self.assertIn("shard rest recorded its plan but not its run", shards.verify(list(shards.SHARDS), records, {"rest"}))

    def test_a_task_in_no_shard_or_in_two_fails(self):
        records = pr_records()
        moved = ":services:notification-service:integrationTest"
        records["rest"] = record("rest", selected=[t for t in records["rest"]["selected"] if t != moved])
        self.assertIn(f"{moved} ran in no shard", shards.verify(list(shards.SHARDS), records, {"rest"}))
        records = pr_records()
        twice = ":services:parking-service:integrationTest"
        records["rest"] = record("rest", selected=sorted(records["rest"]["selected"] + [twice]))
        self.assertIn(f"{twice} ran in shard parking-user and in shard rest",
                      shards.verify(list(shards.SHARDS), records, {"rest"}))

    def test_shards_that_saw_different_full_sets_fail(self):
        records = pr_records()
        records["parking-user"] = record("parking-user", full=FULL[:-1])
        self.assertIn("shard parking-user saw another full set than shard auth-media-ai",
                      shards.verify(["auth-media-ai", "parking-user", "rest"], records, {"rest"}))

    def test_a_task_the_shard_did_not_execute_fails(self):
        records = pr_records()
        records["parking-user"]["ran"][":services:user-service:integrationTest"] = "UP-TO-DATE"
        self.assertIn("shard parking-user: :services:user-service:integrationTest ended UP-TO-DATE, it did not execute",
                      shards.verify(list(shards.SHARDS), records, {"rest"}))

    def test_the_reuse_check_must_have_run_and_passed_in_one_shard(self):
        records = pr_records()
        self.assertIn("shard rest planned the reuse check but left no proof that it passed",
                      shards.verify(list(shards.SHARDS), records, set()))
        records["rest"]["reuse_check"] = False
        self.assertIn("the reuse check must run in exactly one shard; it is planned in 0 (none)",
                      shards.verify(list(shards.SHARDS), records, {"rest"}))


class CommandLine(unittest.TestCase):
    """select, record and verify through main(), on files laid out as the workflow lays them out."""

    def setUp(self):
        self.work = Path(tempfile.mkdtemp(prefix="integration-shards-"))
        self.addCleanup(shutil.rmtree, self.work, ignore_errors=True)
        (self.work / "dry-run.log").write_text(dry_run_log(), encoding="utf-8")

    def main(self, *argv: str, env: dict | None = None) -> tuple[int, str]:
        out = io.StringIO()
        saved = dict(os.environ)
        os.environ.pop("GITHUB_OUTPUT", None)
        os.environ.update(env or {})
        try:
            with contextlib.redirect_stdout(out):
                code = shards.main(list(argv))
        finally:
            os.environ.clear()
            os.environ.update(saved)
        return code, out.getvalue()

    def run_shard(self, shard: str, reuse_passed: bool = True) -> Path:
        directory = self.work / "records" / f"integration-shard-{shard}"
        output = self.work / f"{shard}.github-output"
        code, _ = self.main("select", "--shard", shard, "--dry-run", str(self.work / "dry-run.log"),
                            "--record", str(directory), env={"GITHUB_OUTPUT": str(output)})
        self.assertEqual(code, 0)
        tasks = (directory / "tasks.txt").read_text(encoding="utf-8").split()
        reuse = output.read_text(encoding="utf-8") == "reuse-check=true\n"
        self.assertEqual(reuse, shard in ("rest", "all"))
        log = self.work / f"{shard}.gradle.log"
        log.write_text(gradle_log({task: "" for task in tasks}), encoding="utf-8")
        self.assertEqual(self.main("record", "--gradle-log", str(log), "--record", str(directory))[0], 0)
        if reuse and reuse_passed:
            (directory / shards.REUSE_MARKER).write_text("passed\n", encoding="utf-8")
        (directory / "tasks.txt").unlink()  # the workflow uploads plan.json and the marker only
        return directory

    def test_the_pull_request_shards_pass_verify(self):
        for shard in shards.SHARDS:
            self.run_shard(shard)
        code, out = self.main("verify", "--shards", json.dumps(list(shards.SHARDS)), "--records", str(self.work / "records"))
        self.assertEqual(code, 0, out)
        self.assertIn("all 12 integrationTest tasks ran, each in exactly one of 3 shard(s) "
                      "(parking-user 2, auth-media-ai 3, rest 7); the reuse check passed in rest.", out)

    def test_the_full_run_passes_verify(self):
        self.run_shard("all")
        code, out = self.main("verify", "--shards", '["all"]', "--records", str(self.work / "records"))
        self.assertEqual(code, 0, out)

    def test_a_missing_shard_or_reuse_check_fails_verify(self):
        self.run_shard("parking-user")
        self.run_shard("rest", reuse_passed=False)
        code, out = self.main("verify", "--shards", json.dumps(list(shards.SHARDS)), "--records", str(self.work / "records"))
        self.assertEqual(code, 1)
        self.assertIn("shard auth-media-ai left no record", out)
        self.assertIn("shard rest planned the reuse check but left no proof that it passed", out)
        code, out = self.main("verify", "--shards", "[]", "--records", str(self.work / "absent"))
        self.assertEqual(code, 1)

    def flatten(self, directory: Path) -> Path:
        """download-artifact v5+ extracts a lone matching artifact straight into the path (run 48387749822)."""
        root = directory.parent
        for path in directory.iterdir():
            path.rename(root / path.name)
        directory.rmdir()
        return root

    def verify_records(self, matrix: list[str]) -> tuple[int, str]:
        return self.main("verify", "--shards", json.dumps(matrix), "--records", str(self.work / "records"))

    def test_the_full_run_passes_verify_from_the_single_artifact_layout(self):
        self.flatten(self.run_shard("all"))
        code, out = self.verify_records(["all"])
        self.assertEqual(code, 0, out)
        self.assertIn("each in exactly one of 1 shard(s) (all 12); the reuse check passed in all.", out)

    def test_the_reuse_marker_counts_only_when_present_in_the_single_artifact_layout(self):
        self.flatten(self.run_shard("all", reuse_passed=False))
        code, out = self.verify_records(["all"])
        self.assertEqual(code, 1)
        self.assertIn("shard all planned the reuse check but left no proof that it passed", out)

    def test_a_flat_record_in_a_several_shard_matrix_is_refused(self):
        self.flatten(self.run_shard("rest"))
        code, out = self.verify_records(list(shards.SHARDS))
        self.assertEqual(code, 1)
        self.assertIn("a flat plan.json (shard 'rest') is the layout of one downloaded record, but this run's matrix has 3 shards", out)
        for shard in shards.SHARDS:
            self.assertIn(f"shard {shard} left no record", out)

    def test_a_flat_record_naming_another_shard_is_refused(self):
        self.flatten(self.run_shard("all"))
        code, out = self.verify_records(["rest"])
        self.assertEqual(code, 1)
        self.assertIn("the flat plan.json names shard 'all', this run's matrix has only rest", out)
        self.assertIn("shard rest left no record", out)

    def test_a_flat_record_beside_shard_directories_is_refused(self):
        self.flatten(self.run_shard("all"))
        self.run_shard("rest")
        code, out = self.verify_records(["all"])
        self.assertEqual(code, 1)
        self.assertIn("the records hold a flat plan.json beside integration-shard-* directories", out)
        self.assertIn("shard all left no record", out)

    def test_an_empty_download_still_fails_a_one_shard_matrix(self):
        (self.work / "records").mkdir()
        code, out = self.verify_records(["all"])
        self.assertEqual(code, 1)
        self.assertIn("shard all left no record", out)

    def test_record_fails_when_gradle_ran_less_than_the_shard(self):
        directory = self.work / "records" / "integration-shard-parking-user"
        self.assertEqual(self.main("select", "--shard", "parking-user", "--dry-run", str(self.work / "dry-run.log"),
                                   "--record", str(directory))[0], 0)
        log = self.work / "short.gradle.log"
        log.write_text(gradle_log({":services:parking-service:integrationTest": ""}), encoding="utf-8")
        code, out = self.main("record", "--gradle-log", str(log), "--record", str(directory))
        self.assertEqual(code, 1)
        self.assertIn(":services:user-service:integrationTest did not run", out)
        self.assertNotIn("ran", json.loads((directory / "plan.json").read_text(encoding="utf-8")))


class Wiring(unittest.TestCase):
    """backend-integration.yml runs the shards as the script plans them, and keeps every guarantee."""

    @classmethod
    def setUpClass(cls):
        cls.workflow = yaml.safe_load(WORKFLOW.read_text(encoding="utf-8"))
        cls.jobs = cls.workflow["jobs"]
        cls.steps = cls.jobs["integration-test"]["steps"]
        cls.policy = json.loads(ci_gate.POLICY.read_text(encoding="utf-8"))

    def step(self, name: str, job: str = "integration-test") -> dict:
        (found,) = [step for step in self.jobs[job]["steps"] if step.get("name") == name]
        return found

    def test_the_matrix_comes_from_the_plan(self):
        detect = self.jobs["detect"]
        self.assertEqual(detect["outputs"]["shards"], "${{ steps.shards.outputs.shards }}")
        plan = next(step for step in detect["steps"] if step.get("id") == "shards")
        self.assertIn("integration_shards.py plan", plan["run"])
        self.assertIn('| tee -a "$GITHUB_OUTPUT"', plan["run"])
        job = self.jobs["integration-test"]
        self.assertEqual(job["strategy"]["matrix"], {"shard": "${{ fromJSON(needs.detect.outputs.shards) }}"})
        self.assertIs(job["strategy"]["fail-fast"], False)
        self.assertEqual(job["if"], "needs.detect.outputs.run == 'true'")
        self.assertIn("scripts/ci/integration_shards\\.py", detect["steps"][1]["env"]["PATH_REGEX"])

    def test_each_shard_keeps_the_serialized_docker_run(self):
        # #411 / N-19: one worker and one test fork per runner, under Docker contention.
        for name in ("Select this shard's integration tests", "Run Testcontainers integration tests"):
            with self.subTest(step=name):
                script = self.step(name)["run"]
                self.assertIn("--max-workers=1", script)
                self.assertIn("-Pparkio.integrationTest.requireDocker=true", script)
        self.assertIn("--dry-run integrationTest ", self.step("Select this shard's integration tests")["run"])
        self.assertIn('"${tasks[@]}"', self.step("Run Testcontainers integration tests")["run"])
        self.assertRegex(CONVENTION.read_text(encoding="utf-8"), r"(?m)^\s*maxParallelForks = 1$")

    def test_each_shard_records_its_run_and_prints_its_evidence_before_the_reuse_check(self):
        names = [step.get("name") for step in self.steps]
        order = ["Select this shard's integration tests", "Run Testcontainers integration tests",
                 "Record the integration tests this shard ran", "Integration test evidence",
                 "Integration tests are never reused without running", "Upload this shard's record"]
        self.assertEqual([name for name in names if name in order], order)
        self.assertIn("junit_summary.py --label \"Integration test\" --task integrationTest",
                      self.step("Integration test evidence")["run"])
        upload = self.step("Upload this shard's record")
        self.assertNotIn("if", upload)
        self.assertEqual(upload["with"]["name"], "integration-shard-${{ matrix.shard }}")
        self.assertEqual(upload["with"]["if-no-files-found"], "error")
        self.assertIn(f"integration-shard/{shards.REUSE_MARKER}", upload["with"]["path"])

    def test_the_reuse_check_runs_once_with_its_four_invocations(self):
        steps = [step for job in self.jobs.values() for step in job["steps"]
                 if "check-integration-test-not-reused.sh" in (step.get("run") or "")]
        self.assertEqual(len(steps), 1)
        (check,) = steps
        self.assertEqual(check["if"], "steps.select.outputs.reuse-check == 'true'")
        calls = re.findall(r"check-integration-test-not-reused\.sh (.+)", check["run"])
        self.assertEqual(calls, ["--module :services:analytics-service", "--module :platform:parkio-platform",
                                 "--module :tools:dlt-redrive", "--module :platform:parkio-platform --without-flag"])
        self.assertEqual(sorted({call.split()[1] for call in calls}), sorted(shards.REUSE_CHECK_MODULES))
        self.assertTrue(check["run"].rstrip().endswith(f'> "$RUNNER_TEMP/integration-shard/{shards.REUSE_MARKER}"'))

    def test_only_the_full_run_on_api_saves_the_dependency_cache(self):
        (save,) = [step for step in self.steps if (step.get("uses") or "").startswith("actions/cache/save@")]
        condition = " ".join(save["if"].split())
        for clause in ("github.event_name != 'pull_request'", "github.ref == 'refs/heads/api'",
                       f"matrix.shard == '{shards.FULL}'", "steps.gradle-deps.outputs.cache-hit != 'true'"):
            self.assertIn(clause, condition)
        self.assertNotIn("||", condition)
        self.assertEqual(shards.plan("workflow_dispatch", "refs/heads/api"), [shards.FULL])

    def test_the_summary_verifies_the_shards_after_the_gate(self):
        summary = self.jobs["summary"]
        self.assertEqual(summary["needs"], ["detect", "integration-test"])
        self.assertEqual(summary["if"], "always()")
        names = [step.get("name") for step in summary["steps"]]
        gate, download, verify = (self.step(name, "summary") for name in (
            "Fail summary if a required gate failed", "Download the shard records",
            "The shards ran every integration test task once"))
        self.assertLess(names.index(gate["name"]), names.index(download["name"]))
        self.assertLess(names.index(download["name"]), names.index(verify["name"]))
        self.assertEqual(gate["env"]["WORK_RESULTS"], "${{ needs.integration-test.result }}")
        self.assertEqual(download["with"]["pattern"], "integration-shard-*")
        for step in (download, verify):
            self.assertEqual(step["if"], "needs.detect.outputs.run == 'true'")
        self.assertEqual(verify["env"]["SHARDS"], "${{ needs.detect.outputs.shards }}")
        self.assertIn("integration_shards.py verify", verify["run"])

    def test_the_gate_policy_names_the_matrix_job(self):
        name = self.jobs["integration-test"]["name"]
        self.assertEqual(name, "Integration tests (Testcontainers, ${{ matrix.shard }})")
        skips = [e for e in self.policy["allowed_skips"] if e["workflow"] == "backend-integration.yml"]
        evidence = [e for e in self.policy["evidence"] if e["workflow"] == "backend-integration.yml"]
        self.assertEqual([e["job"] for e in skips], [name])
        self.assertEqual([(e["job"], e["pattern"], e["min"]) for e in evidence],
                         [(name, "Integration test evidence: (\\d+) tests", 1)])


if __name__ == "__main__":
    unittest.main()
