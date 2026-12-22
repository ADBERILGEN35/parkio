#!/usr/bin/env python3
"""Tests for scripts/ci/select-rollback-acceptance-source.py (#289 review R2-F1), with a fake GitHub API.

- Unordered listing: the newest qualifying deploy run is chosen by created_at, whatever order the API
  returns.
- A newer run is never passed over silently: a newer run whose listing holds no unexpired manifest,
  or two, fails the selection, and so does one whose deploy job cannot be read.
- A newer build-only run becomes the build-only reference. An older run with a broken listing does
  not matter once a deploy run is chosen.
- No deploy record left ends with record=none and says "NOT RUN" (item 18 of 2026-12-22): every manifest
  expired, or no deploy run at all. Everything near that condition still fails: a manifest missing inside
  the retention, one marked expired before its time, an older manifest behind an expired one, a deploy job
  that cannot be read, a listing shorter than the API's own count, an API error.
- The workflow: only the steps on a real record depend on record=found; the unit tests, the refused
  references and the synthetic manifest always run; the last step fails unless the record was checked or
  is gone.
- Listings (#289 review R3-F1): a stale status=success listing that misses the newest run still
  yields it, through the unfiltered listing; runs in both listings are one candidate; every page of
  both listings is read, and a listing that does not end is refused; unsuccessful runs and runs on
  other branches or events are no candidates; two listings that differ are no error.
- The outputs and the summary name the chosen run, its commit, its creation time and when the API
  was listed, and say that the listings can lag; there is no bare "latest".
"""
from __future__ import annotations

import datetime
import importlib.util
import io
import os
import shutil
import subprocess
import tempfile
import unittest
import urllib.error
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock
from urllib.parse import parse_qs, urlsplit

import yaml

SCRIPT = Path(__file__).resolve().parent / "select-rollback-acceptance-source.py"
spec = importlib.util.spec_from_file_location("select_source", SCRIPT)
source = importlib.util.module_from_spec(spec)
spec.loader.exec_module(source)

NOW = datetime.datetime(2026, 10, 5, tzinfo=datetime.timezone.utc)
# The full path: a bare "bash" is the WSL launcher on Windows, which gets neither the variables nor the folder.
BASH = shutil.which("bash")
# The day of the first failure without a record: the newest deploy run (2026-09-09) lost its manifest on 2026-12-08.
AFTER_EXPIRY = datetime.datetime(2026, 12, 22, tzinfo=datetime.timezone.utc)


def run(run_id: int, created: str, sha_char: str, conclusion: str = "success", branch: str = "api",
        event: str = "workflow_dispatch") -> dict:
    return {"id": run_id, "created_at": created, "head_sha": sha_char * 40, "event": event,
            "head_branch": branch, "status": "completed", "conclusion": conclusion}


class FakeApi:
    """Answers the GitHub API paths the script calls. The two run listings are paginated; by default
    both hold `runs`, in the order given."""

    def __init__(self, runs, artifacts, deploy_jobs, filtered=None, unfiltered=None):
        self.runs, self.artifacts, self.deploy_jobs = runs, artifacts, deploy_jobs
        self.filtered = runs if filtered is None else filtered
        self.unfiltered = runs if unfiltered is None else unfiltered
        self.unlisted = {}  # by listing (filtered, unfiltered): runs the API counts but does not list
        self.calls = []

    def __call__(self, path: str) -> dict:
        self.calls.append(path)
        if path.startswith("actions/workflows/"):
            query = parse_qs(urlsplit(path).query)
            assert query["event"] == ["workflow_dispatch"] and query["branch"] == ["api"], path
            which = "filtered" if query.get("status") == ["success"] else "unfiltered"
            listing = getattr(self, which)
            per_page, page = int(query["per_page"][0]), int(query["page"][0])
            return {"workflow_runs": listing[(page - 1) * per_page:page * per_page],
                    "total_count": len(listing) + self.unlisted.get(which, 0)}
        run_id = int(path.split("/")[2])
        if "/artifacts?" in path:
            return {"artifacts": self.artifacts.get(run_id, [])}
        if "/jobs?" in path:
            return {"jobs": [{"name": source.DEPLOY_JOB, "conclusion": c} for c in self.deploy_jobs.get(run_id, [])]
                    + [{"name": "Build images + secret-safe dry-run manifest", "conclusion": "success"}]}
        raise AssertionError(path)


def artifact(expires: str = "2026-12-08T15:40:36Z", expired: bool = False) -> dict:
    return {"expired": expired, "expires_at": expires}


NEW = run(34371794213, "2026-09-09T15:40:34Z", "e")
MID = run(34352374217, "2026-09-09T12:40:16Z", "6")
OLD = run(33734515937, "2026-09-03T08:39:15Z", "9")
FAILED = run(34483619439, "2026-09-10T13:35:45Z", "a", conclusion="failure")


def choose(api: FakeApi, runs=None, now=NOW):
    return source.select(api.runs if runs is None else runs,
                         lambda r, name: api(f"actions/runs/{r['id']}/artifacts?name={name}")["artifacts"],
                         lambda r: [j["conclusion"] for j in api(f"actions/runs/{r['id']}/jobs?per_page=100")["jobs"]
                                    if j["name"] == source.DEPLOY_JOB],
                         now)


def run_main(api: FakeApi, now=NOW):
    """(exit code, stdout, GITHUB_OUTPUT, GITHUB_STEP_SUMMARY) of main() against api."""
    with tempfile.TemporaryDirectory() as tmp, mock.patch.dict(os.environ, {
            "GITHUB_API_URL": "https://api.invalid", "GITHUB_REPOSITORY": "o/r", "GITHUB_TOKEN": "t",
            "GITHUB_OUTPUT": f"{tmp}/out", "GITHUB_STEP_SUMMARY": f"{tmp}/summary"}):
        stdout = io.StringIO()
        with redirect_stdout(stdout):
            rc = source.main(get=api, now=now)
        out = Path(f"{tmp}/out").read_text() if Path(f"{tmp}/out").exists() else ""
        summary = Path(f"{tmp}/summary").read_text() if Path(f"{tmp}/summary").exists() else ""
        return rc, stdout.getvalue(), out, summary


class Selection(unittest.TestCase):
    def choose(self, api: FakeApi):
        return choose(api)

    def test_an_unordered_listing_still_yields_the_newest_deploy_run(self):
        api = FakeApi([OLD, NEW, MID], {r["id"]: [artifact()] for r in (OLD, NEW, MID)},
                      {r["id"]: ["success"] for r in (OLD, NEW, MID)})
        self.assertEqual(self.choose(api)["deployed"][0]["id"], NEW["id"])

    def test_a_newer_run_without_exactly_one_manifest_fails_instead_of_falling_back(self):
        for listing in ([], [artifact(), artifact()], [artifact(expired=True)]):
            with self.subTest(listing=len(listing)):
                api = FakeApi([OLD, MID, NEW], {NEW["id"]: listing, MID["id"]: [artifact()], OLD["id"]: [artifact()]},
                              {r["id"]: ["success"] for r in (OLD, NEW, MID)})
                with self.assertRaisesRegex(source.Refused, rf"run {NEW['id']} .* not exactly one\. Refusing to pass over it"):
                    self.choose(api)

    def test_a_newer_run_whose_deploy_job_cannot_be_read_fails(self):
        api = FakeApi([MID, NEW], {NEW["id"]: [artifact()], MID["id"]: [artifact()]},
                      {NEW["id"]: [], MID["id"]: ["success"]})
        with self.assertRaisesRegex(source.Refused, rf"cannot tell whether run {NEW['id']} "):
            self.choose(api)

    def test_a_newer_build_only_run_is_the_build_only_reference(self):
        api = FakeApi([OLD, NEW, MID], {r["id"]: [artifact()] for r in (OLD, NEW, MID)},
                      {NEW["id"]: ["skipped"], MID["id"]: ["success"], OLD["id"]: ["success"]})
        chosen = self.choose(api)
        self.assertEqual(chosen["deployed"][0]["id"], MID["id"])
        self.assertEqual(chosen["build_only"][0]["id"], NEW["id"])

    def test_an_older_broken_listing_does_not_matter_once_a_deploy_run_is_chosen(self):
        api = FakeApi([OLD, NEW], {NEW["id"]: [artifact()], OLD["id"]: []}, {NEW["id"]: ["success"], OLD["id"]: ["skipped"]})
        chosen = self.choose(api)
        self.assertEqual(chosen["deployed"][0]["id"], NEW["id"])
        self.assertIsNone(chosen["build_only"])

    def test_only_build_only_runs_means_there_is_no_deploy_record(self):
        api = FakeApi([NEW], {NEW["id"]: [artifact()]}, {NEW["id"]: ["skipped"]})
        chosen = self.choose(api)
        self.assertIsNone(chosen["deployed"])
        self.assertIsNone(chosen["expired"])
        self.assertEqual(chosen["build_only"][0]["id"], NEW["id"])


class NoRecordLeft(unittest.TestCase):
    """record=none is the one relaxed outcome, so each condition of it has a test on both sides."""

    def assert_not_run(self, result):
        rc, stdout, out, summary = result
        self.assertEqual(rc, 0, stdout)
        self.assertIn("record=none\n", out)
        self.assertNotIn("record=found", out)
        self.assertNotIn("run_id=", out)
        self.assertIn("### Real deploy record: NOT RUN", summary)
        self.assertIn("were therefore **not run**", summary)
        self.assertIn("::notice title=Real deploy record: NOT RUN::", stdout)

    def assert_failed(self, result, reason):
        rc, stdout, out, summary = result
        self.assertEqual(rc, 1, stdout)
        self.assertIn("::error::", stdout)
        self.assertIn(reason, stdout)
        self.assertEqual(out, "")
        self.assertNotIn("NOT RUN", stdout + summary)

    def deployed(self, *runs, artifacts=None):
        return FakeApi(list(runs), artifacts or {}, {r["id"]: ["success"] for r in runs})

    def test_every_manifest_removed_after_its_retention_is_not_run(self):
        # What the API answers since 2026-12-08: the runs are listed, their artifact listings are empty.
        result = run_main(self.deployed(NEW, MID, OLD), AFTER_EXPIRY)
        self.assert_not_run(result)
        self.assertIn(f"expired_reference={NEW['id']}/invite-production-manifest-{NEW['head_sha']}\n", result[2])

    def test_a_manifest_still_listed_as_expired_is_not_run(self):
        self.assert_not_run(run_main(self.deployed(NEW, artifacts={NEW["id"]: [artifact(expired=True)]}), AFTER_EXPIRY))

    def test_no_run_at_all_is_not_run_without_an_expired_reference(self):
        result = run_main(self.deployed(), AFTER_EXPIRY)
        self.assert_not_run(result)
        self.assertIn("expired_reference=\n", result[2])

    def test_a_live_build_only_manifest_is_no_deploy_record_and_must_still_be_refused(self):
        recent = run(34500000002, "2026-12-01T00:00:00Z", "d")
        api = FakeApi([recent, NEW], {recent["id"]: [artifact("2027-03-01T00:00:00Z")]},
                      {recent["id"]: ["skipped"], NEW["id"]: ["success"]})
        result = run_main(api, AFTER_EXPIRY)
        self.assert_not_run(result)
        self.assertIn(f"build_only_reference={recent['id']}/", result[2])

    def test_the_retention_decides_to_the_second(self):
        limit = source.moment(NEW["created_at"]) + source.RETENTION
        self.assert_failed(run_main(self.deployed(NEW), limit), "not exactly one")
        self.assert_not_run(run_main(self.deployed(NEW), limit + datetime.timedelta(seconds=1)))

    def test_a_manifest_missing_inside_the_retention_fails(self):
        self.assert_failed(run_main(self.deployed(NEW, OLD)), "holds 0 unexpired")

    def test_a_manifest_marked_expired_before_its_time_fails(self):
        api = self.deployed(NEW, artifacts={NEW["id"]: [artifact("2027-01-01T00:00:00Z", expired=True)]})
        self.assert_failed(run_main(api, AFTER_EXPIRY), "holds 0 unexpired")

    def test_an_old_run_with_two_live_manifests_fails(self):
        live = artifact("2027-01-01T00:00:00Z")
        self.assert_failed(run_main(self.deployed(NEW, artifacts={NEW["id"]: [live, live]}), AFTER_EXPIRY),
                           "holds 2 unexpired")

    def test_a_live_manifest_listed_next_to_an_expired_one_is_checked(self):
        live = artifact("2027-01-01T00:00:00Z")
        for listed in ([artifact(expired=True), live], [live, artifact(expired=True)]):
            rc, _, out, _ = run_main(self.deployed(NEW, artifacts={NEW["id"]: listed}), AFTER_EXPIRY)
            self.assertEqual(rc, 0)
            self.assertIn("record=found\n", out)

    def test_a_manifest_past_its_time_but_not_marked_expired_is_still_checked(self):
        # Then the download decides: the record is only gone when GitHub says so.
        rc, _, out, _ = run_main(self.deployed(NEW, artifacts={NEW["id"]: [artifact()]}), AFTER_EXPIRY)
        self.assertEqual(rc, 0)
        self.assertIn("record=found\n", out)

    def test_an_older_live_manifest_behind_an_expired_one_fails(self):
        api = self.deployed(NEW, OLD, artifacts={OLD["id"]: [artifact("2027-01-01T00:00:00Z")]})
        self.assert_failed(run_main(api, AFTER_EXPIRY), "Refusing to pass over the newer run")

    def test_a_deploy_job_that_cannot_be_read_fails(self):
        recent = run(34500000002, "2026-12-01T00:00:00Z", "d")
        api = FakeApi([recent, NEW], {recent["id"]: [artifact("2027-03-01T00:00:00Z")]}, {})
        self.assert_failed(run_main(api, AFTER_EXPIRY), "cannot tell whether")

    def test_a_listing_shorter_than_the_api_says_fails(self):
        for which in ("filtered", "unfiltered"):
            with self.subTest(which=which):
                api = self.deployed(NEW)
                api.unlisted = {which: 1}
                self.assert_failed(run_main(api, AFTER_EXPIRY), "incomplete listing")

    def test_a_repeated_row_does_not_hide_a_missing_run(self):
        for which in ("filtered", "unfiltered"):
            with self.subTest(which=which):
                api = self.deployed(NEW)
                setattr(api, which, [NEW, NEW])  # the API counts two runs, but lists one of them twice
                self.assert_failed(run_main(api, AFTER_EXPIRY), "incomplete listing")

    def test_a_live_record_that_is_there_is_chosen_whatever_the_count(self):
        api = self.deployed(NEW, artifacts={NEW["id"]: [artifact()]})
        api.unlisted = {"filtered": 1, "unfiltered": 1}
        rc, _, out, _ = run_main(api)
        self.assertEqual(rc, 0)
        self.assertIn("record=found\n", out)

    def test_an_api_error_is_not_swallowed(self):
        for failing in ("actions/workflows/", "/artifacts?"):
            api = self.deployed(NEW)

            def get(path, api=api, failing=failing):
                if failing in path:
                    raise urllib.error.HTTPError(path, 503, "unavailable", None, None)
                return api(path)

            with self.subTest(failing=failing), self.assertRaises(urllib.error.HTTPError):
                run_main(get, AFTER_EXPIRY)


class Workflow(unittest.TestCase):
    PATH = SCRIPT.parents[2] / ".github" / "workflows" / "rollback-manifest-acceptance.yml"
    CONDITION = "steps.source.outputs.record == 'found'"
    NEEDS_A_RECORD = ["Resolve that run as the rollback job does", "Download the manifest from that run by artifact id",
                      "Verify the manifest", "A pinned reference accepts its manifest and refuses other content",
                      "Rollback compatibility-guard acceptance: the newest qualifying deploy run's manifest"]

    def setUp(self):
        self.steps = yaml.safe_load(self.PATH.read_text(encoding="utf-8"))["jobs"]["acceptance"]["steps"]

    def test_only_the_steps_on_a_real_record_are_conditional(self):
        self.assertEqual([s["name"] for s in self.steps if "if" in s], self.NEEDS_A_RECORD)
        self.assertEqual({s["if"] for s in self.steps if "if" in s}, {self.CONDITION})
        self.assertFalse([s["name"] for s in self.steps if "continue-on-error" in s])

    def test_the_last_step_accepts_a_checked_record_or_a_gone_one_and_nothing_else(self):
        last = self.steps[-1]
        self.assertEqual(last["env"], {"RECORD": "${{ steps.source.outputs.record }}",
                                       "REAL": "${{ steps.real.outcome }}"})
        self.assertEqual(self.steps[-2]["id"], "real")
        for record in ("found", "none", ""):
            for real in ("success", "failure", "cancelled", "skipped", ""):
                with self.subTest(record=record, real=real):
                    result = subprocess.run([BASH, "-c", last["run"]], capture_output=True, text=True,
                                            env={**os.environ, "RECORD": record, "REAL": real})
                    allowed = (record, real) in (("found", "success"), ("none", "skipped"))
                    self.assertEqual(result.returncode == 0, allowed, result.stdout)

    def refused_references(self, resolver_exit, **env):
        """Run the "Wrong references" step with a resolver that records its reference and exits as told."""
        step = next(s for s in self.steps if s["name"] == "Wrong references fail closed")
        with tempfile.TemporaryDirectory() as tmp:
            resolver = Path(tmp, "scripts", "ci", "resolve-rollback-manifest-run.sh")
            resolver.parent.mkdir(parents=True)
            with open(resolver, "w", encoding="utf-8", newline="\n") as handle:
                handle.write(f'#!/usr/bin/env bash\nprintf "%s\\n" "${{@: -1}}" >> seen.txt\nexit {resolver_exit}\n')
            resolver.chmod(0o755)
            result = subprocess.run([BASH, "-c", step["run"]], cwd=tmp, capture_output=True, text=True, env={
                **os.environ, "GITHUB_REPOSITORY": "o/r", "GITHUB_RUN_ID": "77", "RUN_ID": "", "ARTIFACT": "",
                "BUILD_ONLY_REFERENCE": "", "EXPIRED_REFERENCE": "", **env})
            return result.returncode, Path(tmp, "seen.txt").read_text(encoding="utf-8").split()

    def test_wrong_references_are_tried_with_and_without_a_record(self):
        made_up = "invite-production-manifest-" + "0" * 40
        rc, seen = self.refused_references(3, EXPIRED_REFERENCE="9/gone")
        self.assertEqual((rc, seen), (0, [f"77/{made_up}", f"1/{made_up}", made_up, f"1/{made_up}@not-a-sha256", "9/gone"]))
        rc, seen = self.refused_references(3, RUN_ID="9", ARTIFACT="real", BUILD_ONLY_REFERENCE="8/b")
        self.assertEqual((rc, seen), (0, ["77/real", "1/real", "real", "9/real@not-a-sha256", f"9/{made_up}", "8/b"]))

    def test_an_accepted_wrong_reference_fails(self):
        self.assertNotEqual(self.refused_references(0)[0], 0)


class Listings(unittest.TestCase):
    def test_a_stale_filtered_listing_that_misses_the_newest_run_still_yields_it(self):
        # Job 111857050831: the status=success listing lacked 34371794213, and 34352374217 was chosen.
        api = FakeApi([NEW, MID, OLD], {r["id"]: [artifact()] for r in (OLD, NEW, MID)},
                      {r["id"]: ["success"] for r in (OLD, NEW, MID)},
                      filtered=[MID, OLD], unfiltered=[FAILED, NEW, MID, OLD])
        rc, stdout, out, _ = run_main(api)
        self.assertEqual(rc, 0)
        self.assertIn(f"run_id={NEW['id']}\n", out)
        self.assertIn("2 runs with status=success; 4 runs without that filter, 3 of them successful; "
                      "3 distinct successful runs.", stdout)

    def test_runs_in_both_listings_are_one_candidate(self):
        api = FakeApi([NEW, MID, OLD], {r["id"]: [artifact()] for r in (OLD, NEW, MID)},
                      {r["id"]: ["success"] for r in (OLD, NEW, MID)})
        runs, counts = source.candidates(api)
        self.assertEqual(sorted(r["id"] for r in runs), sorted(r["id"] for r in (NEW, MID, OLD)))
        self.assertEqual(counts, {"filtered": 3, "unfiltered": 3, "unfiltered_successful": 3, "distinct": 3,
                                  "complete": True})

    def test_every_page_of_both_listings_is_read(self):
        older = [run(33000000000 + i, f"2026-08-0{i}T00:00:00Z", str(i)) for i in range(1, 5)]
        listing = older + [NEW]  # the newest run comes last, on the third page
        api = FakeApi(listing, {r["id"]: [artifact()] for r in listing}, {r["id"]: ["success"] for r in listing})
        with mock.patch.object(source, "PER_PAGE", 2):
            runs, counts = source.candidates(api)
            chosen = choose(api, runs)
        self.assertEqual(chosen["deployed"][0]["id"], NEW["id"])
        self.assertEqual(counts["distinct"], 5)
        pages = sorted((("status=success" in c), parse_qs(urlsplit(c).query)["page"][0])
                       for c in api.calls if c.startswith("actions/workflows/"))
        self.assertEqual(pages, [(False, "1"), (False, "2"), (False, "3"), (True, "1"), (True, "2"), (True, "3")])

    def test_a_listing_that_does_not_end_is_refused(self):
        listing = [run(33000000000 + i, f"2026-08-0{i}T00:00:00Z", str(i)) for i in range(1, 6)]
        api = FakeApi(listing, {}, {})
        with mock.patch.object(source, "PER_PAGE", 1), mock.patch.object(source, "MAX_PAGES", 3):
            with self.assertRaisesRegex(source.Refused, "still has runs after 3 pages of 1"):
                source.candidates(api)

    def test_unsuccessful_runs_and_other_branches_or_events_are_no_candidates(self):
        other_branch = run(34500000000, "2026-09-11T00:00:00Z", "b", branch="feature")
        other_event = run(34500000001, "2026-09-11T01:00:00Z", "c", event="push")
        api = FakeApi([NEW, OLD], {r["id"]: [artifact()] for r in (NEW, OLD)}, {r["id"]: ["success"] for r in (NEW, OLD)},
                      unfiltered=[other_event, other_branch, FAILED, NEW, OLD])
        runs, counts = source.candidates(api)
        self.assertEqual(sorted(r["id"] for r in runs), sorted([NEW["id"], OLD["id"]]))
        self.assertEqual(counts["unfiltered_successful"], 2)


class Main(unittest.TestCase):

    def test_outputs_and_summary_name_the_newest_qualifying_run(self):
        api = FakeApi([OLD, NEW], {r["id"]: [artifact()] for r in (OLD, NEW)}, {r["id"]: ["success"] for r in (OLD, NEW)})
        rc, stdout, out, summary = run_main(api)
        self.assertEqual(rc, 0)
        self.assertIn("record=found\n", out)
        self.assertIn(f"run_id={NEW['id']}\n", out)
        self.assertIn(f"run_head_sha={NEW['head_sha']}\n", out)
        self.assertIn(f"run_created_at={NEW['created_at']}\n", out)
        self.assertIn("listed_at=2026-10-05T00:00:00Z\n", out)
        self.assertIn(f"reference={NEW['id']}/invite-production-manifest-{NEW['head_sha']}\n", out)
        self.assertIn(f"Newest qualifying deploy run found in the API listings at 2026-10-05T00:00:00Z: `{NEW['id']}` "
                      f"(commit `{NEW['head_sha'][:12]}`, created {NEW['created_at']})", summary)
        self.assertIn("The API listings can lag, so this is not guaranteed to be the most recent deploy.", summary)
        self.assertNotIn("latest", (stdout + summary).lower())

    def test_a_refusal_is_an_error_line_and_exit_1(self):
        api = FakeApi([NEW, OLD], {NEW["id"]: [], OLD["id"]: [artifact()]}, {r["id"]: ["success"] for r in (OLD, NEW)})
        rc, stdout, out, _ = run_main(api)
        self.assertEqual(rc, 1)
        self.assertIn("::error::", stdout)
        self.assertEqual(out, "")


if __name__ == "__main__":
    unittest.main(verbosity=1)
