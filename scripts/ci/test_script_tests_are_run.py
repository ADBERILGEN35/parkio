#!/usr/bin/env python3
"""Every test under scripts/ is started by a workflow, and every script is text that its interpreter can read.

A test counts as started when the `run` block of a workflow names it, or when a script that is started names it
outside a comment. A name under `paths:` starts nothing. JavaScript tests also read other scripts as text, so
there only a line that imports or starts the file counts.
"""
import re
import subprocess
import unittest
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = re.compile(r"\.(py|sh|mjs|cjs|js)$")
TEST = re.compile(r"^test[-_]|\.test\.\w+$|[-_]test\.(py|sh)$")
JAVASCRIPT_START = re.compile(r"\b(require|import|from|spawn\w*|exec\w*)\b")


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


def statements(name, text):
    """The lines of a script that can start another one."""
    lines = [line for line in text.splitlines() if not re.match(r"\s*(#|//|\*|/\*)", line)]
    if re.search(r"\.(mjs|cjs|js)$", name):
        lines = [line for line in lines if JAVASCRIPT_START.search(line)]
    return "\n".join(lines)


def names(name, text):
    base = re.escape(Path(name).name)
    if name.endswith(".py"):  # also `python3 -m unittest a.b.test_x` and `import helper`
        base = rf"{re.escape(Path(name).stem)}(\.py)?"
    return re.search(rf"(?<![\w-]){base}(?![\w-])", text) is not None


def started(scripts, workflow_text):
    """The scripts that `workflow_text` starts, directly or through one another. `scripts` maps name to text."""
    found, waiting = set(), [workflow_text]
    while waiting:
        text = waiting.pop()
        for name in scripts.keys() - found:
            if names(name, text):
                found.add(name)
                waiting.append(statements(name, scripts[name]))
    return found


class ScriptTestsAreRunTest(unittest.TestCase):

    def test_every_test_is_started_by_a_workflow(self):
        scripts = {name: (ROOT / name).read_text(encoding="utf-8", errors="replace") for name in tracked("scripts")}
        tests = {name for name in scripts if TEST.search(Path(name).name)}
        self.assertGreater(len(tests), 100)
        files = [*(ROOT / ".github/workflows").glob("*.yml"), *(ROOT / ".github/actions").glob("*/action.yml")]
        workflows = "\n".join(block for file in files for block in run_blocks(yaml.safe_load(file.read_text(encoding="utf-8"))))
        self.assertEqual(sorted(tests - started(scripts, workflows)), [])

    def test_a_name_in_a_comment_or_in_a_text_check_starts_nothing(self):
        scripts = {"scripts/runner.sh": "# test-a.sh\nbash scripts/test-b.sh\n",
                   "scripts/test-a.sh": "", "scripts/test-b.sh": "",
                   "scripts/test-c.sh": "", "scripts/wiring.test.mjs": "read('scripts/test-c.sh')\n",
                   "scripts/helper.test.cjs": "", "scripts/test-d.sh": "node --test scripts/helper.test.cjs\n",
                   "scripts/ci/test_e.py": "", "scripts/ci/test_e_more.py": ""}
        workflow = "scripts/runner.sh\nnode --test scripts/wiring.test.mjs\nbash scripts/test-d.sh\npython3 -m unittest ci.test_e"
        self.assertEqual(scripts.keys() - started(scripts, workflow),
                         {"scripts/test-a.sh", "scripts/test-c.sh", "scripts/ci/test_e_more.py"})

    def test_every_script_is_utf_8_text(self):
        # Two scripts were UTF-16: Node stopped at their first character.
        for name in tracked():
            with self.subTest(script=name):
                content = (ROOT / name).read_bytes()
                self.assertNotIn(b"\0", content)
                content.decode("utf-8")


if __name__ == "__main__":
    unittest.main()
