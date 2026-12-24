#!/usr/bin/env python3
"""Every test script of the repository is started by a workflow, and every script is text that its interpreter can read.

A test counts as started when a line of a workflow's `run` block, of a shell script that is started, or of a package
script that `pnpm` starts there runs it, by its name or by a pattern such as `scripts/release/*.test.mjs`. A
name under `paths:`, in a comment, in an `echo`, in a list of files or in the text of a Python or JavaScript test
starts nothing. Conditions around the line are not read: a step with `if: false` still counts. The TypeScript tests
of the web and the phone app are not listed: Vitest and Jest find them themselves.
"""
import json
import re
import subprocess
import unittest
from pathlib import Path, PurePosixPath

import yaml

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = re.compile(r"\.(py|sh|mjs|cjs|js)$")
TEST = re.compile(r"^test[-_]|\.test\.\w+$|[-_]test\.(py|sh)$")
INTERPRETER = re.compile(r"""(^|[\s;&|("])(bash|sh|python3?|node|source|exec|\$PY)"?\s""")
NO_START = re.compile(r"^\s*(#|echo\b)|\bbash -n\b|\bpy_compile\b|\bgrep\b")  # comment, text, syntax check, text search
COMMAND = re.compile(r"""^\s*(\w+=\S+\s+)*"?(\./|scripts/|\$\{?\w+\}?/)[^\s"]*$""")
PATTERN = re.compile(r"""[^\s"']*\*[^\s"']*\.(py|sh|mjs|cjs|js)(?![\w.])""")


def tracked():
    listed = subprocess.run(["git", "ls-files", "-z"], cwd=ROOT, capture_output=True, check=True)
    return listed.stdout.decode("utf-8").split("\0")


def package_scripts():
    """What `pnpm <name>` runs, for every package.json; packages that share a name are taken together."""
    commands = {}
    for name in tracked():
        if Path(name).name == "package.json":
            for script, text in json.loads((ROOT / name).read_text(encoding="utf-8")).get("scripts", {}).items():
                commands[script] = f"{commands.get(script, '')}\n{text}"
    return commands


def run_blocks(node):
    if isinstance(node, dict):
        for key, value in node.items():
            if key == "run" and isinstance(value, str):
                yield value
            else:
                yield from run_blocks(value)
    elif isinstance(node, list):
        for value in node:
            yield from run_blocks(value)


def starts(name, line):
    """Whether this shell line runs the script `name`: as a command, or given to an interpreter."""
    module = rf"|\b{re.escape(Path(name).stem)}" if name.endswith(".py") else ""  # python3 -m unittest a.b.test_x
    found = list(re.finditer(rf"(?<![\w-])({re.escape(Path(name).name)}{module})(?![\w-]|\.\w)", line))
    for pattern in PATTERN.finditer(line):
        path = re.sub(r"^(\.{1,2}/)+", "", pattern.group())
        if "/" in path and PurePosixPath(name).match(path):  # `*.test.mjs` alone does not say which folder's
            found.append(pattern)
    for match in found:
        before = line[:match.start()]
        if not NO_START.search(before) and INTERPRETER.search(before) or COMMAND.search(before):
            return True
    return False


def started(scripts, workflow_text, commands):
    """The scripts that `workflow_text` starts, directly, through shell scripts or through pnpm. `scripts` maps name
    to text, `commands` the name of a package script to its text."""
    found, followed, waiting = set(), set(), [workflow_text]
    while waiting:
        text = waiting.pop().replace("\\\n", " ")
        lines = text.splitlines()
        with_pattern = [line for line in lines if PATTERN.search(line)]
        for name in scripts.keys() - found:
            stem = Path(name).stem
            with_name = [line for line in lines if stem in line] if stem in text else []
            if any(starts(name, line) for line in with_name + with_pattern):
                found.add(name)
                if name.endswith(".sh"):
                    waiting.append(scripts[name])
        for line in lines:
            before, pnpm, words = line.partition("pnpm ")
            if pnpm and not NO_START.search(before):
                called = commands.keys() & set(words.split()) - followed
                followed |= called
                waiting += [commands[script] for script in called]
    return found


class ScriptTestsAreRunTest(unittest.TestCase):

    def test_every_test_is_started_by_a_workflow(self):
        names = [name for name in tracked() if SCRIPT.search(name)]
        tests = {name for name in names if TEST.search(Path(name).name)}
        self.assertGreater(len(tests), 100)
        self.assertGreater(len([name for name in tests if name.startswith(("frontend/", "web/"))]), 10)
        scripts = {name: (ROOT / name).read_text(encoding="utf-8", errors="replace") for name in names
                   if name in tests or name.endswith(".sh")}
        files = [*(ROOT / ".github/workflows").glob("*.yml"), *(ROOT / ".github/actions").glob("*/action.yml")]
        workflows = "\n".join(block for file in files for block in run_blocks(yaml.safe_load(file.read_text(encoding="utf-8"))))
        self.assertEqual(sorted(tests - started(scripts, workflows, package_scripts())), [])

    def test_only_a_line_that_runs_a_script_starts_it(self):
        scripts = {f"scripts/{name}": text for name, text in {
            "runner.sh": '# bash scripts/test-no1.sh\necho "bash scripts/test-no2.sh"\nbash -n scripts/test-no3.sh\n'
                         'files="scripts/test-no4.sh"\ngrep -q x scripts/test-no5.sh\ncat \\\n  scripts/test-no8.sh\n'
                         'bash scripts/test-a.sh\n"$ROOT/scripts/test-b.sh" >log\nrun name python3 \\\n  "$ROOT/scripts/test_c.py"\n',
            "wiring.test.mjs": "spawnSync('bash', ['scripts/test-no6.sh'])\n",
            "test_d.py": '"""Run by hand: bash scripts/test-no7.sh"""\n',
            "test-a.sh": "exec node --test scripts/helper.test.cjs\n", "test-b.sh": "", "test_c.py": "", "helper.test.cjs": "",
            "test_d_more.py": "", "test-e.sh": "", "test-f.sh": "", "test-g.sh": "",
            "unit/a.test.mjs": "", "unit/b.test.mjs": "", "no9/a.test.mjs": "", "no10/a.test.mjs": "", "no11.test.mjs": "",
            **{f"test-no{i}.sh": "" for i in range(1, 9)}}.items()}
        commands = {"unit:test": "node --test ./scripts/unit/*.test.mjs", "unused:test": "node --test ./scripts/no9/*.test.mjs"}
        workflow = ("chmod +x scripts/test-no1.sh\n./scripts/runner.sh\nnode --test scripts/wiring.test.mjs\n"
                    "python3 -m unittest ci.test_d scripts/ci/other.py\nif ! bash scripts/test-e.sh; then exit 1; fi\n"
                    "MODE=x ./scripts/test-f.sh\nscripts/test-g.sh\npnpm --filter @a/b unit:test\n# pnpm unused:test\n"
                    "ls scripts/no10/*.test.mjs\nnode scripts/check.mjs --all\n"
                    'if [[ "$args" == *" exec "* ]]; then cd scripts && node --test *.test.mjs; fi')
        self.assertEqual(scripts.keys() - started(scripts, workflow, commands),
                         {"scripts/test_d_more.py", *(f"scripts/test-no{i}.sh" for i in range(1, 9)),
                          "scripts/no9/a.test.mjs", "scripts/no10/a.test.mjs", "scripts/no11.test.mjs"})

    def test_every_script_is_utf_8_text(self):
        # Two scripts were UTF-16: Node stopped at their first character.
        for name in filter(SCRIPT.search, tracked()):
            with self.subTest(script=name):
                content = (ROOT / name).read_bytes()
                self.assertNotIn(b"\0", content)
                content.decode("utf-8")


if __name__ == "__main__":
    unittest.main()
