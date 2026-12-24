#!/usr/bin/env python3
"""Backend integration shards: split the Testcontainers run across runners and prove none was left out.

On pull requests, `.github/workflows/backend-integration.yml` runs the integration tests in four
shards, each on its own runner and each still with `--max-workers=1` (#411, N-19). The one run that
may save the Gradle dependency cache (a run on api that is not a pull request) runs every task in
one job, as before the split, so the entry it saves holds every module's classpaths (#608, #638).

The full set is what `./gradlew integrationTest` schedules, read from its dry run in each shard.
The named shards list their tasks. The `rest` shard takes every other task, so a new module lands
in it without a change here.

One class has a shard to itself: AccountExistenceTimingPostgresIT takes about 13 minutes, the other
integration tests of auth-service about 3 together. The shards share out *parts*: a part is a whole
task, or, for that module, the class alone or the task without the class. `record` reads which of
that module's classes left results. It fails the job when a part it had to run left none, or when a
part it did not have to run left some. `verify` fails unless both parts ran.

The class measures auth-service alone. A pull request that changes only other services or docker/ has
neither the class nor its shard: the workflow's detect job then gives `--timing false` to `plan` and `verify`.

  integration_shards.py plan --event EVENT --ref REF [--timing true|false]
      Prints `shards=<JSON list>` for $GITHUB_OUTPUT: the matrix of this run.
  integration_shards.py select --shard NAME --dry-run LOG --record DIR
      Writes this shard's Gradle arguments to DIR/tasks.txt, one a line, and its plan to
      DIR/plan.json, and sets the step output reuse-check=true in the one shard that runs the
      modules check-integration-test-not-reused.sh checks.
  integration_shards.py record --gradle-log LOG --record DIR [--root .]
      Adds the integrationTest tasks the run executed to DIR/plan.json. Fails unless the run
      executed exactly this shard's parts, and at least one test of each task.
  integration_shards.py verify --shards JSON --records DIR
      Fails unless every shard of the matrix left its record, the shards together executed every
      part of the full set exactly once, and one shard ran the reuse check and passed it.
      With `--timing false` the full set is without the timing class, and no shard may have run that.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
from pathlib import Path

import junit_summary

TASK = "integrationTest"
FULL = "all"
REST = "rest"
# The class with a shard to itself. It sends 5,500 registrations and 1,100 sign-ins, about 12,100 real password
# hashes, and compares medians that may differ by less than 5 ms; do not shorten it by taking fewer samples. Each
# part of its module's task is written as the Gradle arguments that run it, and both name the class from here.
# services/auth-service/build.gradle.kts reads the property. Nothing but these shards may set it.
TIMING_TASK = f":services:auth-service:{TASK}"
TIMING_CLASS = "com.parkio.auth.presentation.AccountExistenceTimingPostgresIT"
TIMING_ALONE = f"{TIMING_TASK} --tests {TIMING_CLASS}"
TIMING_LEFT_OUT = f"{TIMING_TASK} -Pparkio.integrationTest.withoutClass={TIMING_CLASS}"
NAMED: dict[str, tuple[str, ...]] = {
    # Minutes in run 51134912322: parking 10 and user 2; auth-service 3 without the timing class, media 2 and
    # ai-validation 1; the timing class 13.
    "parking-user": (":services:parking-service:integrationTest", ":services:user-service:integrationTest"),
    "auth-media-ai": (TIMING_LEFT_OUT, ":services:media-service:integrationTest",
                      ":services:ai-validation-service:integrationTest"),
    "auth-timing": (TIMING_ALONE,),
}
SHARDS = (*NAMED, REST)
TIMING_SHARD = "auth-timing"
# check-integration-test-not-reused.sh checks one module of each integrationTest definition, after a
# real run of it. The shard that ran all three runs the check once (the workflow's reuse-check step).
REUSE_CHECK_MODULES = (":services:analytics-service", ":platform:parkio-platform", ":tools:dlt-redrive")
REUSE_MARKER = "reuse-check"

DRY_RUN_LINE = re.compile(r"^(?:> Task )?(:\S+:" + TASK + r") SKIPPED\s*$")
TASK_LINE = re.compile(r"^> Task (:\S+:" + TASK + r")(?: (\S.*?))?\s*$")


class ShardError(Exception):
    pass


def plan(event: str, ref: str, timing: bool = True) -> list[str]:
    """The matrix: one full run where the dependency cache may be saved, the shards everywhere else.

    Only a pull request may do without the timing class."""
    if event != "pull_request":
        timing = True
        if ref == "refs/heads/api":
            return [FULL]
    return [shard for shard in SHARDS if timing or shard != TIMING_SHARD]


def scheduled(dry_run_log: str) -> list[str]:
    """The integrationTest tasks a successful `./gradlew --dry-run integrationTest` scheduled."""
    lines = dry_run_log.splitlines()
    if not any(line.startswith("BUILD SUCCESSFUL") for line in lines):
        raise ShardError("the dry run did not end with BUILD SUCCESSFUL")
    tasks = sorted({match.group(1) for line in lines if (match := DRY_RUN_LINE.match(line))})
    if not tasks:
        raise ShardError(f"the dry run scheduled no {TASK} task")
    return tasks


def parts(tasks: list[str]) -> list[str]:
    """What the shards share out: the tasks of the full set, the timing class's task as its two parts."""
    return sorted(part for task in tasks
                  for part in ((TIMING_ALONE, TIMING_LEFT_OUT) if task == TIMING_TASK else (task,)))


def task_of(part: str) -> str:
    return part.split()[0]


def select(shard: str, full: list[str]) -> list[str]:
    """This shard's share of the full set: of the tasks in the one full run, of their parts in the shards."""
    if shard == FULL:
        return list(full)
    if shard == REST:
        named = {task for tasks in NAMED.values() for task in tasks}
        rest = [task for task in full if task not in named]
        if not rest:
            raise ShardError(f"shard {REST} has no task: the named shards take all of them")
        return rest
    if shard not in NAMED:
        raise ShardError(f"unknown shard {shard!r}; the shards are {', '.join((*SHARDS, FULL))}")
    missing = [task for task in NAMED[shard] if task not in full]
    if missing:
        raise ShardError(f"shard {shard} names {', '.join(missing)}, which `./gradlew {TASK}` does not schedule")
    return sorted(NAMED[shard])


def runs_reuse_check(selected: list[str]) -> bool:
    return all(f"{module}:{TASK}" in selected for module in REUSE_CHECK_MODULES)


def executed(gradle_log: str) -> dict[str, str]:
    """{task: outcome} of each integrationTest task in a `--console=plain` log; "" means it executed.

    Gradle prints a task's header again when it fails, so the last header of a task wins."""
    outcomes: dict[str, str] = {}
    for line in gradle_log.splitlines():
        match = TASK_LINE.match(line)
        if match:
            outcomes[match.group(1)] = match.group(2) or ""
    return outcomes


def ran_problems(selected: list[str], ran: dict[str, str]) -> list[str]:
    tasks = [task_of(part) for part in selected]
    problems = [f"{task} did not run" for task in tasks if task not in ran]
    problems += [f"{task} ended {outcome}, it did not execute" for task, outcome in sorted(ran.items())
                 if task in tasks and outcome]
    problems += [f"{task} ran, but it is not in this shard" for task in sorted(ran) if task not in tasks]
    return problems


def module(root: Path, task: str) -> Path:
    return root.joinpath(*task.strip(":").split(":")[:-1])


def result_classes(root: Path, task: str) -> list[str]:
    """The test classes a task left results of: build/test-results/integrationTest/TEST-<class>.xml."""
    results = module(root, task) / "build" / "test-results" / TASK
    return sorted(path.name[len("TEST-"):-len(".xml")] for path in results.glob("TEST-*.xml"))


def untested(root: Path, tasks: list[str]) -> list[str]:
    """Gradle passes a task whose tag or filter leaves no test, and one whose tests were all skipped."""
    return [f"{task} executed, but none of its tests ran" for task in tasks
            if not junit_summary.summarize(module(root, task), TASK)["ran"]]


def timing_problems(selected: list[str], classes: list[str]) -> list[str]:
    """A Gradle log names the task only, not which part of it ran. The results name the classes."""
    timing = [name for name in classes if name.split("$")[0] == TIMING_CLASS]
    others = len(classes) - len(timing)
    left = f"the task left results of {len(timing)} such class(es) and {others} other(s)"
    problems = []
    if TIMING_TASK in selected and not (timing and others):
        problems.append(f"this shard runs all of {TIMING_TASK}, {TIMING_CLASS} included, but {left}")
    if TIMING_ALONE in selected and (not timing or others):
        problems.append(f"this shard runs {TIMING_CLASS} alone, but {left}")
    if TIMING_LEFT_OUT in selected and (timing or not others):
        problems.append(f"this shard runs {TIMING_TASK} without {TIMING_CLASS}, but {left}")
    return problems


def verify(shards: list[str], records: dict[str, dict], markers: set[str], timing: bool = True) -> list[str]:
    """records: shard -> its plan.json; markers: the shards whose reuse check passed; timing: whether this
    run has the timing class."""
    problems = [f"shard {shard} left no record" for shard in shards if shard not in records]
    problems += [f"a record from shard {shard}, which this run's matrix does not have" for shard in sorted(records)
                 if shard not in shards]
    present = [shard for shard in shards if shard in records]
    if not present:
        return problems or ["the matrix has no shard"]
    full = records[present[0]]["all"]
    owner: dict[str, str] = {}
    for shard in present:
        record = records[shard]
        if record.get("shard") != shard:
            problems.append(f"the record of shard {shard} names shard {record.get('shard')!r}")
        if record["all"] != full:
            problems.append(f"shard {shard} saw another full set than shard {present[0]}")
        if "ran" not in record:
            problems.append(f"shard {shard} recorded its plan but not its run")
        else:
            problems += [f"shard {shard}: {problem}" for problem in ran_problems(record["selected"], record["ran"])]
        for task in record["selected"]:
            if task in owner:
                problems.append(f"{task} ran in shard {owner[task]} and in shard {shard}")
            owner.setdefault(task, shard)
    left_out = [] if timing else [TIMING_ALONE]
    problems += [f"{task} ran in no shard" for task in full if task not in owner and task not in left_out]
    problems += [f"{task} ran in shard {owner[task]}, but this run leaves it out" for task in left_out if task in owner]
    problems += [f"{task} ran, but `./gradlew {TASK}` does not schedule it" for task in sorted(owner) if task not in full]
    checkers = [shard for shard in present if records[shard].get("reuse_check")]
    if len(checkers) != 1:
        problems.append(f"the reuse check must run in exactly one shard; it is planned in {len(checkers)}"
                        f" ({', '.join(checkers) or 'none'})")
    problems += [f"shard {shard} planned the reuse check but left no proof that it passed"
                 for shard in checkers if shard not in markers]
    return problems


# --- Command line -------------------------------------------------------------------------------

def read_json(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def write_json(path: Path, value: dict) -> None:
    path.write_text(json.dumps(value, indent=2) + "\n", encoding="utf-8")


def command_plan(args) -> int:
    print("shards=" + json.dumps(plan(args.event, args.ref, args.timing == "true"), separators=(",", ":")))
    return 0


def command_select(args) -> int:
    record = Path(args.record)
    tasks = scheduled(Path(args.dry_run).read_text(encoding="utf-8"))
    full = tasks if args.shard == FULL else parts(tasks)
    selected = select(args.shard, full)
    reuse = runs_reuse_check(selected)
    record.mkdir(parents=True, exist_ok=True)
    write_json(record / "plan.json", {"shard": args.shard, "all": full, "selected": selected, "reuse_check": reuse})
    (record / "tasks.txt").write_text("".join(argument + "\n" for part in selected for argument in part.split()),
                                      encoding="utf-8")
    output = os.environ.get("GITHUB_OUTPUT")
    if output:
        with open(output, "a", encoding="utf-8") as handle:
            handle.write(f"reuse-check={'true' if reuse else 'false'}\n")
    print(f"Shard {args.shard}: {len(selected)} of {len(full)} {TASK} {'tasks' if full == tasks else 'parts'}"
          + ("; it runs the reuse check." if reuse else "."))
    for part in selected:
        print(f"  {part}")
    return 0


def command_record(args) -> int:
    path = Path(args.record) / "plan.json"
    record = read_json(path)
    ran = executed(Path(args.gradle_log).read_text(encoding="utf-8"))
    classes = result_classes(Path(args.root), TIMING_TASK)
    problems = ran_problems(record["selected"], ran) + timing_problems(record["selected"], classes)
    problems += untested(Path(args.root), sorted({task_of(part) for part in record["selected"]} & set(ran)))
    if problems:
        raise ShardError("; ".join(problems))
    record["ran"] = ran
    write_json(path, record)
    print(f"Shard {record['shard']} executed its {len(record['selected'])} {TASK} task(s).")
    if TIMING_TASK in ran:
        print(f"  {TIMING_TASK}: {len(classes)} test class(es)")
    return 0


def read_records(root: Path, shards: list[str]) -> tuple[dict[str, dict], set[str], list[str]]:
    """The records the summary downloaded: (shard -> plan.json, shards whose reuse check passed, problems).

    actions/download-artifact (v5 and later) extracts each matching artifact into its own
    integration-shard-<shard> directory, except when the pattern matches exactly one artifact: that
    one is extracted straight into the path. The flat layout is accepted only where it can only be
    that lone artifact: a one-shard matrix, no shard directory beside it, and a plan.json that names
    the matrix's shard itself. Anything else stays unread, so its shards count as missing."""
    records, markers, problems = {}, set(), []
    if not root.is_dir():
        return records, markers, problems
    directories = sorted(path for path in root.glob("integration-shard-*") if path.is_dir())
    for directory in directories:
        shard = directory.name[len("integration-shard-"):]
        if (directory / "plan.json").is_file():
            records[shard] = read_json(directory / "plan.json")
        if (directory / REUSE_MARKER).is_file():
            markers.add(shard)
    flat = root / "plan.json"
    if flat.is_file():
        named = read_json(flat).get("shard")
        if directories:
            problems.append("the records hold a flat plan.json beside integration-shard-* directories")
        elif len(shards) != 1:
            problems.append(f"a flat plan.json (shard {named!r}) is the layout of one downloaded record, "
                            f"but this run's matrix has {len(shards)} shards")
        elif named != shards[0]:
            problems.append(f"the flat plan.json names shard {named!r}, this run's matrix has only {shards[0]}")
        else:
            records[shards[0]] = read_json(flat)
            if (root / REUSE_MARKER).is_file():
                markers.add(shards[0])
    return records, markers, problems


def command_verify(args) -> int:
    shards = json.loads(args.shards)
    if not isinstance(shards, list) or not all(isinstance(shard, str) for shard in shards):
        raise ShardError(f"--shards must be a JSON list of names, not {args.shards!r}")
    records, markers, problems = read_records(Path(args.records), shards)
    problems += verify(shards, records, markers, args.timing == "true")
    if problems:
        raise ShardError("the shards did not run every integration test once:\n  " + "\n  ".join(problems))
    left_out = args.timing == "false"
    full = [part for part in records[shards[0]]["all"] if not (left_out and part == TIMING_ALONE)]
    tasks = {task_of(part) for part in full}
    sizes = ", ".join(f"{shard} {len(records[shard]['selected'])}" for shard in shards)
    checker = next(shard for shard in shards if records[shard].get("reuse_check"))
    print(f"Integration shard coverage: all {len(tasks)} {TASK} tasks ran in {len(full)} part(s), each part in exactly "
          f"one of {len(shards)} shard(s) ({sizes}); the reuse check passed in {checker}.")
    if left_out:
        print(f"  Left out, because this pull request changes nothing that it measures: {TIMING_CLASS}")
    return 0


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = parser.add_subparsers(dest="command", required=True)
    p = sub.add_parser("plan")
    p.add_argument("--event", required=True)
    p.add_argument("--ref", required=True)
    p.add_argument("--timing", choices=("true", "false"), default="true")
    p.set_defaults(func=command_plan)
    p = sub.add_parser("select")
    p.add_argument("--shard", required=True)
    p.add_argument("--dry-run", required=True)
    p.add_argument("--record", required=True)
    p.set_defaults(func=command_select)
    p = sub.add_parser("record")
    p.add_argument("--gradle-log", required=True)
    p.add_argument("--record", required=True)
    p.add_argument("--root", default=".", help="the checkout Gradle ran in")
    p.set_defaults(func=command_record)
    p = sub.add_parser("verify")
    p.add_argument("--shards", required=True)
    p.add_argument("--timing", choices=("true", "false"), default="true")
    p.add_argument("--records", required=True)
    p.set_defaults(func=command_verify)
    args = parser.parse_args(argv)
    try:
        return args.func(args)
    except ShardError as error:
        print(f"::error::{error}")
        return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
