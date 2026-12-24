#!/usr/bin/env python3
"""Unit tests for scripts/ci/ci_gate.py on synthetic workflows, runs and job logs."""
from __future__ import annotations

import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import yaml

sys.path.insert(0, str(Path(__file__).resolve().parent))
import ci_gate  # noqa: E402
import integration_shards  # noqa: E402

# Runs the given unittest suites in one process and records every repository file the process reads:
# each file opened for reading (an audit hook sees open(), Path.read_text/read_bytes and os.open), and
# the source of each imported module (an import may read only its cached bytecode). Writes
# {"reads": [repository paths], "tests": {suite: tests run}} as JSON to the file it is given.
SUITE_READ_RECORDER = r"""
import importlib.util, io, json, os, sys, unittest

root, out, suites = os.path.realpath(sys.argv[1]), sys.argv[2], sys.argv[3:]
reads = set()


def record(event, args):
    if event != "open" or not args or not isinstance(args[0], (str, bytes, os.PathLike)):
        return
    mode = args[1] if len(args) > 1 else None
    flags = args[2] if len(args) > 2 else 0
    if isinstance(mode, str) and set(mode) & set("wax+"):
        return
    if mode is None and isinstance(flags, int) and flags & (os.O_WRONLY | os.O_RDWR):
        return
    name = os.fsdecode(args[0])
    if not os.path.isabs(name):
        return  # the suites name repository files by absolute path; a bare name is relative to a dir_fd
    path = os.path.realpath(name)
    if path.startswith(root + os.sep) and os.path.isfile(path) and "__pycache__" not in path.split(os.sep):
        reads.add(os.path.relpath(path, root).replace(os.sep, "/"))


sys.addaudithook(record)
tests = {}
for index, suite in enumerate(suites):
    spec = importlib.util.spec_from_file_location(f"source_guard_suite_{index}", os.path.join(root, suite))
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    result = unittest.TextTestRunner(stream=io.StringIO()).run(unittest.defaultTestLoader.loadTestsFromModule(module))
    tests[suite] = result.testsRun
for module in list(sys.modules.values()):
    source = getattr(module, "__file__", None)
    if source:
        path = os.path.realpath(source)
        if path.startswith(root + os.sep):
            reads.add(os.path.relpath(path, root).replace(os.sep, "/"))
with open(out, "w", encoding="utf-8") as handle:
    json.dump({"reads": sorted(reads), "tests": tests}, handle)
"""

WORKFLOWS = {
    "backend-ci.yml": {
        True: {"pull_request": None, "push": {"branches": ["api"]}},
        "jobs": {"build": {"name": "Build & unit tests"}},
    },
    "frontend-ci.yml": {
        True: {"pull_request": {"paths": ["frontend/**", "web/marketing/**"]}},
        "jobs": {"frontend-build": {"name": "Typecheck, lint, test & build"}},
    },
    "security-ci.yml": {
        True: {"pull_request": None},
        "jobs": {
            "secrets": {"name": "Secret scan"},
            "container-images": {"name": "Container scan (${{ matrix.service }})", "strategy": {"matrix": {"service": ["a", "b"]}}},
        },
    },
    "deploy.yml": {
        True: {"pull_request": {"branches": ["api"], "paths": ["docker/**", "!docker/README.md"]}},
        "jobs": {"build": {"name": "Build images"}, "deploy": {"name": "Deploy", "if": "dispatch"}},
    },
    "mobile-ci.yml": {
        True: ["pull_request"],
        "jobs": {"legacy": {"name": "Legacy mobile (advisory)", "continue-on-error": True}},
    },
    "dispatch-only.yml": {True: {"workflow_dispatch": None}, "jobs": {"x": {}}},
    "ci-gate.yml": {True: {"pull_request": None}, "jobs": {"gate": {"name": "CI gate"}}},
}
POLICY = {
    "ignore_workflows": ["ci-gate.yml"],
    "allowed_skips": [{"workflow": "deploy.yml", "job": "Deploy", "reason": "dispatch only"}],
    "evidence": [
        {"workflow": "backend-ci.yml", "job": "Build & unit tests", "label": "unit tests",
         "pattern": "Unit test evidence: (\\d+) tests", "min": 1},
    ],
}


def required(changed, base="api"):
    return ci_gate.required_checks(WORKFLOWS, POLICY, base, changed)[0]


def run(run_id, status="completed"):
    return {"id": run_id, "status": status}


def job(job_id, name, conclusion="success"):
    return {"id": job_id, "name": name, "conclusion": conclusion}


class FilterPatterns(unittest.TestCase):
    def test_double_star_crosses_directories_and_star_does_not(self):
        self.assertTrue(ci_gate.filter_matches("frontend/apps/web/src/a.ts", ["frontend/**"]))
        self.assertTrue(ci_gate.filter_matches("scripts/backup-run.sh", ["scripts/backup-*.sh"]))
        self.assertFalse(ci_gate.filter_matches("scripts/lib/backup-run.sh", ["scripts/backup-*.sh"]))

    def test_the_last_matching_pattern_wins(self):
        self.assertFalse(ci_gate.filter_matches("docker/README.md", ["docker/**", "!docker/README.md"]))
        self.assertTrue(ci_gate.filter_matches("docker/a.yml", ["docker/**", "!docker/README.md"]))

    def test_double_star_slash_also_matches_no_directory(self):
        self.assertTrue(ci_gate.filter_matches("services/Dockerfile", ["services/**/Dockerfile"]))
        self.assertTrue(ci_gate.filter_matches("services/a/b/Dockerfile", ["services/**/Dockerfile"]))
        self.assertTrue(ci_gate.filter_matches("README.md", ["**/README.md"]))
        self.assertTrue(ci_gate.filter_matches("docs/x/README.md", ["**/README.md"]))
        self.assertFalse(ci_gate.filter_matches("services/Dockerfile.dev", ["services/**/Dockerfile"]))

    def test_unsupported_syntax_is_refused(self):
        with self.assertRaises(ValueError):
            ci_gate.glob_regex("docs/?.md")


class RequiredChecks(unittest.TestCase):
    def test_a_backend_only_change_requires_backend_and_security_but_not_frontend(self):
        req = required(["services/auth-service/src/main/A.java"])
        self.assertEqual(sorted(req), ["backend-ci.yml", "mobile-ci.yml", "security-ci.yml"])

    def test_a_frontend_change_also_requires_frontend_ci(self):
        self.assertIn("frontend-ci.yml", required(["frontend/apps/web/src/a.ts"]))

    def test_branch_and_negated_path_filters_apply(self):
        self.assertIn("deploy.yml", required(["docker/compose.yml"]))
        self.assertNotIn("deploy.yml", required(["docker/README.md"]))
        self.assertNotIn("deploy.yml", required(["docker/compose.yml"], base="master"))

    def test_ignored_and_dispatch_only_workflows_are_never_required(self):
        req = required(["anything.txt"])
        self.assertNotIn("ci-gate.yml", req)
        self.assertNotIn("dispatch-only.yml", req)

    def test_matrix_jobs_match_by_their_name_pattern(self):
        container = next(e for e in required(["x"])["security-ci.yml"] if e.job.startswith("Container scan"))
        self.assertTrue(container.pattern.match("Container scan (auth-service)"))
        self.assertFalse(container.pattern.match("Container scan"))


class Judge(unittest.TestCase):
    LOGS = {11: "x\n2026-10-04T00:00:00Z Unit test evidence: 1415 tests ran in 12 modules (0 failures, 0 errors; 3 skipped, not counted)\n"}

    def judge(self, req, runs, jobs, logs=None):
        logs = self.LOGS if logs is None else logs
        return ci_gate.judge(req, runs, jobs, lambda job_id: logs.get(job_id, ""))

    def backend_only(self, backend_jobs, backend_status="completed"):
        req = required(["services/auth-service/src/main/A.java"])
        runs = {"backend-ci.yml": run(1, backend_status), "security-ci.yml": run(2), "mobile-ci.yml": run(3)}
        jobs = {
            1: backend_jobs,
            2: [job(21, "Secret scan"), job(22, "Container scan (a)"), job(23, "Container scan (b)")],
            3: [job(31, "Legacy mobile (advisory)", "failure")],
        }
        return self.judge(req, runs, jobs)

    def test_a_backend_only_change_with_its_checks_green_passes(self):
        failures, report = self.backend_only([job(11, "Build & unit tests")])
        self.assertEqual(failures, [])
        self.assertIn("backend-ci.yml / Build & unit tests: success (unit tests 1415)", report)
        self.assertIn("mobile-ci.yml / Legacy mobile (advisory): failure (advisory, continue-on-error)", report)

    def test_a_failed_required_job_fails_the_gate(self):
        failures, _ = self.backend_only([job(11, "Build & unit tests", "failure")])
        self.assertEqual(failures, ["backend-ci.yml / Build & unit tests: failure"])

    def test_an_unexpected_skip_fails_the_gate(self):
        failures, _ = self.backend_only([job(11, "Build & unit tests", "skipped")])
        self.assertEqual(failures, ["backend-ci.yml / Build & unit tests: skipped, and the policy allows no skip for it"])

    def test_zero_tests_fail_the_gate(self):
        req = required(["services/a/B.java"])
        runs = {"backend-ci.yml": run(1), "security-ci.yml": run(2), "mobile-ci.yml": run(3)}
        jobs = {1: [job(11, "Build & unit tests")], 2: [job(21, "Secret scan"), job(22, "Container scan (a)")],
                3: [job(31, "Legacy mobile (advisory)")]}
        zero = {11: "Unit test evidence: 0 tests ran in 0 modules (0 failures, 0 errors; 0 skipped, not counted)"}
        failures, _ = self.judge(req, runs, jobs, zero)
        self.assertEqual(len(failures), 1)
        self.assertIn("unit tests 0, below 1", failures[0])
        failures, _ = self.judge(req, runs, jobs, {11: "no evidence line at all"})
        self.assertIn("unit tests 0, below 1", failures[0])

    def test_an_unreadable_log_fails_the_gate_and_says_so(self):
        req = required(["services/a/B.java"])
        runs = {"backend-ci.yml": run(1), "security-ci.yml": run(2), "mobile-ci.yml": run(3)}
        jobs = {1: [job(11, "Build & unit tests")], 2: [job(21, "Secret scan"), job(22, "Container scan (a)")],
                3: [job(31, "Legacy mobile (advisory)")]}
        error = ci_gate.urllib.error.HTTPError("u", 503, "Egress is over the account limit.", {}, None)
        failures, report = ci_gate.judge(req, runs, jobs, mock.Mock(side_effect=error))
        self.assertEqual(failures, [
            "backend-ci.yml / Build & unit tests: could not read the log of job 11, so its test evidence is unknown "
            "(HTTP Error 503: Egress is over the account limit.)"])
        self.assertIn("backend-ci.yml / Build & unit tests: success (log not read)", report)

    def test_a_missing_run_job_or_matrix_job_fails_the_gate(self):
        req = required(["services/a/B.java"])
        runs = {"security-ci.yml": run(2), "mobile-ci.yml": run(3)}
        jobs = {2: [job(21, "Secret scan")], 3: [job(31, "Legacy mobile (advisory)")]}
        failures, _ = self.judge(req, runs, jobs)
        self.assertIn("backend-ci.yml: required, but no run for this commit", failures)
        self.assertTrue(any("Container scan" in f and "missing" in f for f in failures))

    def test_a_run_still_in_progress_at_the_deadline_fails_the_gate(self):
        failures, _ = self.backend_only([job(11, "Build & unit tests")], backend_status="in_progress")
        self.assertEqual(failures, ["backend-ci.yml: still in_progress when the gate stopped waiting"])

    def test_a_policy_skip_is_reported_not_failed(self):
        req = required(["docker/compose.yml"])
        runs = {"backend-ci.yml": run(1), "security-ci.yml": run(2), "mobile-ci.yml": run(3), "deploy.yml": run(4)}
        jobs = {1: [job(11, "Build & unit tests")], 2: [job(21, "Secret scan"), job(22, "Container scan (a)")],
                3: [job(31, "Legacy mobile (advisory)")], 4: [job(41, "Build images"), job(42, "Deploy", "skipped")]}
        failures, report = self.judge(req, runs, jobs)
        self.assertEqual(failures, [])
        self.assertIn("deploy.yml / Deploy: skipped (dispatch only)", report)

    def test_the_repository_evidence_patterns_read_real_summary_lines(self):
        policy = json.loads(ci_gate.POLICY.read_text(encoding="utf-8"))
        pattern = {rule["label"]: rule["pattern"] for rule in policy["evidence"]}
        self.assertEqual(ci_gate.evidence_count("      Tests  928 passed (928)", pattern["vitest tests"]), 928)
        self.assertEqual(ci_gate.evidence_count("      Tests  925 passed | 3 skipped (928)", pattern["vitest tests"]), 925)
        self.assertEqual(ci_gate.evidence_count("Tests:       560 passed, 560 total", pattern["jest tests"]), 560)
        self.assertEqual(ci_gate.evidence_count("Tests:       2 skipped, 560 passed, 562 total", pattern["jest tests"]), 560)
        self.assertEqual(ci_gate.evidence_count(
            "Unit test evidence: 2894 tests ran in 12 modules (0 failures, 0 errors; 4 skipped, not counted)",
            pattern["unit tests"]), 2894)
        # The summary line of frontend/scripts/contracts/openapi-comparison.mjs (#681).
        self.assertEqual(ci_gate.evidence_count(
            "OpenAPI contract comparison passed: parking-service (10 operations, 6 schemas)",
            pattern["parking OpenAPI operations compared"]), 10)
        # The summary line of frontend/scripts/contracts/error-catalogue.mjs (#674).
        self.assertEqual(ci_gate.evidence_count(
            "Error catalogue coverage passed: 124 codes, each with a tr and an en message.",
            pattern["error catalogue codes"]), 124)
        # The summary line of frontend/scripts/contracts/client-operations.mjs.
        self.assertEqual(ci_gate.evidence_count(
            "Client operation coverage passed: 130 operations of the shared client, each mapped by a controller (177 mappings read).",
            pattern["client operations compared"]), 130)
        # The summary line of frontend/scripts/contracts/enum-labels.mjs (#809).
        self.assertEqual(ci_gate.evidence_count(
            "Enum label coverage passed: 19 constants in 2 enums, each with a tr and an en label.",
            pattern["labelled enum constants"]), 19)
        # The summary line of frontend/apps/web/scripts/validate-i18n-parity.mjs.
        self.assertEqual(ci_gate.evidence_count(
            "i18n parity OK: 2058 texts in each language", pattern["texts compared in both languages"]), 2058)

    def test_a_handful_of_tests_is_no_evidence_for_the_repository_policy(self):
        # What a wrong include, tag or --filter leaves of a job that stays green. In the web job the focused
        # suites of the web app run before the whole one, and match its pattern.
        few = {"unit tests": "Unit test evidence: 12 tests ran in 12 modules (0 failures, 0 errors; 0 skipped, not counted)",
               "vitest tests": "      Tests  96 passed (96)\n      Tests  61 passed (61)\n      Tests  114 passed (114)",
               "jest tests": "Tests:       11 passed, 11 total\nTests:       7 passed, 7 total"}
        # The same lines of the runs on 2026-12-23.
        full = {"unit tests": "Unit test evidence: 5947 tests ran in 12 modules (0 failures, 0 errors; 3 skipped, not counted)",
                "vitest tests": "      Tests  1136 passed (1136)\n      Tests  3586 passed (3586)",
                "jest tests": "Tests:       18 passed, 18 total\nTests:       2132 passed, 2132 total"}
        rules = {rule["label"]: rule for rule in json.loads(ci_gate.POLICY.read_text(encoding="utf-8"))["evidence"]}
        for label in few:
            with self.subTest(label=label):
                self.assertLess(ci_gate.evidence_count(few[label], rules[label]["pattern"]), rules[label]["min"])
                self.assertGreater(ci_gate.evidence_count(full[label], rules[label]["pattern"]), rules[label]["min"])

    def test_a_module_whose_unit_tests_all_stopped_running_is_noticed(self):
        rule = next(rule for rule in json.loads(ci_gate.POLICY.read_text(encoding="utf-8"))["evidence"]
                    if rule["label"] == "modules with unit tests")
        line = "Unit test evidence: 5600 tests ran in {} modules (0 failures, 0 errors; 3 skipped, not counted)"
        self.assertEqual(ci_gate.evidence_count(line.format(12), rule["pattern"]), rule["min"])
        self.assertLess(ci_gate.evidence_count(line.format(11), rule["pattern"]), rule["min"])

    def test_evidence_ignores_ansi_colour_codes(self):
        self.assertEqual(ci_gate.evidence_count("\x1b[2m Tests \x1b[22m \x1b[1m\x1b[32m928 passed\x1b[39m", r"Tests\s+(\d+) passed"), 928)


class JobLogDownload(unittest.TestCase):
    """GitHub.job_log against a fake logs endpoint and fake storage, on a clock that only sleep() moves."""

    def setUp(self):
        self.now = 0
        self.api_requests, self.storage_requests = [], []
        self.api_errors, self.storage_errors = [], []  # raised in order, one per request; then requests succeed

        def api_open(request, timeout):
            self.api_requests.append(request)
            if self.api_errors:
                raise self.api_errors.pop(0)
            location = f"https://storage.example/log?sig={len(self.api_requests)}"
            raise ci_gate.urllib.error.HTTPError(request.full_url, 302, "Found", {"Location": location}, None)

        def storage_open(request, timeout):
            self.storage_requests.append(request)
            if self.storage_errors:
                raise self.storage_errors.pop(0)
            return io.BytesIO(b"Unit test evidence: 5 tests")

        def sleep(seconds):
            self.now += seconds

        for target, name, fake in (
            (ci_gate.urllib.request, "build_opener", lambda *handlers: mock.Mock(open=api_open)),
            (ci_gate.urllib.request, "urlopen", storage_open),
            (ci_gate.time, "sleep", sleep),
            (ci_gate.time, "monotonic", lambda: self.now),
            (ci_gate, "print", lambda *args, **kwargs: None),
        ):
            patcher = mock.patch.object(target, name, fake, create=name == "print")
            patcher.start()
            self.addCleanup(patcher.stop)
        self.github = ci_gate.GitHub("o/r", "secret-token")

    @staticmethod
    def http_error(code, reason="Egress is over the account limit."):
        return ci_gate.urllib.error.HTTPError("u", code, reason, {}, None)

    def test_a_503_from_storage_is_retried_with_a_new_url_and_without_the_token(self):
        self.storage_errors = [self.http_error(503)]
        self.assertEqual(self.github.job_log(7), "Unit test evidence: 5 tests")
        self.assertEqual([request.full_url for request in self.storage_requests],
                         ["https://storage.example/log?sig=1", "https://storage.example/log?sig=2"])
        for request in self.api_requests:
            self.assertEqual(request.get_header("Authorization"), "Bearer secret-token")
        for request in self.storage_requests:
            self.assertNotIn("secret-token", str(request.header_items()) + request.full_url)

    def test_other_transient_errors_are_retried(self):
        self.api_errors = [self.http_error(429), self.http_error(502)]
        self.storage_errors = [TimeoutError("timed out"), ConnectionResetError("reset"),
                               ci_gate.http.client.IncompleteRead(b"Unit")]
        self.assertEqual(self.github.job_log(7), "Unit test evidence: 5 tests")
        self.assertEqual((len(self.api_requests), len(self.storage_requests)), (6, 4))

    def test_the_last_error_is_raised_after_all_attempts(self):
        self.storage_errors = [self.http_error(503) for _ in range(20)]
        with self.assertRaisesRegex(ci_gate.urllib.error.HTTPError, "503"):
            self.github.job_log(7)
        self.assertEqual(len(self.storage_requests), len(ci_gate.LOG_PAUSES) + 1)
        self.assertEqual(self.now, sum(ci_gate.LOG_PAUSES))

    def test_all_logs_share_one_retry_limit(self):
        self.storage_errors = [self.http_error(503) for _ in range(60)]
        for job_id in range(10):
            with self.assertRaises(ci_gate.urllib.error.HTTPError):
                self.github.job_log(job_id)
        self.assertLessEqual(self.now, ci_gate.LOG_RETRY_SECONDS)

    def test_a_permanent_error_is_not_retried(self):
        self.api_errors = [self.http_error(404, "Not Found")]
        with self.assertRaisesRegex(ci_gate.urllib.error.HTTPError, "404"):
            self.github.job_log(7)
        self.storage_errors = [self.http_error(404, "Not Found")]
        with self.assertRaisesRegex(ci_gate.urllib.error.HTTPError, "404"):
            self.github.job_log(7)
        self.assertEqual((len(self.api_requests), len(self.storage_requests), self.now), (2, 1, 0))


class TransientErrors(unittest.TestCase):
    def test_a_transient_server_error_is_retried(self):
        calls = []

        def flaky(path, raw):
            calls.append(path)
            if len(calls) == 1:
                raise ci_gate.urllib.error.HTTPError("u", 502, "Bad Gateway", {}, None)
            return {"ok": True}

        github = ci_gate.GitHub("o/r", "t")
        github._get_once = flaky
        original_sleep = ci_gate.time.sleep
        ci_gate.time.sleep = lambda seconds: None
        try:
            self.assertEqual(github._get("actions/runs"), {"ok": True})
        finally:
            ci_gate.time.sleep = original_sleep
        self.assertEqual(len(calls), 2)

    def test_a_client_error_is_not_retried(self):
        github = ci_gate.GitHub("o/r", "t")
        calls = []

        def forbidden(path, raw):
            calls.append(path)
            raise ci_gate.urllib.error.HTTPError("u", 403, "Forbidden", {}, None)

        github._get_once = forbidden
        with self.assertRaises(ci_gate.urllib.error.HTTPError):
            github._get("actions/runs")
        self.assertEqual(len(calls), 1)


class Policy(unittest.TestCase):
    def test_a_policy_entry_for_a_missing_workflow_or_job_is_stale(self):
        stale = {"allowed_skips": [{"workflow": "deploy.yml", "job": "Gone", "reason": "x"}],
                 "evidence": [{"workflow": "nope.yml", "job": "x", "label": "l", "pattern": "p", "min": 1}],
                 "ignore_workflows": ["ci-gate.yml"]}
        self.assertEqual(ci_gate.validate_policy(stale, WORKFLOWS),
                         {"allowed_skips": ["policy allowed_skips: deploy.yml has no job 'Gone'"],
                          "evidence": ["policy evidence: no workflow nope.yml"], "ignore_workflows": []})

    def test_an_entry_in_transition_may_name_a_job_that_is_not_there(self):
        entry = {"workflow": "nope.yml", "job": "x", "transition": "added by the next pull request"}
        for section in ("allowed_skips", "evidence"):
            self.assertEqual(ci_gate.validate_policy({section: [entry]}, WORKFLOWS)[section], [])
            self.assertEqual(len(ci_gate.validate_policy({section: [{**entry, "transition": ""}]}, WORKFLOWS)[section]), 1)

    def test_the_repository_policy_matches_the_repository_workflows(self):
        policy = json.loads(ci_gate.POLICY.read_text(encoding="utf-8"))
        stale = ci_gate.validate_policy(policy, ci_gate.load_workflows())
        self.assertEqual(stale, {"allowed_skips": [], "evidence": [], "ignore_workflows": []})

    def run_main(self, policy):
        with tempfile.TemporaryDirectory() as tmp:
            changed, path = Path(tmp, "changed.txt"), Path(tmp, "policy.json")
            changed.write_text("README.md\n", encoding="utf-8")
            path.write_text(json.dumps(policy), encoding="utf-8")
            github = mock.Mock(latest_runs=lambda sha: {}, jobs=lambda run_id: [])
            with mock.patch.object(ci_gate, "POLICY", path), mock.patch.object(ci_gate, "GitHub", return_value=github), \
                    mock.patch.object(ci_gate, "load_workflows", return_value={}), \
                    mock.patch("sys.stdout", new_callable=io.StringIO) as out:
                code = ci_gate.main(["--repository", "o/r", "--head-sha", "x", "--base-ref", "api",
                                     "--timeout-minutes", "0", "--changed-file-list", str(changed)])
            return code, out.getvalue()

    def test_a_stale_evidence_rule_fails_and_a_stale_skip_is_only_noted(self):
        # The policy is the base branch's: a pull request that removes a job and its skip must be able to pass.
        code, out = self.run_main({"evidence": [{"workflow": "gone.yml", "job": "x"}]})
        self.assertEqual(code, 1)
        self.assertIn("CI gate policy is stale:\n  policy evidence: no workflow gone.yml", out)
        code, out = self.run_main({"allowed_skips": [{"workflow": "gone.yml", "job": "x", "reason": "r"}],
                                   "ignore_workflows": ["old.yml"]})
        self.assertEqual(code, 0, out)
        self.assertIn("Note: policy allowed_skips: no workflow gone.yml", out)
        self.assertIn("Note: policy ignore_workflows: no workflow old.yml", out)

    def test_every_entry_in_transition_is_named_in_the_log(self):
        entry = {"workflow": "next.yml", "job": "x", "reason": "r", "transition": "comes with the next pull request"}
        for section in ("allowed_skips", "evidence"):
            code, out = self.run_main({section: [entry]})
            self.assertEqual(code, 0, out)
            self.assertIn(f"Note: policy {section}: next.yml / x is in transition: comes with the next pull request", out)

    def test_every_repository_workflow_filter_uses_supported_syntax(self):
        for name, workflow in ci_gate.load_workflows().items():
            trigger = ci_gate.pull_request_trigger(workflow) or {}
            for key in ("paths", "paths-ignore", "branches", "branches-ignore"):
                for pattern in trigger.get(key) or []:
                    ci_gate.glob_regex(pattern.lstrip("!"))  # raises on unsupported syntax


class BaseBranchDecides(unittest.TestCase):
    """The step of ci-gate.yml that takes the gate from the base branch, run in a small repository."""
    FILES = ("scripts/ci/ci_gate.py", ".github/ci-gate-policy.json")

    def setUp(self):
        workflow = yaml.safe_load((ci_gate.WORKFLOWS / "ci-gate.yml").read_text(encoding="utf-8"))
        self.steps = workflow["jobs"]["gate"]["steps"]
        self.step = next(step for step in self.steps if step.get("id") == "base")
        tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(tmp.cleanup)
        self.repo, self.temp = Path(tmp.name, "repo"), Path(tmp.name, "runner")
        self.repo.mkdir()
        self.temp.mkdir()
        self.git("init", "-q", "-b", "api")
        self.commit({**dict.fromkeys(self.FILES, "base"), ".github/workflows/w.yml": "base", "a.txt": "1"})

    def git(self, *args):
        command = ["git", "-c", "user.name=t", "-c", "user.email=t@example.test", "-c", "core.autocrlf=false", *args]
        return subprocess.run(command, cwd=self.repo, check=True, capture_output=True, text=True).stdout.strip()

    def commit(self, files):
        for name, text in files.items():
            path = self.repo / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text, encoding="utf-8")
        self.git("add", "-A")
        self.git("commit", "-q", "-m", "x")

    def pull_request(self, files, merge=True):
        """Check out what GitHub does: the merge of a branch with these files into an api that moved on."""
        self.git("switch", "-q", "-c", "topic")
        self.commit(files)
        head = self.git("rev-parse", "HEAD")
        self.git("switch", "-q", "api")
        self.commit({"moved-on.txt": "x"})
        self.git("update-ref", "refs/remotes/origin/api", "HEAD")
        if merge:
            self.git("merge", "-q", "--no-ff", "-m", "merge", "topic")
        return head

    def take(self, head):
        output = self.temp / "output"
        output.write_text("", encoding="utf-8")
        result = subprocess.run([shutil.which("bash"), "-c", self.step["run"]], cwd=self.repo, capture_output=True, text=True,
                                env={**os.environ, "HEAD_SHA": head, "BASE_REF": "api", "GITHUB_OUTPUT": output.as_posix(),
                                     "RUNNER_TEMP": self.temp.as_posix()})
        return result, output.read_text(encoding="utf-8")

    def taken(self, name):
        return (self.temp / "base-gate" / name).read_text(encoding="utf-8")

    def test_a_pull_request_that_changes_the_gate_is_judged_by_the_base_version(self):
        for file in self.FILES:
            with self.subTest(file=file):
                self.setUp()
                result, output = self.take(self.pull_request({file: "own", ".github/workflows/w.yml": "own"}))
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
                self.assertEqual([self.taken(name) for name in self.FILES], ["base", "base"])
                self.assertEqual(self.taken(".github/workflows/w.yml"), "own")
                self.assertEqual(output, "own=true\n")

    def test_the_job_limit_leaves_room_for_both_versions(self):
        job = yaml.safe_load((ci_gate.WORKFLOWS / "ci-gate.yml").read_text(encoding="utf-8"))["jobs"]["gate"]
        waits = [int(step["run"].split("--timeout-minutes ")[1].split()[0]) for step in self.steps
                 if "--timeout-minutes" in step.get("run", "")]
        self.assertEqual(waits, [80, 5])
        logs = len(waits) * ci_gate.LOG_RETRY_SECONDS / 60
        self.assertGreaterEqual(job["timeout-minutes"], sum(waits) + logs + 5)  # 5 for the steps before

    def test_another_pull_request_runs_no_version_of_its_own_and_lists_only_its_files(self):
        result, output = self.take(self.pull_request({"a.txt": "2"}))
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(output, "own=false\n")
        self.assertEqual((self.temp / "changed-files.txt").read_text(encoding="utf-8").split(), ["a.txt"])

    def test_a_name_beyond_ascii_reaches_the_path_filters_as_it_is(self):
        # By default Git writes it as "docker/\\305\\237ehir.yml", with the quotes, and that matches no filter.
        result, _ = self.take(self.pull_request({"docker/şehir.yml": "x"}))
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        with self.subTest("ci-gate.yml"):
            self.assertEqual((self.temp / "changed-files.txt").read_text(encoding="utf-8"), "docker/şehir.yml\n")
        with self.subTest("ci_gate.py"), mock.patch.object(ci_gate, "ROOT", self.repo):
            self.assertEqual(ci_gate.changed_files("api"), ["docker/şehir.yml"])

    def test_it_fails_when_the_base_commit_or_its_gate_is_unknown(self):
        head = self.pull_request({"a.txt": "2"})
        self.assertNotEqual(self.take("0" * 40)[0].returncode, 0)
        self.git("update-ref", "refs/remotes/origin/api", head)  # HEAD^1 is not on the base branch
        self.assertNotEqual(self.take(head)[0].returncode, 0)
        for case in ({"merge": False}, {"missing": True}):
            with self.subTest(**case):
                self.setUp()
                if case.get("missing"):
                    self.git("rm", "-q", self.FILES[1])
                    self.git("commit", "-q", "-m", "x")
                result, output = self.take(self.pull_request({"a.txt": "2"}, merge=case.get("merge", True)))
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(output, "")

    def test_the_base_version_judges_and_the_own_version_only_adds(self):
        judge = self.steps[self.steps.index(self.step) + 1]
        self.assertFalse({"if", "continue-on-error"} & (judge.keys() | self.step.keys()))
        self.assertIn('python3 -I "$RUNNER_TEMP/base-gate/scripts/ci/ci_gate.py"', judge["run"])
        extra = self.steps[-1]
        self.assertEqual(extra["if"], "${{ !cancelled() && steps.base.outputs.own == 'true' }}")
        self.assertTrue(extra["run"].startswith("python3 scripts/ci/ci_gate.py "))
        self.assertNotIn("continue-on-error", extra)
        for step in (judge, extra):
            self.assertIn('--changed-file-list "$RUNNER_TEMP/changed-files.txt"', step["run"])


class BackendIntegrationShards(unittest.TestCase):
    """The repository's Backend integration matrix (CI merge throughput S2): the gate judges each shard
    on its own, with its own test evidence, and allows only the out-of-scope skip of the whole job."""

    JOB = "Integration tests (Testcontainers, ${{ matrix.shard }})"

    @classmethod
    def setUpClass(cls):
        cls.workflows = ci_gate.load_workflows()
        cls.policy = json.loads(ci_gate.POLICY.read_text(encoding="utf-8"))

    def expected(self):
        required = ci_gate.required_checks(self.workflows, self.policy, "api", ["services/auth-service/src/main/A.java"])[0]
        (expected,) = [e for e in required["backend-integration.yml"] if e.job.startswith("Integration tests")]
        return expected

    def judge(self, jobs: list[dict], logs: dict[int, str]):
        return ci_gate.judge({"backend-integration.yml": [self.expected()]}, {"backend-integration.yml": run(1)},
                             {1: jobs}, lambda job_id: logs.get(job_id, ""))

    def test_the_policy_names_the_matrix_job(self):
        expected = self.expected()
        self.assertEqual(expected.job, self.JOB)
        self.assertIsNotNone(expected.skip_reason)
        self.assertEqual([(rule["pattern"], rule["min"]) for rule in expected.evidence],
                         [("Integration test evidence: (\\d+) tests", 1)])

    def test_the_job_pattern_matches_each_shard_and_the_skipped_job(self):
        pattern = self.expected().pattern
        for shard in (*integration_shards.SHARDS, integration_shards.FULL, "${{ matrix.shard }}"):
            self.assertTrue(pattern.match(f"Integration tests (Testcontainers, {shard})"), shard)
        self.assertFalse(pattern.match("Integration tests (Testcontainers)"))

    def test_every_shard_needs_its_own_test_evidence(self):
        jobs = [job(10 + i, f"Integration tests (Testcontainers, {shard})")
                for i, shard in enumerate(integration_shards.SHARDS)]
        line = "Integration test evidence: {} tests ran in 2 modules (0 failures, 0 errors; 0 skipped, not counted)"
        logs = {entry["id"]: line.format(500) for entry in jobs}
        failures, report = self.judge(jobs, logs)
        self.assertEqual(failures, [])
        self.assertEqual(len(report), len(integration_shards.SHARDS))
        # The other shards' tests do not stand in for a shard that ran none.
        for entry, shard in zip(jobs, integration_shards.SHARDS):
            with self.subTest(shard=shard):
                failures, _ = self.judge(jobs, logs | {entry["id"]: line.format(0)})
                self.assertEqual(len(failures), 1)
                self.assertIn(f"(Testcontainers, {shard}): integration tests 0, below 1", failures[0])

    def test_the_shards_together_need_far_more_than_one_test_each(self):
        jobs = [job(10 + i, f"Integration tests (Testcontainers, {shard})")
                for i, shard in enumerate(integration_shards.SHARDS)]
        line = "Integration test evidence: {} tests ran in 2 modules (0 failures, 0 errors; 0 skipped, not counted)"
        logs = {entry["id"]: line.format(count) for entry, count in zip(jobs, (502, 422, 5, 307))}  # on 2026-12-23
        self.assertEqual(self.judge(jobs, logs)[0], [])
        # The tests of auth, media and ai-validation are gone but for a few.
        failures, _ = self.judge(jobs, logs | {11: line.format(6)})
        self.assertEqual(failures, [f"backend-integration.yml / {self.JOB}: integration tests 820 in 4 jobs together, below 1000"])
        # A shard that failed is the finding; the tests it did not report are none.
        failures, _ = self.judge([*jobs[:1], job(11, jobs[1]["name"], "failure"), *jobs[2:]], logs)
        self.assertEqual(failures, ["backend-integration.yml / Integration tests (Testcontainers, auth-media-ai): failure"])

    def test_an_out_of_scope_skip_is_allowed_and_a_failed_shard_is_not(self):
        failures, report = self.judge([job(1, self.JOB, "skipped")], {})
        self.assertEqual(failures, [])
        self.assertIn("skipped (path scope", report[0])
        failures, _ = self.judge([job(2, "Integration tests (Testcontainers, rest)", "failure")], {})
        self.assertEqual(failures, ["backend-integration.yml / Integration tests (Testcontainers, rest): failure"])


class RestoreDrillSourceGuards(unittest.TestCase):
    """#609, on the repository's own workflows: the drill's source-scanning helper suites run on a change
    to any file they read, in a light workflow that the gate requires from its filter. The full Docker
    drill keeps its narrow filter. #640: the filter is checked against what the suites actually read,
    and each suite has its own test minimum."""

    GUARDS = "restore-drill-01-source-guards.yml"
    DRILL = "restore-drill-01-procedure.yml"
    JOB = "Source-scanning helper tests (no Docker)"
    SUITES = ("scripts/test-recovery-evidence-contract.py", "scripts/test-recovery-persist-protocol.py")
    PREFLIGHT = "scripts/test-restore-safe-preflight.sh"
    _recorded = None

    @classmethod
    def setUpClass(cls):
        cls.workflows = ci_gate.load_workflows()
        cls.policy = json.loads(ci_gate.POLICY.read_text(encoding="utf-8"))

    def required(self, path, base="api"):
        return ci_gate.required_checks(self.workflows, self.policy, base, [path])[0]

    def guard_job(self):
        (expected,) = self.required("services/user-service/src/main/resources/application.yml")[self.GUARDS]
        return expected

    def recorded(self):
        """The repository files the two suites read, and the tests each one ran (one run per class)."""
        if RestoreDrillSourceGuards._recorded is None:
            with tempfile.TemporaryDirectory() as tmp:
                out = Path(tmp) / "recorded.json"
                subprocess.run([sys.executable, "-c", SUITE_READ_RECORDER, str(ci_gate.ROOT), str(out), *self.SUITES],
                               cwd=ci_gate.ROOT, check=True, capture_output=True, text=True, timeout=600)
                RestoreDrillSourceGuards._recorded = json.loads(out.read_text(encoding="utf-8"))
        return RestoreDrillSourceGuards._recorded

    def suite_labels(self):
        """{suite: label} from the guard job's `suite "<label>" <suite>` lines."""
        script = "\n".join(step.get("run", "") for step in self.workflows[self.GUARDS]["jobs"]["source-guards"]["steps"])
        return {suite: label for label, suite in re.findall(r'^\s*suite "([^"]+)" (\S+)$', script, re.M)}

    def evidence_log(self, counts):
        labels = self.suite_labels()
        return "".join(f"2026-11-25T10:00:01.0000000Z {labels[suite]} suite evidence: {count} tests\n"
                       for suite, count in counts.items())

    def test_a_change_to_a_source_the_suites_read_requires_the_guards_and_not_the_drill(self):
        for path in (
            # recovery_persist_protocol.py reads the auth application.yml and the auth main Java tree.
            "services/auth-service/src/main/resources/application.yml",
            "services/auth-service/src/main/java/com/parkio/auth/application/durable/CheckpointWatermark.java",
            # Its fixture-key scan reads every services/*/src/main tree, docker/ and .github/.
            "services/user-service/src/main/resources/application.yml",
            "services/gateway-service/src/main/java/com/parkio/gateway/GatewayServiceApplication.java",
            "docker/docker-compose.apps.yml",
            "docker/caddy/Caddyfile",
            ".github/workflows/frontend-ci.yml",
            ".github/ci-gate-policy.json",
        ):
            for base in ("api", "master"):
                with self.subTest(path=path, base=base):
                    required = self.required(path, base)
                    self.assertIn(self.GUARDS, required)
                    self.assertNotIn(self.DRILL, required)

    def test_the_drill_keeps_its_own_paths_and_the_guards_run_with_it(self):
        for path in (
            "services/auth-service/src/main/java/com/parkio/auth/application/AccountErasureApplicationService.java",
            "services/parking-service/src/main/resources/db/migration/V10__create_idempotency_records.sql",
            "services/auth-service/src/test/resources/durable-erasure-evidence/v2/producer.json",
            "docker/docker-compose.yml",
            "scripts/lib/recovery_evidence_contract.py",
            "scripts/lib/recovery_persist_protocol.py",
            "scripts/test-recovery-evidence-contract.py",
        ):
            with self.subTest(path=path):
                required = self.required(path)
                self.assertIn(self.DRILL, required)
                self.assertIn(self.GUARDS, required)

    def test_a_change_the_suites_do_not_read_requires_neither(self):
        for path in (
            "frontend/apps/web/src/main.tsx",
            "docs/operations/ci-gate.md",
            "services/auth-service/src/test/java/com/parkio/auth/AuthServiceApplicationTests.java",
            "services/auth-service/build.gradle.kts",
            "scripts/smoke-hosted-beta.sh",
        ):
            with self.subTest(path=path):
                required = self.required(path)
                self.assertNotIn(self.GUARDS, required)
                self.assertNotIn(self.DRILL, required)

    def test_the_gate_requires_the_guard_job_without_a_skip(self):
        expected = self.guard_job()
        self.assertEqual(expected.job, self.JOB)
        self.assertIsNone(expected.skip_reason)
        self.assertFalse(expected.advisory)
        runs = {self.GUARDS: run(9)}
        failures, _ = ci_gate.judge({self.GUARDS: [expected]}, runs, {9: [job(91, self.JOB, "skipped")]}, lambda _: "")
        self.assertEqual(failures, [f"{self.GUARDS} / {self.JOB}: skipped, and the policy allows no skip for it"])

    def test_each_suite_has_its_own_minimum_at_its_test_count(self):
        # One rule per suite, reading only that suite's evidence line, with the suite's current test count as
        # its floor: a suite that loses a test fails the gate, and one that gains a test must raise its floor.
        rules = self.guard_job().evidence
        labels = self.suite_labels()
        tests = self.recorded()["tests"]
        self.assertEqual(sorted(labels), sorted(self.SUITES))
        self.assertEqual(len(rules), len(self.SUITES))
        for suite in self.SUITES:
            with self.subTest(suite=suite):
                self.assertGreater(tests[suite], 0)
                line = self.evidence_log({suite: tests[suite]})
                (rule,) = [rule for rule in rules if ci_gate.evidence_count(line, rule["pattern"])]
                self.assertEqual(ci_gate.evidence_count(line, rule["pattern"]), tests[suite])
                if rule.get("transition"):  # the next pull request removes tests or renames the job
                    self.assertLessEqual(rule["min"], tests[suite])
                else:
                    self.assertEqual(rule["min"], tests[suite])

    def test_a_suite_that_runs_too_few_tests_fails_the_gate_on_its_own(self):
        expected = self.guard_job()
        floors = {}
        for suite in self.SUITES:
            line = self.evidence_log({suite: 1})
            floors[suite] = next(rule["min"] for rule in expected.evidence if ci_gate.evidence_count(line, rule["pattern"]))
        runs, jobs = {self.GUARDS: run(9)}, {9: [job(91, self.JOB)]}

        def judged(counts):
            return ci_gate.judge({self.GUARDS: [expected]}, runs, jobs, lambda _: self.evidence_log(counts))[0]

        self.assertEqual(judged(floors), [])
        for short in self.SUITES:
            with self.subTest(short=short):
                # The other suite runs far more than the old summed minimum (66) needed.
                counts = {suite: floors[suite] - 1 if suite == short else floors[suite] + 100 for suite in self.SUITES}
                failures = judged(counts)
                self.assertEqual(len(failures), 1, failures)
                self.assertIn(f" {floors[short] - 1}, below {floors[short]} ", failures[0])
                # A suite that printed no evidence line counts 0.
                missing = {suite: floors[suite] + 100 for suite in self.SUITES if suite != short}
                self.assertEqual(len(judged(missing)), 1)

    def test_every_file_the_suites_read_is_in_the_guard_filter(self):
        # #640: the filter must list every file the suites open, not only what a comment says they read.
        reads = self.recorded()["reads"]
        for known in ("services/auth-service/src/main/resources/application.yml",
                      "services/auth-service/src/main/java/com/parkio/auth/application/AccountErasureApplicationService.java",
                      "services/auth-service/src/test/resources/durable-erasure-evidence/v2/producer.json",
                      "services/gateway-service/src/main/resources/application.yml",
                      "scripts/lib/restore-erasure-ledger.py",
                      "scripts/lib/recovery_persist_protocol.py",
                      "docker/docker-compose.yml",
                      f".github/workflows/{self.GUARDS}"):
            self.assertTrue(known in reads, known)  # the recording sees the reads the suites are known to make
        patterns = ci_gate.pull_request_trigger(self.workflows[self.GUARDS])["paths"]
        missed = [path for path in reads if not ci_gate.filter_matches(path, patterns)]
        self.assertEqual(missed, [], f"the suites read files that {self.GUARDS}'s pull_request paths do not list")

    def test_every_file_the_preflight_suite_names_runs_it(self):
        # #640: test-restore-safe-preflight.sh greps the WP-06.2B script, which no workflow running it listed.
        runners = sorted(name for name, workflow in self.workflows.items()
                         if any(self.PREFLIGHT in step.get("run", "")
                                for job_ in workflow.get("jobs", {}).values() for step in job_.get("steps", [])))
        self.assertEqual(runners, ["observability-validation.yml", self.DRILL])
        named = sorted(set(re.findall(r"\$\{ROOT\}/([A-Za-z0-9_./-]+)",
                                      (ci_gate.ROOT / self.PREFLIGHT).read_text(encoding="utf-8"))))
        self.assertIn("scripts/staging/run-wp062b-restored-stack-verification.sh", named)
        for path in named:
            probe = f"{path}/x" if (ci_gate.ROOT / path).is_dir() else path
            with self.subTest(path=path):
                self.assertIn(self.DRILL, self.required(probe))
        required = self.required("scripts/staging/run-wp062b-restored-stack-verification.sh")
        for workflow in runners:
            self.assertIn(workflow, required)

    def test_the_guard_job_runs_the_suites_that_read_sources_as_the_drill_does(self):
        def scripts(workflow, job_id):
            return "\n".join(step.get("run", "") for step in self.workflows[workflow]["jobs"][job_id]["steps"])

        guards, drill = scripts(self.GUARDS, "source-guards"), scripts(self.DRILL, "procedure")
        self.assertIn('python3 "$2" 2>&1 | tee', guards)  # the guard job's `suite` runs each suite
        for suite in self.SUITES:
            with self.subTest(suite=suite):
                self.assertIn(suite, self.suite_labels())
                self.assertIn(f"python3 {suite}\n", drill)


if __name__ == "__main__":
    unittest.main()
