#!/usr/bin/env python3
"""Workflow supply-chain and script-injection checks (CL-F40).

1. Every third-party action is pinned to a full commit SHA (`owner/repo[/path]@<40 hex>`), and a
   `docker://` action to an image digest (`@sha256:<64 hex>`). The same applies to a job that
   calls a reusable workflow from another repository. GitHub-owned actions (`actions/*`,
   `github/*`) and local ones (`./...`) are exempt; whether to pin those too is a separate policy
   choice (U08, CL-F07R).
2. No script substitutes a dispatch or workflow_call input, the triggering event or any of its
   fields, or the head branch name through an expression (`inputs`, `github.event`,
   `github.head_ref`). Scripts are a step's `run:` and `shell:`, `defaults.run.shell` of the
   workflow and of each job, and the `script` input of actions/github-script. Such values reach
   the script through `env:`, where the shell treats them as data. Context names match without
   regard to case, as GitHub's expressions do, and in dot or index syntax (`inputs['x']`,
   `github['head_ref']`, `toJSON(github.event)`). Values laundered through `env.*`,
   `steps.*.outputs` or `needs.*.outputs` are not traced.
3. A job that runs the Gradle wrapper in a step's `run:`, itself or through gradle/image-build.sh,
   has an `actions/setup-java` step before it. Without one Gradle runs on the runner image's default
   JDK; ubuntu-26.04 ships 25, which Gradle 8.11.1 cannot run on (G-04, #486). Making the wrapper
   executable (`chmod +x gradlew`) and comment lines do not count as running it; other scripts called
   from a step are not traced.
4. In a workflow that a pull request triggers, no step saves a Gradle cache on a pull request
   (#653): `actions/setup-java` with `cache: gradle`, or `actions/cache` or `actions/cache/save`
   with a path in a `.gradle` directory. setup-java and actions/cache save in their post step
   whenever their exact key had no entry, pull requests included, and neither has a restore-only
   mode. An entry that a pull request saves serves that pull request only, and setup-java's Gradle
   entry is about 0.5 GB. Such a step needs `github.event_name != 'pull_request'` as an `&&` term of
   its own `if:` or of its job's; a condition with `||` outside parentheses has no such term. Pull
   requests restore with `actions/cache/restore`. Reusable workflows and local actions are not
   traced, nor are other cache actions (gradle/actions/setup-gradle), a path given only through
   GRADLE_USER_HOME, or the pull_request_target trigger.
5. A sigstore/cosign-installer step names the cosign version of scripts/lib/cosign-pin.env in
   `cosign-release`. Without it the installer's own default signs and verifies, and a bump of the
   installer changes that version silently.
6. No container gets the Docker socket. Whoever holds it is root on the runner, so a scanner could
   change the image that the job saves or pushes after the scan. A scanner reads the file that
   `docker save` wrote.
7. Trivy comes from .github/actions/trivy-image, whose Dockerfile pins it by version and digest. That
   file is the only one that Dependabot can move, so nothing else names the image. `docker pull` may,
   because it starts nothing.
8. In a workflow that a pull request triggers, no job or step reads a secret other than GITHUB_TOKEN,
   and no job runs in a deployment environment. Dependabot's pull requests get such a secret empty, so
   the job can only fail there, and the code of every other pull request could read it. Under
   `pull_request_target` the run has the secrets for the pull request of a fork as well. A job or step
   whose `if:` has the && term `github.event_name == '<another event>'`, or the guard of rule 4 with the
   trigger that the workflow has, may.
9. Every workflow says what its token may do, in the `permissions:` at its top or in each of its jobs;
   otherwise a setting of the repository decides. Nothing gets `write-all`. A workflow with more than one
   job grants no write permission at its top. The jobs that run the build's plugins and tests could use it
   too; the job that needs it names it.

Rules 6 and 7 read every value of a workflow except names and comment lines in scripts. Scripts called
from a step are not traced. Rules 8 and 9 do not see a workflow that `workflow_run` starts after a pull
request's run, a job under `pull_request_target` that checks out and runs the pull request's code, or a
right that a job names without needing it.

The composite actions in this repository (.github/actions/**/action.yml and action.yaml) are held to
every rule except 4, 8 and 9 like a job, and a docker action there to rule 1 for its image. A step may use a
local action from .github/actions only, and a job a local workflow from .github/workflows only, because
nothing checks one that lies elsewhere.

Usage: check_workflow_security.py [file ...]
(default: .github/workflows/*.yml and *.yaml, .github/actions/**/action.yml and action.yaml; a file with
`runs` is checked as an action, every other file, and one with `jobs` too, as a workflow)
Exit 1 lists every problem as file: job: step: reason.
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
FIRST_PARTY = ("actions/", "github/")
COMMIT_PIN = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_./-]+@[0-9a-f]{40}$")
DIGEST_PIN = re.compile(r"^docker://[^@\s]+@sha256:[0-9a-f]{64}$")
EXPRESSION = re.compile(r"\$\{\{(.*?)\}\}", re.S)
# `inputs` or `github` as a context, not as a property name (steps.inputs.outputs): the whole
# object (toJSON(inputs), toJSON(github)), every property of github through an object filter
# (github.*), or github.event / github.head_ref in dot or index syntax.
UNTRUSTED = re.compile(
    r"(?<![.\w])inputs\b"
    r"|(?<![.\w])github\b(?!\s*(?:\.|\[))"
    r"|(?<![.\w])github\s*\.\s*\*"
    r"|(?<![.\w])github\s*(?:\.|\[)\s*['\"]?\s*(?:event|head_ref)\b",
    re.I)
# The wrapper as a command word: `./gradlew`, `../gradlew`, `gradlew.bat`, or gradle/image-build.sh, which runs it.
# A chmod and its operands are removed first, so `chmod +x gradlew && ./gradlew build` still counts.
GRADLE_WRAPPER = re.compile(r"(?<![\w-])(?:[\w.$/{}-]*/)?(?:gradlew(?:\.bat)?|image-build\.sh)(?![\w.-])")
CHMOD = re.compile(r"\bchmod\b[^;&|\n]*")
GRADLE_PATH = re.compile(r"(?:^|[/\\])\.gradle(?:[/\\]|$)")
COSIGN_INSTALLER = "sigstore/cosign-installer"
DOCKER_SOCKET = re.compile(r"\bdocker\.sock\b")
# The image's name on Docker Hub and on GHCR, but not GHCR's packages with the databases (trivy-db).
TRIVY_IMAGE = re.compile(r"\baquasec(?:urity)?/trivy(?![\w-])", re.I)
TRIVY_PIN = re.compile(r"^aquasec/trivy:\d+\.\d+\.\d+@sha256:[0-9a-f]{64}$")
DOCKER_PULL = re.compile(r"\bdocker\s+(?:image\s+)?pull\b[^;&|\n]*")
PULL_REQUEST_GUARD = "github.event_name != 'pull_request'"
OTHER_EVENT = re.compile(r"^(?:github\.event_name=='(?!pull_request)\w+'|'(?!pull_request)\w+'==github\.event_name)$")
SECRET = re.compile(r"(?<![.\w])secrets\b(?!\s*\.\s*github_token\b)", re.I)


def action_problem(uses: str, local: str = "./.github/actions/") -> str | None:
    uses = uses.strip()
    if uses.startswith("./"):
        checked = uses.startswith(local) and ".." not in uses
        return None if checked else f"{uses} is local but outside {local}, so nothing checks it"
    if uses.startswith(FIRST_PARTY):
        return None
    if uses.startswith("docker://"):
        return None if DIGEST_PIN.match(uses) else f"{uses} is not pinned to an image digest (@sha256:...)"
    return None if COMMIT_PIN.match(uses) else f"{uses} is not pinned to a full commit SHA"


def cosign_version() -> str:
    text = (ROOT / "scripts" / "lib" / "cosign-pin.env").read_text(encoding="utf-8")
    return re.search(r"^PARKIO_COSIGN_VERSION=(\S+)$", text, re.M).group(1)


def cosign_problem(step: dict) -> str | None:
    if step["uses"].split("@")[0].strip().lower() != COSIGN_INSTALLER:
        return None
    inputs = step.get("with") if isinstance(step.get("with"), dict) else {}
    named, pinned = inputs.get("cosign-release"), cosign_version()
    return None if named == pinned else (
        f"cosign-release is {named or 'not set'}, but scripts/lib/cosign-pin.env pins {pinned}")


def trivy_pin_problem(dockerfile: str) -> str | None:
    images = re.findall(r"^\s*FROM\s+(.*?)\s*$", dockerfile, re.M | re.I)
    return None if len(images) == 1 and TRIVY_PIN.match(images[0]) else (
        f"needs one FROM line, aquasec/trivy:<version>@sha256:<digest>, but has {images or 'none'}")


def guard_terms(event: str) -> set[str]:
    """The guard as and_terms() returns it: without blanks and in lower case (GitHub compares strings and
    context names without regard to case), in either operand order."""
    return {f"github.event_name!='{event}'", f"'{event}'!=github.event_name"}


def let_through(events: set[str], condition: object) -> set[str]:
    """Those of the events that the `if:` does not exclude."""
    terms = and_terms(condition)
    if any(OTHER_EVENT.match(term) for term in terms):
        return set()
    return {event for event in events if not guard_terms(event) & terms}


def values(part: object) -> list[str]:
    if isinstance(part, dict):
        return [text for key, item in part.items() if key != "name" for text in values(item)]
    if isinstance(part, list):
        return [text for item in part for text in values(item)]
    return [str(part)]


def container_problems(part: dict, without: str = "") -> list[str]:
    """Rules 6 and 7 for a workflow without its jobs, a job without its steps, or a step."""
    lines = [line for text in values({key: item for key, item in part.items() if key != without})
             for line in text.splitlines() if not line.lstrip().startswith("#")]
    problems = []
    if any(DOCKER_SOCKET.search(line) for line in lines):
        problems.append("gives a container the Docker socket, which is root on the runner; a scanner reads the file "
                        "that `docker save` wrote (trivy image --input)")
    if any(TRIVY_IMAGE.search(DOCKER_PULL.sub("", line)) for line in lines):
        problems.append("names the Trivy image; use ./.github/actions/trivy-image, which pins it by digest and sets "
                        "TRIVY_IMAGE")
    return problems


def secret_problems(part: dict, events: set[str], without: str = "") -> list[str]:
    """Rule 8 for the same three parts, when these pull request events run them."""
    if not events:
        return []
    expressions = [match.group(1) for text in values({key: item for key, item in part.items() if key != without})
                   for match in EXPRESSION.finditer(text)]
    found = []
    if any(SECRET.search(expression) for expression in expressions) or part.get("secrets") == "inherit":
        found.append("reads a secret")
    if part.get("environment"):
        found.append("runs in a deployment environment")
    where = "on pull_request_target, whose run has the secrets for the pull request of a fork as well" \
        if "pull_request_target" in events else \
        "on pull requests: Dependabot's get none, and the code of the others could read it"
    return [f"{what} {where}; use a synthetic value, or keep it to another event with the && term "
            "github.event_name == 'workflow_dispatch'" for what in found]


def token_problems(workflow: dict) -> list[str]:
    """Rule 9."""
    granted = workflow.get("permissions")
    jobs = {job_id: job for job_id, job in (workflow.get("jobs") or {}).items() if isinstance(job, dict)}
    problems = [f"{job_id}: gets write-all; name the rights that it needs"
                for job_id, job in jobs.items() if job.get("permissions") == "write-all"]
    silent = [job_id for job_id, job in jobs.items() if job.get("permissions") is None]
    if granted is None and silent:
        problems.append(f"does not say what the token of {', '.join(silent)} may do, so a setting of the repository "
                        "decides; add `permissions:` with `contents: read`, or with what the job needs")
    if isinstance(granted, dict):
        granted = ", ".join(f"{scope}: write" for scope, level in granted.items() if level == "write")
    elif granted != "write-all":
        granted = None
    if granted and len(jobs) > 1:
        problems.append(f"gives all {len(jobs)} jobs {granted}; name each right in the `permissions:` of the job that "
                        "needs it")
    elif granted == "write-all" and jobs:
        problems.append("gives its job write-all; name the rights that it needs")
    return problems


def script_problems(text: str) -> list[str]:
    found = []
    for match in EXPRESSION.finditer(text):
        expression = " ".join(match.group(1).split())
        if UNTRUSTED.search(expression):
            found.append(f"${{{{ {expression} }}}} is substituted into the script; pass it through env:")
    return found


def runs_gradle(script: str) -> bool:
    for line in script.splitlines():
        if line.lstrip().startswith("#"):
            continue
        if GRADLE_WRAPPER.search(CHMOD.sub("", line)):
            return True
    return False


def pull_request_events(workflow: dict) -> set[str]:
    # PyYAML reads the key `on` as the boolean true (YAML 1.1).
    on = workflow.get("on", workflow.get(True))
    if isinstance(on, str):
        on = [on]
    return {event for event in ("pull_request", "pull_request_target") if isinstance(on, (list, dict)) and event in on}


def and_terms(condition: object) -> set[str]:
    """The `&&` terms of an `if:` outside parentheses and strings, without blanks, in lower case.

    `&&` binds tighter than `||`, so a condition with `||` outside parentheses is no conjunction:
    `x || always() && guard` runs whenever x holds. Such a condition is one term, the whole of it.
    """
    text = str(condition if condition is not None else "").strip()
    if text.startswith("${{") and text.endswith("}}"):
        text = text[3:-2]
    terms, depth, quoted, start, disjunction = [], 0, False, 0, False
    for index, char in enumerate(text):
        if char == "'":
            quoted = not quoted
        elif not quoted and char in "()":
            depth += 1 if char == "(" else -1
        elif not quoted and depth == 0 and text.startswith("&&", index):
            terms.append(text[start:index])
            start = index + 2
        elif not quoted and depth == 0 and text.startswith("||", index):
            disjunction = True
    terms.append(text[start:])
    if disjunction:
        terms = [text]
    found = set()
    for term in terms:
        term = re.sub(r"\s+", "", term).lower()
        while term.startswith("(") and term.endswith(")") and balanced(term[1:-1]):
            term = term[1:-1]
        found.add(term)
    return found


def balanced(text: str) -> bool:
    depth = 0
    for char in text:
        depth += {"(": 1, ")": -1}.get(char, 0)
        if depth < 0:
            return False
    return depth == 0


def gradle_cache_save(step: dict) -> str | None:
    """How the step saves a Gradle cache in its post step or as its own work, if it does."""
    action = step["uses"].split("@")[0].strip().lower() if isinstance(step.get("uses"), str) else ""
    inputs = step.get("with") if isinstance(step.get("with"), dict) else {}
    if action == "actions/setup-java" and str(inputs.get("cache") or "").strip().lower() == "gradle":
        return "setup-java's `cache: gradle` saves a Gradle cache on a pull request"
    paths = [line.strip() for line in str(inputs.get("path") or "").splitlines()]
    if action in ("actions/cache", "actions/cache/save") \
            and any(GRADLE_PATH.search(line) for line in paths if not line.startswith("!")):
        return f"{action} saves its .gradle path on a pull request"
    return None


def default_shell(holder: dict) -> object:
    defaults = holder.get("defaults")
    run = defaults.get("run") if isinstance(defaults, dict) else None
    return run.get("shell") if isinstance(run, dict) else None


def check_workflow(name: str, workflow: dict) -> list[str]:
    problems = []
    events = pull_request_events(workflow)
    if isinstance(default_shell(workflow), str):
        problems.extend(f"{name}: defaults.run.shell: {problem}" for problem in script_problems(default_shell(workflow)))
    problems.extend(f"{name}: {problem}" for problem in container_problems(workflow, without="jobs"))
    problems.extend(f"{name}: {problem}" for problem in token_problems(workflow))
    problems.extend(f"{name}: {problem}" for problem in secret_problems(workflow, events, without="jobs"))
    for job_id, job in (workflow.get("jobs") or {}).items():
        if not isinstance(job, dict):
            continue
        job_events = let_through(events, job.get("if"))
        if isinstance(default_shell(job), str):
            problems.extend(f"{name}: {job_id}: defaults.run.shell: {problem}"
                            for problem in script_problems(default_shell(job)))
        problems.extend(f"{name}: {job_id}: {problem}" for problem in container_problems(job, without="steps"))
        problems.extend(f"{name}: {job_id}: {problem}" for problem in secret_problems(job, job_events, without="steps"))
        if isinstance(job.get("uses"), str):
            problem = action_problem(job["uses"], local="./.github/workflows/")
            if problem:
                problems.append(f"{name}: {job_id}: {problem}")
        java_set_up = False
        for index, step in enumerate(job.get("steps") or []):
            label = f"{name}: {job_id}: step {index + 1} ({step.get('name') or step.get('uses') or 'run'})"
            if isinstance(step.get("uses"), str):
                problems.extend(f"{label}: {problem}"
                                for problem in (action_problem(step["uses"]), cosign_problem(step)) if problem)
                java_set_up = java_set_up or step["uses"].split("@")[0].strip().lower() == "actions/setup-java"
            if isinstance(step.get("run"), str) and runs_gradle(step["run"]) and not java_set_up:
                problems.append(f"{label}: runs gradlew without an earlier actions/setup-java step in this job")
            saves = gradle_cache_save(step) if "pull_request" in events else None
            if saves and not guard_terms("pull_request") & (and_terms(job.get("if")) | and_terms(step.get("if"))):
                problems.append(f"{label}: {saves}; restore it with actions/cache/restore, and save only under an "
                                f"if: with the && term {PULL_REQUEST_GUARD}")
            for key in ("run", "shell"):
                if isinstance(step.get(key), str):
                    problems.extend(f"{label}: {key}: {problem}" for problem in script_problems(step[key]))
            problems.extend(f"{label}: {problem}" for problem in container_problems(step))
            problems.extend(f"{label}: {problem}"
                            for problem in secret_problems(step, let_through(job_events, step.get("if"))))
            uses = step.get("uses")
            script = (step.get("with") or {}).get("script") if isinstance(step.get("with"), dict) else None
            if isinstance(uses, str) and uses.split("@")[0].strip().lower() == "actions/github-script" \
                    and isinstance(script, str):
                problems.extend(f"{label}: with.script: {problem}" for problem in script_problems(script))
    return problems


def check_action(name: str, action: dict) -> list[str]:
    runs = action.get("runs") or {}
    problems = []
    image = runs.get("image")
    if isinstance(image, str) and image.startswith("docker://"):
        problem = action_problem(image)
        problems = [f"{name}: runs.image: {problem}"] if problem else []
    problems.extend(f"{name}: {problem}" for problem in container_problems(action, without="runs"))
    return problems + check_workflow(name, {"permissions": {}, "jobs": {"runs": runs}})


def main(argv: list[str]) -> int:
    github = ROOT / ".github"
    paths = [Path(arg) for arg in argv] or sorted(
        path for pattern in ("workflows/*.yml", "workflows/*.yaml", "actions/**/action.yml", "actions/**/action.yaml")
        for path in github.glob(pattern))
    problems = []
    if not argv:
        pin = github / "actions" / "trivy-image" / "Dockerfile"
        problem = trivy_pin_problem(pin.read_text(encoding="utf-8") if pin.is_file() else "")
        problems = [f"trivy-image/Dockerfile: {problem}"] if problem else []
    actions = 0
    for path in paths:
        content = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
        if "runs" in content:
            actions += 1
            problems.extend(check_action(f"{path.parent.name}/{path.name}", content))
        if "runs" not in content or "jobs" in content:
            problems.extend(check_workflow(path.name, content))
    if problems:
        print("Workflow security check FAILED:\n  " + "\n  ".join(problems))
        return 1
    print(f"Workflow security check passed: {len(paths) - actions} workflow(s) and {actions} composite action(s); "
          "third-party actions pinned, no input or event field substituted into a script, Java set up before every "
          "Gradle step, no Gradle cache saved on a pull request, cosign at its pinned version, no container with the "
          "Docker socket, Trivy from its pin, no secret read on a pull request, the token's rights named and write "
          "rights by job only.")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
