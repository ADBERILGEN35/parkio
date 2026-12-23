#!/usr/bin/env python3
"""Every test under scripts/ is started by a workflow, and every script is text that its interpreter can read.

A test counts as started when a line of a workflow's `run` block, or of a shell script that is started, runs it. A
name under `paths:`, in a comment, in an `echo`, in a list of files or in the text of a Python or JavaScript test
starts nothing. Conditions around the line are not read: a step with `if: false` still counts.
"""
import re
import subprocess
import unittest
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = re.compile(r"\.(py|sh|mjs|cjs|js)$")
TEST = re.compile(r"^test[-_]|\.test\.\w+$|[-_]test\.(py|sh)$")
INTERPRETER = re.compile(r"""(^|[\s;&|("])(bash|sh|python3?|node|source|exec|\$PY)"?\s""")
NO_START = re.compile(r"^\s*(#|echo\b)|\bbash -n\b|\bpy_compile\b|\bgrep\b")  # comment, text, syntax check, text search
COMMAND = re.compile(r"""^\s*(\w+=\S+\s+)*"?(\./|scripts/|\$\{?\w+\}?/)[^\s"]*$""")


def tracked(*paths):
    listed = subprocess.run(["git", "ls-files", "-z", "--", *paths], cwd=ROOT, capture_output=True, check=True)
    return [name for name in listed.stdout.decode("utf-8").split("\0") if SCRIPT.search(name)]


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
    for found in re.finditer(rf"(?<![\w-])({re.escape(Path(name).name)}{module})(?![\w-]|\.\w)", line):
        before = line[:found.start()]
        if not NO_START.search(before) and INTERPRETER.search(before) or COMMAND.search(before):
            return True
    return False


def started(scripts, workflow_text):
    """The scripts that `workflow_text` starts, directly or through shell scripts. `scripts` maps name to text."""
    found, waiting = set(), [workflow_text]
    while waiting:
        lines = waiting.pop().replace("\\\n", " ").splitlines()
        for name in scripts.keys() - found:
            if any(starts(name, line) for line in lines if Path(name).stem in line):
                found.add(name)
                if name.endswith(".sh"):
                    waiting.append(scripts[name])
    return found


class ScriptTestsAreRunTest(unittest.TestCase):

    def test_every_test_is_started_by_a_workflow(self):
        scripts = {name: (ROOT / name).read_text(encoding="utf-8", errors="replace") for name in tracked("scripts")}
        tests = {name for name in scripts if TEST.search(Path(name).name)}
        self.assertGreater(len(tests), 100)
        files = [*(ROOT / ".github/workflows").glob("*.yml"), *(ROOT / ".github/actions").glob("*/action.yml")]
        workflows = "\n".join(block for file in files for block in run_blocks(yaml.safe_load(file.read_text(encoding="utf-8"))))
        self.assertEqual(sorted(tests - started(scripts, workflows)), [])

    def test_only_a_line_that_runs_a_script_starts_it(self):
        scripts = {f"scripts/{name}": text for name, text in {
            "runner.sh": '# bash scripts/test-no1.sh\necho "bash scripts/test-no2.sh"\nbash -n scripts/test-no3.sh\n'
                         'files="scripts/test-no4.sh"\ngrep -q x scripts/test-no5.sh\ncat \\\n  scripts/test-no8.sh\n'
                         'bash scripts/test-a.sh\n"$ROOT/scripts/test-b.sh" >log\nrun name python3 \\\n  "$ROOT/scripts/test_c.py"\n',
            "wiring.test.mjs": "spawnSync('bash', ['scripts/test-no6.sh'])\n",
            "test_d.py": '"""Run by hand: bash scripts/test-no7.sh"""\n',
            "test-a.sh": "exec node --test scripts/helper.test.cjs\n", "test-b.sh": "", "test_c.py": "", "helper.test.cjs": "",
            "test_d_more.py": "", "test-e.sh": "", "test-f.sh": "", "test-g.sh": "",
            **{f"test-no{i}.sh": "" for i in range(1, 9)}}.items()}
        workflow = ("chmod +x scripts/test-no1.sh\n./scripts/runner.sh\nnode --test scripts/wiring.test.mjs\n"
                    "python3 -m unittest ci.test_d scripts/ci/other.py\nif ! bash scripts/test-e.sh; then exit 1; fi\n"
                    "MODE=x ./scripts/test-f.sh\nscripts/test-g.sh")
        self.assertEqual(scripts.keys() - started(scripts, workflow),
                         {"scripts/test_d_more.py", *(f"scripts/test-no{i}.sh" for i in range(1, 9))})

    def test_every_script_is_utf_8_text(self):
        # Two scripts were UTF-16: Node stopped at their first character.
        for name in tracked():
            with self.subTest(script=name):
                content = (ROOT / name).read_bytes()
                self.assertNotIn(b"\0", content)
                content.decode("utf-8")


if __name__ == "__main__":
    unittest.main()
