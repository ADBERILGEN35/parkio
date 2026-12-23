#!/usr/bin/env python3
"""scripts/package-marketing-waitlist-bundles.sh writes a real zip of the committed landing page.

Hostinger unpacks the file into public_html, so it has to be a zip whatever tools the machine has, and hold
the bytes git recorded: a Windows checkout has CRLF line ends in the working tree.
"""
import re
import shutil
import subprocess
import tempfile
import unittest
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = "scripts/package-marketing-waitlist-bundles.sh"
SOURCE = "web/marketing/"
MODE_META = re.compile(rb'(<meta name="parkio-waitlist-mode" content=")[^"]*(")')


def git(*args):
    return subprocess.run(["git", "-C", str(ROOT), *args], check=True, capture_output=True).stdout


class PackageMarketingBundlesTest(unittest.TestCase):

    def package(self, mode, out):
        # shutil.which: on Windows a bare "bash" starts WSL's, not the one of the PATH.
        run = subprocess.run([shutil.which("bash"), SCRIPT, mode, out], cwd=ROOT, capture_output=True, text=True)
        self.assertEqual(0, run.returncode, run.stdout + run.stderr)
        self.assertEqual([], [p.name for p in Path(out).iterdir() if p.is_dir()], "work folder left behind")
        (bundle,) = Path(out).glob("*.zip")
        self.assertEqual(f"parkio-marketing-{mode}-{git('rev-parse', 'HEAD').decode()[:12]}.zip", bundle.name)
        return bundle

    def check(self, mode, meta):
        expected = {}
        for name in git("ls-tree", "-r", "--name-only", "-z", "HEAD", SOURCE).decode().split("\0"):
            inside = name.removeprefix(SOURCE)
            if inside and not re.fullmatch(r"[^/]*\.test\.mjs", inside):
                expected[inside] = git("cat-file", "blob", f"HEAD:{name}")
        self.assertIn(".htaccess", expected)
        expected["index.html"], changed = MODE_META.subn(rb"\g<1>" + meta + rb"\g<2>", expected["index.html"])
        self.assertEqual(1, changed)

        with tempfile.TemporaryDirectory() as out:
            bundle = self.package(mode, out)
            self.assertTrue(zipfile.is_zipfile(bundle), "not a zip archive")
            with zipfile.ZipFile(bundle) as archive:
                self.assertIsNone(archive.testzip())
                packed = {name: archive.read(name) for name in archive.namelist()}
                self.assertEqual(len(archive.namelist()), len(packed), "a name twice")
        self.assertEqual(sorted(expected), sorted(packed))
        self.assertEqual([], [name for name in expected if expected[name] != packed[name]], "changed bytes")

    def test_staged(self):
        self.check("staged", b"unavailable")

    def test_launch(self):
        self.check("launch", b"api")

    def test_the_same_commit_gives_the_same_file(self):
        with tempfile.TemporaryDirectory() as one, tempfile.TemporaryDirectory() as two:
            self.assertEqual(self.package("launch", one).read_bytes(), self.package("launch", two).read_bytes())


if __name__ == "__main__":
    unittest.main()
