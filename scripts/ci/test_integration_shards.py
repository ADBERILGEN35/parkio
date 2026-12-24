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
AUTH = ROOT / "services" / "auth-service"
# The twelve tasks `./gradlew --dry-run integrationTest` scheduled on 2026-12-05 (Gradle 8.14.6).
MODULES = (":platform:parkio-platform", ":services:ai-validation-service", ":services:analytics-service",
           ":services:auth-service", ":services:gamification-service", ":services:gateway-service",
           ":services:media-service", ":services:moderation-service", ":services:notification-service",
           ":services:parking-service", ":services:user-service", ":tools:dlt-redrive")
FULL = [f"{module}:integrationTest" for module in MODULES]
PARTS = shards.parts(FULL)
TIMING = "com.parkio.auth.presentation.AccountExistenceTimingPostgresIT"
OTHERS = ("com.parkio.auth.application.ErasureRestoreReplayPostgresIT",
          "com.parkio.auth.infrastructure.persistence.AdminEpochPostgresIT")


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


def record(shard: str, full=None, selected=None, ran=None) -> dict:
    full = (FULL if shard == shards.FULL else PARTS) if full is None else full
    selected = shards.select(shard, list(full)) if selected is None else selected
    ran = {shards.task_of(part): "" for part in selected} if ran is None else ran
    return {"shard": shard, "all": list(full), "selected": selected, "reuse_check": shards.runs_reuse_check(selected),
            "ran": ran}


def pr_records() -> dict:
    return {shard: record(shard) for shard in shards.SHARDS}


class Plan(unittest.TestCase):
    def test_pull_requests_run_the_shards(self):
        for ref in ("refs/pull/840/merge", "refs/heads/api"):
            with self.subTest(ref=ref):
                self.assertEqual(shards.plan("pull_request", ref),
                                 ["parking-user", "auth-media-ai", "auth-timing", "rest"])

    def test_the_run_that_may_save_the_dependency_cache_runs_everything_in_one_job(self):
        self.assertEqual(shards.plan("workflow_dispatch", "refs/heads/api"), ["all"])
        self.assertEqual(shards.plan("push", "refs/heads/api"), ["all"])

    def test_a_dispatch_elsewhere_runs_the_shards(self):
        self.assertEqual(shards.plan("workflow_dispatch", "refs/heads/feature"), list(shards.SHARDS))

    def test_only_a_pull_request_may_do_without_the_timing_class(self):
        self.assertEqual(shards.plan("pull_request", "refs/pull/1/merge", timing=False),
                         ["parking-user", "auth-media-ai", "rest"])
        self.assertEqual(shards.plan("workflow_dispatch", "refs/heads/api", timing=False), ["all"])
        self.assertEqual(shards.plan("workflow_dispatch", "refs/heads/feature", timing=False), list(shards.SHARDS))

    def test_the_plan_prints_a_github_output_line(self):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            self.assertEqual(shards.main(["plan", "--event", "pull_request", "--ref", "refs/pull/1/merge"]), 0)
        self.assertEqual(out.getvalue(), 'shards=["parking-user","auth-media-ai","auth-timing","rest"]\n')


class Select(unittest.TestCase):
    def test_the_dry_run_gives_the_integration_test_tasks_only(self):
        self.assertEqual(shards.scheduled(dry_run_log()), FULL)

    def test_a_failed_or_empty_dry_run_fails_closed(self):
        with self.assertRaisesRegex(shards.ShardError, "BUILD SUCCESSFUL"):
            shards.scheduled(dry_run_log(success=False))
        with self.assertRaisesRegex(shards.ShardError, "no integrationTest task"):
            shards.scheduled(dry_run_log(tasks=[]))

    def test_the_shards_split_the_full_set_into_disjoint_shares(self):
        shares = {shard: shards.select(shard, PARTS) for shard in shards.SHARDS}
        self.assertEqual(shares["parking-user"], [":services:parking-service:integrationTest",
                                                  ":services:user-service:integrationTest"])
        self.assertEqual(shares["auth-media-ai"], [
            ":services:ai-validation-service:integrationTest",
            f":services:auth-service:integrationTest -Pparkio.integrationTest.withoutClass={TIMING}",
            ":services:media-service:integrationTest"])
        self.assertEqual(shares["auth-timing"], [f":services:auth-service:integrationTest --tests {TIMING}"])
        self.assertEqual(len(shares["rest"]), 7)
        union = [part for share in shares.values() for part in share]
        self.assertEqual(sorted(union), PARTS)
        self.assertEqual(len(union), len(set(union)))

    def test_only_the_timing_class_cuts_a_task_in_two_and_only_in_the_shards(self):
        auth = ":services:auth-service:integrationTest"
        self.assertEqual([part for part in PARTS if " " not in part], [task for task in FULL if task != auth])
        self.assertEqual([shards.task_of(part) for part in PARTS if " " in part], [auth, auth])
        self.assertEqual({shards.task_of(part) for part in PARTS}, set(FULL))
        self.assertEqual(shards.select("all", FULL), FULL)

    def test_a_new_module_lands_in_the_rest_shard(self):
        full = sorted(PARTS + [":services:new-service:integrationTest"])
        self.assertIn(":services:new-service:integrationTest", shards.select("rest", full))
        for shard in shards.NAMED:
            self.assertNotIn(":services:new-service:integrationTest", shards.select(shard, full))

    def test_a_named_task_the_build_no_longer_has_fails_closed(self):
        full = shards.parts([task for task in FULL if "media-service" not in task])
        with self.assertRaisesRegex(shards.ShardError, "media-service:integrationTest, which"):
            shards.select("auth-media-ai", full)
        full = shards.parts([task for task in FULL if "auth-service" not in task])
        for shard in ("auth-media-ai", "auth-timing"):
            with self.subTest(shard=shard), self.assertRaisesRegex(shards.ShardError, f"shard {shard} names .*, which"):
                shards.select(shard, full)

    def test_an_empty_rest_or_an_unknown_shard_fails_closed(self):
        named = sorted(task for tasks in shards.NAMED.values() for task in tasks)
        with self.assertRaisesRegex(shards.ShardError, "shard rest has no task"):
            shards.select("rest", named)
        with self.assertRaisesRegex(shards.ShardError, "unknown shard"):
            shards.select("parking", PARTS)

    def test_the_reuse_check_runs_in_exactly_one_shard_of_each_plan(self):
        for event, ref in (("pull_request", "refs/pull/1/merge"), ("workflow_dispatch", "refs/heads/api")):
            with self.subTest(event=event):
                planned = shards.plan(event, ref)
                full = PARTS if event == "pull_request" else FULL
                checkers = [shard for shard in planned if shards.runs_reuse_check(shards.select(shard, full))]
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

    def test_the_part_of_a_task_counts_as_the_task_in_the_log(self):
        for part in (shards.TIMING_ALONE, shards.TIMING_LEFT_OUT):
            with self.subTest(part=part):
                self.assertEqual(shards.ran_problems([part], {shards.TIMING_TASK: ""}), [])
                self.assertEqual(shards.ran_problems([part], {}), [f"{shards.TIMING_TASK} did not run"])
                self.assertEqual(shards.ran_problems([part], {shards.TIMING_TASK: "UP-TO-DATE"}),
                                 [f"{shards.TIMING_TASK} ended UP-TO-DATE, it did not execute"])

    def test_the_results_must_be_those_of_the_part_the_shard_ran(self):
        nested = f"{TIMING}$Nested"
        near = f"{TIMING}Two"  # another class, however alike its name is
        for part, right, wrong in (
                (shards.TIMING_TASK, ([TIMING, *OTHERS], [TIMING, nested, *OTHERS]), ([], [TIMING], [*OTHERS], [near, *OTHERS])),
                (shards.TIMING_ALONE, ([TIMING], [TIMING, nested]), ([], [*OTHERS], [TIMING, *OTHERS], [TIMING, near])),
                (shards.TIMING_LEFT_OUT, ([*OTHERS], [*OTHERS, near]), ([], [TIMING], [TIMING, *OTHERS], [nested, *OTHERS]))):
            for classes in right:
                with self.subTest(part=part, classes=classes):
                    self.assertEqual(shards.timing_problems([part], classes), [])
            for classes in wrong:
                with self.subTest(part=part, classes=classes):
                    self.assertEqual(len(shards.timing_problems([part], classes)), 1)
        # The other shards have nothing to prove here.
        self.assertEqual(shards.timing_problems(shards.select("rest", PARTS), []), [])


class Verify(unittest.TestCase):
    def test_shards_that_together_ran_every_task_once_pass(self):
        self.assertEqual(shards.verify(list(shards.SHARDS), pr_records(), {"rest"}), [])
        self.assertEqual(shards.verify(["all"], {"all": record("all")}, {"all"}), [])

    def test_a_run_without_the_timing_class_must_have_left_it_out(self):
        records = pr_records()
        del records["auth-timing"]
        matrix = list(records)
        self.assertEqual(shards.verify(matrix, records, {"rest"}, timing=False), [])
        self.assertEqual(shards.verify(matrix, records, {"rest"}), [f"{shards.TIMING_ALONE} ran in no shard"])
        # Nothing else may be missing, and the class may not run after all.
        del records["parking-user"]
        self.assertEqual(shards.verify(list(records), records, {"rest"}, timing=False),
                         [":services:parking-service:integrationTest ran in no shard",
                          ":services:user-service:integrationTest ran in no shard"])
        self.assertEqual(shards.verify(list(shards.SHARDS), pr_records(), {"rest"}, timing=False),
                         [f"{shards.TIMING_ALONE} ran in shard auth-timing, but this run leaves it out"])

    def test_a_shard_without_a_record_fails(self):
        records = pr_records()
        del records["auth-media-ai"]
        problems = shards.verify(list(shards.SHARDS), records, {"rest"})
        self.assertIn("shard auth-media-ai left no record", problems)
        self.assertIn(f"{shards.TIMING_LEFT_OUT} ran in no shard", problems)
        self.assertIn(":services:media-service:integrationTest ran in no shard", problems)

    def test_either_part_of_the_split_task_alone_is_not_the_whole_of_it(self):
        # Both parts are the same Gradle task; the task that ran in one shard must not cover for the other part.
        for shard, part in (("auth-timing", shards.TIMING_ALONE), ("auth-media-ai", shards.TIMING_LEFT_OUT)):
            with self.subTest(missing=part):
                records = pr_records()
                kept = [other for other in records[shard]["selected"] if other != part]
                records[shard] = record(shard, selected=kept)
                self.assertEqual(shards.verify(list(shards.SHARDS), records, {"rest"}), [f"{part} ran in no shard"])
        records = pr_records()
        records["auth-media-ai"] = record("auth-media-ai", selected=[*records["auth-media-ai"]["selected"],
                                                                     shards.TIMING_ALONE])
        self.assertEqual(shards.verify(list(shards.SHARDS), records, {"rest"}),
                         [f"{shards.TIMING_ALONE} ran in shard auth-media-ai and in shard auth-timing"])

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
        records["parking-user"] = record("parking-user", full=PARTS[:-1])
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
        arguments = (directory / "tasks.txt").read_text(encoding="utf-8").splitlines()
        reuse = output.read_text(encoding="utf-8") == "reuse-check=true\n"
        self.assertEqual(reuse, shard in ("rest", "all"))
        log = self.work / f"{shard}.gradle.log"
        log.write_text(gradle_log({argument: "" for argument in arguments if argument.startswith(":")}), encoding="utf-8")
        root = self.checkout(shard, {"auth-timing": [TIMING], "auth-media-ai": OTHERS,
                                     "all": [TIMING, *OTHERS]}.get(shard, []))
        self.assertEqual(self.main("record", "--gradle-log", str(log), "--record", str(directory),
                                   "--root", str(root))[0], 0)
        if reuse and reuse_passed:
            (directory / shards.REUSE_MARKER).write_text("passed\n", encoding="utf-8")
        (directory / "tasks.txt").unlink()  # the workflow uploads plan.json and the marker only
        return directory

    def checkout(self, name: str, classes) -> Path:
        """A checkout in which auth-service's integrationTest left the results of these classes, every other task
        those of one class."""
        root = self.work / "checkouts" / name
        for task in FULL:
            for test_class in classes if task == shards.TIMING_TASK else ["com.parkio.AnyIT"]:
                self.write_result(root, task, test_class, tests=2, skipped=1)
        return root

    def write_result(self, root: Path, task: str, test_class: str, tests: int, skipped: int) -> None:
        results = root.joinpath(*task.strip(":").split(":")[:-1], "build", "test-results", "integrationTest")
        results.mkdir(parents=True, exist_ok=True)
        (results / f"TEST-{test_class}.xml").write_text(f'<testsuite tests="{tests}" skipped="{skipped}"/>', encoding="utf-8")

    def test_select_writes_one_gradle_argument_a_line(self):
        # The workflow reads tasks.txt with mapfile and passes each line as one argument.
        for shard, lines in (("auth-timing", [":services:auth-service:integrationTest", "--tests", TIMING]),
                             ("auth-media-ai", [":services:ai-validation-service:integrationTest",
                                                ":services:auth-service:integrationTest",
                                                f"-Pparkio.integrationTest.withoutClass={TIMING}",
                                                ":services:media-service:integrationTest"]),
                             ("all", FULL)):
            with self.subTest(shard=shard):
                directory = self.work / "select" / shard
                self.assertEqual(self.main("select", "--shard", shard, "--dry-run", str(self.work / "dry-run.log"),
                                           "--record", str(directory))[0], 0)
                self.assertEqual((directory / "tasks.txt").read_text(encoding="utf-8").splitlines(), lines)

    def test_record_fails_when_the_results_are_not_those_the_shard_had_to_run(self):
        message = {"auth-timing": f"this shard runs {TIMING} alone",
                   "auth-media-ai": f"this shard runs {shards.TIMING_TASK} without {TIMING}",
                   "all": f"this shard runs all of {shards.TIMING_TASK}, {TIMING} included"}
        for shard, classes in (("auth-timing", [TIMING, *OTHERS]), ("auth-timing", []),
                               ("auth-media-ai", [TIMING, *OTHERS]), ("auth-media-ai", [TIMING]), ("auth-media-ai", []),
                               ("all", OTHERS), ("all", [TIMING]), ("all", [])):
            with self.subTest(shard=shard, classes=classes):
                name = f"{shard}-{len(classes)}"
                directory = self.work / "wrong" / name
                self.assertEqual(self.main("select", "--shard", shard, "--dry-run", str(self.work / "dry-run.log"),
                                           "--record", str(directory))[0], 0)
                log = self.work / f"{name}.gradle.log"
                log.write_text(gradle_log({shards.task_of(part): "" for part in shards.select(shard, PARTS)}),
                               encoding="utf-8")
                code, out = self.main("record", "--gradle-log", str(log), "--record", str(directory),
                                      "--root", str(self.checkout(name, classes)))
                self.assertEqual(code, 1)
                self.assertIn(message[shard], out)
                self.assertNotIn("ran", json.loads((directory / "plan.json").read_text(encoding="utf-8")))

    def test_record_fails_when_a_task_executed_without_a_test(self):
        # Gradle passes both: a task whose tag or filter leaves no test, and one whose tests were all skipped.
        task = ":services:gamification-service:integrationTest"
        directory = self.work / "untested"
        self.assertEqual(self.main("select", "--shard", "rest", "--dry-run", str(self.work / "dry-run.log"),
                                   "--record", str(directory))[0], 0)
        log = self.work / "untested.gradle.log"
        log.write_text(gradle_log({part: "" for part in shards.select("rest", PARTS)}), encoding="utf-8")
        root = self.checkout("untested", [])
        arguments = ("record", "--gradle-log", str(log), "--record", str(directory), "--root", str(root))
        self.assertEqual(self.main(*arguments)[0], 0)
        self.write_result(root, task, "com.parkio.AnyIT", tests=3, skipped=3)
        code, out = self.main(*arguments)
        self.assertEqual((code, out), (1, f"::error::{task} executed, but none of its tests ran\n"))
        shutil.rmtree(root / "services" / "gamification-service")
        self.assertEqual(self.main(*arguments), (code, out))

    def test_the_pull_request_shards_pass_verify(self):
        for shard in shards.SHARDS:
            self.run_shard(shard)
        code, out = self.main("verify", "--shards", json.dumps(list(shards.SHARDS)), "--records", str(self.work / "records"))
        self.assertEqual(code, 0, out)
        self.assertIn("all 12 integrationTest tasks ran in 13 part(s), each part in exactly one of 4 shard(s) "
                      "(parking-user 2, auth-media-ai 3, auth-timing 1, rest 7); the reuse check passed in rest.", out)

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
        self.assertIn("all 12 integrationTest tasks ran in 12 part(s), each part in exactly one of 1 shard(s) (all 12); "
                      "the reuse check passed in all.", out)

    def test_the_reuse_marker_counts_only_when_present_in_the_single_artifact_layout(self):
        self.flatten(self.run_shard("all", reuse_passed=False))
        code, out = self.verify_records(["all"])
        self.assertEqual(code, 1)
        self.assertIn("shard all planned the reuse check but left no proof that it passed", out)

    def test_a_flat_record_in_a_several_shard_matrix_is_refused(self):
        self.flatten(self.run_shard("rest"))
        code, out = self.verify_records(list(shards.SHARDS))
        self.assertEqual(code, 1)
        self.assertIn("a flat plan.json (shard 'rest') is the layout of one downloaded record, but this run's matrix has 4 shards", out)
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
        self.assertIn("scripts/ci/integration_shards\\.py", detect["env"]["PATH_REGEX"])

    def test_the_plan_and_the_check_get_the_same_answer_about_the_timing_class(self):
        self.assertEqual(self.jobs["detect"]["outputs"]["timing"], "${{ steps.timing.outputs.run }}")
        for job, name, source in (
                ("detect", "Plan the integration test shards", "${{ steps.timing.outputs.run }}"),
                ("summary", "The shards ran every integration test task once", "${{ needs.detect.outputs.timing }}")):
            step = self.step(name, job)
            self.assertEqual(step["env"]["TIMING"], source)
            self.assertIn('--timing "$TIMING"', step["run"])

    def test_a_change_to_any_script_the_workflow_runs_starts_the_shards(self):
        scope = self.jobs["detect"]["env"]["PATH_REGEX"]
        commands = "\n".join(step.get("run", "") for job in self.jobs.values() for step in job["steps"])
        scripts = sorted(set(re.findall(r"scripts/[\w./-]+\.(?:py|sh)", commands)))
        self.assertIn("scripts/ci/junit_summary.py", scripts)
        self.assertEqual([script for script in scripts if not re.match(scope, script)], [])

    def test_the_one_full_run_has_more_time_than_a_shard(self):
        # It does the work of all shards; a limit of 45 minutes cut it off on 2026-12-16 and 2026-12-22.
        self.assertEqual(self.jobs["integration-test"]["timeout-minutes"],
                         f"${{{{ matrix.shard == '{shards.FULL}' && 75 || 45 }}}}")

    def test_the_timing_class_is_an_integration_test_of_auth_service(self):
        self.assertEqual(shards.TIMING_CLASS, TIMING)
        source = AUTH.joinpath("src", "test", "java", *TIMING.split(".")).with_suffix(".java").read_text(encoding="utf-8")
        self.assertRegex(source, r'(?m)^@Tag\("integration"\)$')
        self.assertRegex(source, r"(?m)^class AccountExistenceTimingPostgresIT \{$")

    def test_only_the_shards_leave_a_class_out(self):
        # Set anywhere else, the property would quietly take a class out of the nightly run, a release or a local run.
        name = shards.TIMING_LEFT_OUT.split("-P")[1].split("=")[0]
        self.assertEqual(name, "parkio.integrationTest.withoutClass")
        build = (AUTH / "build.gradle.kts").read_text(encoding="utf-8")
        self.assertIn(f'providers.gradleProperty("{name}").orNull?.let {{ filter.excludeTestsMatching(it) }}', build)
        files = [path for folder in (".github", "scripts", "docker", "buildSrc/src", "services", "platform", "tools")
                 for pattern in ("*.yml", "*.yaml", "*.sh", "*.ps1", "*.py", "*.kts", "*.properties", "Dockerfile*")
                 for path in (ROOT / folder).rglob(pattern)
                 if not {"node_modules", "build", ".gradle"} & set(path.relative_to(ROOT).parts)]
        files += [ROOT / "build.gradle.kts", ROOT / "settings.gradle.kts", ROOT / "gradle.properties"]
        naming = sorted(path.relative_to(ROOT).as_posix() for path in files
                        if name in path.read_text(encoding="utf-8", errors="replace"))
        self.assertEqual(naming, ["scripts/ci/integration_shards.py", "scripts/ci/test_integration_shards.py",
                                  "services/auth-service/build.gradle.kts"])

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

    def test_no_suite_can_skip_itself_for_a_missing_docker_when_docker_is_required(self):
        # Testcontainers skips a suite when it finds no Docker, and a run with skipped suites ends green. With
        # requireDocker each definition of the task switches that off; the reuse check tries one module of each.
        definitions = {path.relative_to(ROOT).as_posix(): text for path in (
            *ROOT.glob("*.gradle.kts"), *ROOT.glob("*/*/build.gradle.kts"), *(ROOT / "buildSrc" / "src").rglob("*.gradle.kts"))
            if 'register<Test>("integrationTest")' in (text := path.read_text(encoding="utf-8"))}
        self.assertEqual(sorted(definitions), ["buildSrc/src/main/kotlin/parkio.spring-service.gradle.kts",
                                               "platform/parkio-platform/build.gradle.kts", "tools/dlt-redrive/build.gradle.kts"])
        for path, text in definitions.items():
            with self.subTest(definition=path):
                self.assertRegex(text, r'if \(requireDocker\.get\(\)\) \{\n        systemProperty\('
                                       r'"junit\.jupiter\.conditions\.deactivate", "org\.testcontainers\.\*"\)\n')
        # A suite that asks for Docker itself would still be skipped.
        sources = [path for folder in ("services", "platform", "tools") for path in ROOT.glob(f"{folder}/*/src/test*/**/*.java")]
        self.assertGreater(len(sources), 500)
        self.assertEqual([path.relative_to(ROOT).as_posix() for path in sources
                          if "isDockerAvailable" in path.read_text(encoding="utf-8")], [])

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
        # An entry for a job name that comes with the next pull request may stand beside it (docs/operations/ci-gate.md).
        jobs = {job.get("name") for job in self.jobs.values()}
        skips, evidence = ([e for e in entries if e["job"] in jobs or not e.get("transition")] for entries in (skips, evidence))
        self.assertEqual([e["job"] for e in skips], [name])
        self.assertEqual([(e["job"], e["pattern"], e["min"]) for e in evidence],
                         [(name, "Integration test evidence: (\\d+) tests", 1)])


if __name__ == "__main__":
    unittest.main()
