#!/usr/bin/env python3
"""Every script is text that its interpreter can read."""
import re
import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = re.compile(r"\.(py|sh|mjs|cjs|js)$")


def tracked(*paths):
    listed = subprocess.run(["git", "ls-files", "-z", "--", *paths], cwd=ROOT, capture_output=True, check=True)
    return [name for name in listed.stdout.decode("utf-8").split("\0") if SCRIPT.search(name)]


class ScriptTestsAreRunTest(unittest.TestCase):

    def test_every_script_is_utf_8_text(self):
        # Two scripts were UTF-16: Node stopped at their first character.
        for name in tracked():
            with self.subTest(script=name):
                content = (ROOT / name).read_bytes()
                self.assertNotIn(b"\0", content)
                content.decode("utf-8")


if __name__ == "__main__":
    unittest.main()
