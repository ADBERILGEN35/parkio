# CI gate

The **CI gate** check (`.github/workflows/ci-gate.yml`, U09 / CX-F09) is green only when every
workflow that a pull request's changes trigger has run, passed and shown that its tests ran.

Branch protection on `api` requires it, next to *Build & unit tests*, *Secret scan*, *Security CI
summary*, *Frontend CI summary* and *Backend integration summary*. The other required checks do not
notice a failed job in any other workflow, or a job that ran zero tests. The gate does. `master` does
not require it (see [Limitations](#limitations)).

## The base branch decides

Owner decision 2026-12-22: the gate script and the policy of the **base branch** judge a pull request,
so a pull request cannot relax its own gate through them.

- `HEAD` is GitHub's merge of the pull request into its base, so `HEAD^1` is the base commit.
  `scripts/ci/ci_gate.py` and `.github/ci-gate-policy.json` are taken from there. The gate fails when
  `HEAD` is not that merge, or when the base has no such file.
- The workflow files are those of the merge and are read as data only: they say which checks this pull
  request runs.
- A pull request that changes the script or the policy also runs its **own version**, as the step
  "Extra: this pull request's own version of the gate". It must pass too, because it judges everyone
  after the merge. It cannot turn a red gate green.

**A change the base's policy refuses takes two pull requests:**

- *A new job that skips by design.* First merge the `allowed_skips` entry with
  `"transition": "<reason>"`; an entry with that field may name something that does not exist. Then add
  the job and remove the field.
- *A new name for a job or workflow with evidence.* First merge a second `evidence` entry for the new
  name, with a `transition` reason in both entries. Then rename, and remove the old entry and the field.
  An entry in transition still counts for a job that exists.
- *Removing a job that has evidence.* First give its entry a `transition` reason. Then remove both.
- *A new evidence line.* First print both lines and move the policy to the new one. Then remove the old
  line.
- *A lower minimum*, because a suite loses tests. First merge the lower minimum with a `transition`
  reason, so that the unit tests accept a minimum below the suite's count. Then remove the tests and the
  field.

A higher minimum, or a new check without a skip, needs one pull request. The gate's log names every entry
in transition, because the field switches the stale check off for it: remove it with the second step.

**What a pull request can still change.** Every workflow file and script is the pull request's own, as
in every `pull_request` workflow. Only the gate script and the policy are not. `api` asks for no
approving review, so whoever merges must look in the diff for:

- a change to `ci-gate.yml`; the gate's unit tests also run in its job before the base version is taken;
- a workflow or job that is removed: the gate notices only the removal of one with an `evidence` entry;
- a narrower `pull_request` trigger or path filter: the workflow is then no longer required. For the
  long checks `scripts/ci/test_workflow_path_filters.py` compares the filter with the files that their
  steps, scripts, Compose files, Dockerfiles and tests name; a new exception in that file needs the same
  look;
- `continue-on-error: true` on a job: it is then reported, not judged;
- a step or script that prints test evidence, or that runs fewer tests above the minimum.

If a broken gate ever reaches `api`, no pull request can pass until an
administrator lets the repair through.

## How it decides

1. **Changed files.** The files that differ from the merge-base with the base branch, as in the
   Frontend CI scope guard.
2. **Required workflows.** A workflow is required when its `pull_request` trigger matches the
   base branch and the changed files, by GitHub's own `branches`/`paths`/`paths-ignore` rules,
   for the pattern syntax below. `scripts/ci/ci_gate.py` reads those filters from the
   workflow files themselves, so the gate cannot drift from them.
   - It implements `*` (within one directory), `**` (across directories; `**/` also matches no
     directory, so `services/**/Dockerfile` covers `services/Dockerfile`) and leading `!`. That is
     all the workflows use.
   - Other glob syntax is refused, by a unit test and at run time.
3. **Required jobs.** Every job of a required workflow. A matrix job matches by its name pattern,
   for example every `Container scan (…)`.
4. **Waiting.** It polls the workflow runs of the pull request's head commit, for up to 80 minutes.
5. **Judging.** The gate fails when:
   - a required workflow has no run;
   - a required job is missing, failed, cancelled or timed out;
   - a required job was skipped and `.github/ci-gate-policy.json` allows no skip for it;
   - a job's test evidence is missing or below its minimum;
   - the log that holds the evidence cannot be read. Transient download errors are retried first,
     for at most 4 minutes over all logs.

   Jobs with `continue-on-error: true` are advisory: they are reported, not judged.

## The policy file

`.github/ci-gate-policy.json` says only what the YAML cannot. An `evidence` entry that names a workflow
or job that no longer exists fails the gate as stale, unless it has a `transition` reason. A stale
`allowed_skips` or `ignore_workflows` entry is only noted in the log, because it lets nothing through.
- `allowed_skips`: jobs that skip on pull requests by design, each with its reason. Examples are
  the invite-production dispatch-only jobs, the scheduled staging restore, and CodeQL while
  `CODEQL_ENABLED` is off.
- `evidence`: a log pattern whose numbers are summed, and a minimum. The minimums of the large suites are
  about five sixths of what ran on 2026-12-23. Losing some tests stays green; a wrong `include`, tag
  or `--filter` that leaves a handful does not. Raise them now and then. A change that removes many tests
  on purpose lowers them first, in a pull request of its own ([above](#the-base-branch-decides)). Today:
  - Image build dependency cache tests: unittest's `Ran N tests`, at least 36 (#638, #653, #1120). The
    suite requires its minimum to be its own test count, so a change that adds a test raises the
    minimum in the same pull request. Dropping one takes two ([above](#the-base-branch-decides)).
  - Backend unit tests: `Unit test evidence: N tests`, printed by `scripts/ci/junit_summary.py`
    after `./gradlew build`, at least 5,000 (5,947 ran). N is the number of tests that ran. Skipped
    tests are printed beside it and not counted. The same line names the number of modules in which tests
    ran, and all twelve must be there.
  - Integration tests: `Integration test evidence: N tests`, printed the same way. The smallest shard has
    five tests, so each shard needs one, and all together (`min_all_jobs`) need 1,000 (1,236 ran). Each
    shard also fails by itself when one of its modules ran no test (`integration_shards.py record`).
  - Frontend vitest: `Tests N passed`, at least 4,000 (4,722 ran: 3,586 of the web app, 955 of the shared
    packages, and 181 of the web app that run a second time in its focused suites).
  - Texts of the web app in Turkish and English: `i18n parity OK: N texts`, at least 1,700 (2,058 compared).
  - Mobile-v2 jest: `Tests: N passed`, at least 1,800 (2,150 ran).
  - N-02 operator script stub test: `passed=N failed=0`, at least 90.
  - Restore drill 01 source guards: one rule per suite (#609, #640). The job prints
    `Recovery evidence contract suite evidence: N tests` and
    `Recovery persist protocol suite evidence: N tests`, each taken from that suite's own `Ran N tests`
    line. Each minimum is the suite's current test count, and the gate's unit tests require that, so
    a suite that loses a test fails the gate and one that gains a test raises its minimum in the same
    pull request. The same tests record every file the two suites read and require the job's
    `pull_request` filter to list it.
- `ignore_workflows`: the gate itself.

When a workflow gains a dispatch- or schedule-only job, it needs an allowed skip with its reason. When
a test step changes its summary line, its evidence pattern changes too. Both take two pull requests
([above](#the-base-branch-decides)). The gate's unit tests check
that the repository's policy matches the repository's workflows.

## Running it locally

```bash
python3 -m unittest scripts/ci/test_ci_gate.py scripts/ci/test_junit_summary.py
# Judge an existing pull request's runs (uses the gh CLI login; no waiting):
gh api repos/ADBERILGEN35/parkio/pulls/<n>/files --jq '.[].filename' > /tmp/files.txt
python3 scripts/ci/ci_gate.py --repository ADBERILGEN35/parkio --head-sha <head sha> \
  --base-ref api --timeout-minutes 0 --changed-file-list /tmp/files.txt
```

## Why it holds a runner while it waits

The gate occupies one runner from the push until the last required check ends. For the last 60 green
runs before 2026-12-23 that was 16 minutes in the median, 45 in the 90th percentile and 71 at most.
The alternatives were looked at on 2026-12-23, and each makes the gate weaker or less reliable:

- **A run started by `workflow_run`** needs no waiting, but it starts from the default branch
  (`master`), once per finished workflow. The check on the pull request would have to be created through
  the API with a write token. A lost event leaves the pull request without a verdict, and a workflow
  that never started sends no event at all, which is one of the failures the gate exists to find.
- **An environment with a wait timer** holds no runner, but it waits a fixed time: too long for a
  documentation change, too short for a full run.
- **Failing as soon as one check fails** would free the runner earlier only on red pull requests. The gate
  would then no longer pick up a re-run that turns green while it still waits, and would need a re-run
  itself.
- **Waiting in fewer jobs** is not possible: the gate is one job already.

## Limitations

- **Evidence is per job.** A pattern is summed over the job's whole log. Frontend CI sums every
  package's vitest run, so a small package dropping to zero tests is not noticed while the others still
  run theirs. The backend sums its modules the same way, but it also counts them.
- **Cached test results count.** The unit-test evidence counts the JUnit XML that Gradle restores
  for a test task taken from its build cache. Integration tests are never cached (the reuse guard
  in the integration workflow).
- **Very large pull requests.** When a diff exceeds the 300 files that GitHub's path filters
  read, a workflow can be skipped that the gate still requires. The gate then fails after waiting,
  which fails closed.
- **Reusable workflows.** A job that calls a reusable workflow is reported as missing, failing
  closed. None exist today.
- **Re-runs.** Re-running a failed workflow does not re-trigger the gate. Re-run *CI gate* by hand
  afterwards.

- **Pull requests into `master`.** `master` has no gate script or policy, so the gate fails there. It runs
  only when the pull request brings `ci-gate.yml` along, as a release merge of `api` does. `master` does
  not require it.

## Not covered

- **Push events.** The gate judges pull requests only.
- **Checks from other apps.** The *CodeQL* and *Trivy* code-scanning results are not workflow jobs.
  The gate judges the workflow jobs that produce them.
