#!/usr/bin/env python3
"""detect_path_scope.sh: non-PR always runs; PR matches PATH_REGEX against the merge-base range."""
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent / "detect_path_scope.sh"


def init_repo(root: Path):
    subprocess.run(["git", "init", "-b", "api"], cwd=root, check=True, capture_output=True)
    subprocess.run(["git", "config", "user.email", "t@example.com"], cwd=root, check=True)
    subprocess.run(["git", "config", "user.name", "t"], cwd=root, check=True)
    (root / "README").write_text("a\n")
    subprocess.run(["git", "add", "README"], cwd=root, check=True)
    subprocess.run(["git", "commit", "-m", "base"], cwd=root, check=True)
    subprocess.run(["git", "branch", "master"], cwd=root, check=True)
    subprocess.run(["git", "remote", "add", "origin", root.as_uri()], cwd=root, check=True)
    subprocess.run(["git", "fetch", "origin"], cwd=root, check=True, capture_output=True)


def run_detect(cwd: Path, *, event: str, base_ref: str, regex: str, out: Path, check=True, **more):
    env = {
        "PATH": os.environ.get("PATH", "/usr/bin:/bin"),
        "EVENT_NAME": event,
        "BASE_REF": base_ref,
        "PATH_REGEX": regex,
        "GITHUB_OUTPUT": str(out),
        **more,
    }
    return subprocess.run(
        ["bash", str(SCRIPT)],
        cwd=cwd,
        env=env,
        capture_output=True,
        text=True,
        check=check,
    )


class DetectPathScopeTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        init_repo(self.root)
        self.out = self.root / "out.txt"

    def test_non_pr_always_true(self):
        run_detect(self.root, event="workflow_dispatch", base_ref="", regex="^services/", out=self.out)
        self.assertIn("run=true", self.out.read_text())

    def test_pr_with_matching_path_true(self):
        (self.root / "services").mkdir()
        (self.root / "services" / "x.txt").write_text("x\n")
        subprocess.run(["git", "add", "services"], cwd=self.root, check=True)
        subprocess.run(["git", "commit", "-m", "svc"], cwd=self.root, check=True)
        run_detect(
            self.root,
            event="pull_request",
            base_ref="api",
            regex="^services/",
            out=self.out,
        )
        self.assertIn("run=true", self.out.read_text())

    def test_pr_without_matching_path_false(self):
        (self.root / "docs").mkdir()
        (self.root / "docs" / "x.md").write_text("x\n")
        subprocess.run(["git", "add", "docs"], cwd=self.root, check=True)
        subprocess.run(["git", "commit", "-m", "docs"], cwd=self.root, check=True)
        run_detect(
            self.root,
            event="pull_request",
            base_ref="api",
            regex="^services/",
            out=self.out,
        )
        self.assertIn("run=false", self.out.read_text())


class NothingIsSkippedByMistakeTest(unittest.TestCase):
    """run=false skips required work, so whatever the script cannot tell must not end as run=false."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        init_repo(self.root)

    def git(self, *args, **options):
        subprocess.run(["git", *args], cwd=self.root, check=True, capture_output=True, **options)

    def commit(self, files):
        for name, text in files.items():
            (self.root / name).parent.mkdir(parents=True, exist_ok=True)
            (self.root / name).write_text(text)
        self.git("add", "-A")
        self.git("commit", "-m", "x")

    def scope(self, regex="^services/", **more):
        out = Path(self.tmp.name) / ".git" / "output"
        out.write_text("")
        result = run_detect(self.root, event="pull_request", base_ref="api", regex=regex, out=out, check=False, **more)
        return result.returncode, out.read_text()

    def test_a_file_moved_out_of_the_scope_still_counts(self):
        self.commit({"services/a.txt": "".join(f"line {i}\n" for i in range(50))})
        self.git("fetch", "origin")
        (self.root / "docs").mkdir()
        self.git("mv", "services/a.txt", "docs/a.txt")
        self.git("commit", "-m", "move")
        self.assertEqual(self.scope(), (0, "run=true\n"))

    def test_a_long_file_list_is_searched_like_a_short_one(self):
        blob = subprocess.run(["git", "hash-object", "-w", "--stdin"], cwd=self.root, input=b"x", check=True,
                              capture_output=True).stdout.decode().strip()
        index = "".join(f"100644 {blob}\tservices/a-service/src/main/java/com/example/Changed{i}.java\n" for i in range(5000))
        self.git("update-index", "--index-info", input=index.encode())
        self.git("commit", "-m", "many")
        self.assertEqual(self.scope(), (0, "run=true\n"))

    def test_a_name_outside_ascii_counts(self):
        self.commit({"services/\u015fehir.txt": "x\n"})
        self.assertEqual(self.scope(), (0, "run=true\n"))

    def assert_the_job_fails(self, **scope):
        code, output = self.scope(**scope)
        self.assertNotEqual(code, 0)
        self.assertEqual(output, "")

    def test_a_failing_diff_or_an_invalid_pattern_fails_the_job(self):
        self.commit({"services/a.txt": "x\n"})
        self.assert_the_job_fails(regex="^(services/")
        stub = Path(self.tmp.name) / ".git" / "stub"
        stub.mkdir()
        (stub / "git").write_text(f'#!/bin/sh\ncase " $* " in *" diff "*) exit 128 ;; esac\nexec "{shutil.which("git")}" "$@"\n')
        (stub / "git").chmod(0o755)
        self.assert_the_job_fails(PATH=f"{stub}{os.pathsep}{os.environ['PATH']}")


class IgnoredPathsTest(NothingIsSkippedByMistakeTest):
    """IGNORE_REGEX: changed paths that do not count, although PATH_REGEX matches them."""

    IGNORE = "^services/[^/]+/docs/"

    def scope(self, regex="^services/", **more):
        return super().scope(regex, **{"IGNORE_REGEX": self.IGNORE, **more})

    def test_only_ignored_paths_are_out_of_scope(self):
        self.commit({"services/a/docs/x.md": "x\n", "README": "b\n"})
        self.assertEqual(self.scope(), (0, "run=false\n"))
        self.assertEqual(super().scope(), (0, "run=true\n"))

    def test_one_other_path_in_scope_is_enough(self):
        self.commit({"services/a/docs/x.md": "x\n", "services/a/x.java": "x\n"})
        self.assertEqual(self.scope(), (0, "run=true\n"))

    def test_a_file_moved_to_an_ignored_path_still_counts(self):
        self.commit({"services/a/x.txt": "".join(f"line {i}\n" for i in range(50))})
        self.git("fetch", "origin")
        (self.root / "services/a/docs").mkdir()
        self.git("mv", "services/a/x.txt", "services/a/docs/x.txt")
        self.git("commit", "-m", "move")
        self.assertEqual(self.scope(), (0, "run=true\n"))

    def test_an_invalid_ignore_pattern_fails_the_job(self):
        self.commit({"services/a/docs/x.md": "x\n"})
        self.assert_the_job_fails(IGNORE_REGEX="^(services/")


if __name__ == "__main__":
    unittest.main()
