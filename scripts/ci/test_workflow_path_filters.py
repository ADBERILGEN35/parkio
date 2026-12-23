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
    """The text without comments, with @ for each variable, and once more with quoted parts joined: "a" / "b", ("a", "b")."""
    comment = re.compile(r"^\s*(//|/?\*).*|\s//\s.*" if SLASH_COMMENTS.search(name) else r"^\s*#.*|\s#\s.*")
    text = "\n".join(comment.sub("", line) for line in text.splitlines())
    text = re.sub(r"\$\{[^}]*\}|\$\w+", "@", text)
    return text + "\n" + re.sub(r"""["']\s*[,/]\s*["']""", "/", text)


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
    found = {}
    waiting = [(f".github/workflows/{workflow}", "\n".join(map(str, [*steps, definition.get("env")])))]
    while waiting:
        name, text = waiting.pop()
        for file, itself in named(name, text).items():
            if itself and file not in found and file not in stop and any(
                    kind.search(file) for kind in (SCRIPT, COMPOSE, DOCKERFILE)):
                waiting.append((file, None))
            found.setdefault(file, set()).add(name)
    return found


def scope(workflow, step="scope"):
    """The rule of a detect job (scripts/ci/detect_path_scope.sh): does a change of this path alone start the work?"""
    job = WORKFLOWS[workflow]["jobs"]["detect"]
    env = {**job.get("env", {}), **next(entry for entry in job["steps"] if entry.get("id") == step)["env"]}
    counted, ignored = re.compile(env["PATH_REGEX"]), re.compile(env.get("IGNORE_REGEX") or "$^")
    return lambda path: bool(counted.search(path)) and not ignored.search(path)


def required(*changed):
    return set(ci_gate.required_checks(WORKFLOWS, POLICY, "api", list(changed))[0])


class PathFilterTest(unittest.TestCase):
    maxDiff = None


class WebScope(PathFilterTest):
    """Frontend CI: PATH_REGEX of the detect job, and the same list as `paths` of the push trigger."""

    IN_SCOPE = staticmethod(scope("frontend-ci.yml"))
    # What Vitest and Playwright load. The scripts beside them are run by other workflows, with their own filters.
    TESTED = re.compile(r"^(frontend/(apps/web/(src|e2e|a11y|acceptance)/|apps/web/[^/]+\.ts$|packages/)|web/marketing/"
                        r"|scripts/(serve|validate)-marketing-site\.mjs$)")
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

    def test_a_push_and_a_pull_request_have_the_same_scope(self):
        push = WORKFLOWS["frontend-ci.yml"].get("on", WORKFLOWS["frontend-ci.yml"].get(True))["push"]["paths"]
        for path in (*FILES, "frontend/new", "web/marketing/new"):
            self.assertEqual(ci_gate.filter_matches(path, push), self.IN_SCOPE(path), path)


if __name__ == "__main__":
    unittest.main()
