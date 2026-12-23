#!/usr/bin/env python3
"""The production wrapper stops when one of its safety overlays is missing; it never renders without them."""
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


class ProductionOverlaysRequiredTest(unittest.TestCase):

    def test_no_script_loses_the_status_of_the_overlay_helper(self):
        # mapfile answers 0 whatever the command inside <( ) answered.
        for path in ("scripts/parkio-prod-compose.sh", "scripts/lib/deploy-common.sh"):
            for line in (ROOT / path).read_text(encoding="utf-8").splitlines():
                if "parkio_select_production_overlays" in line and not line.lstrip().startswith("#"):
                    with self.subTest(file=path, line=line.strip()):
                        self.assertNotIn("< <(", line)

    @unittest.skipIf(sys.platform == "win32", "needs a POSIX bash")
    def test_the_wrapper_stops_when_an_overlay_is_missing(self):
        for missing in (None, "docker-compose.civo-alertmanager.yml", "docker-compose.civo-nonroot.yml"):
            with self.subTest(missing=missing), tempfile.TemporaryDirectory() as folder:
                root = Path(folder)
                shutil.copytree(ROOT / "scripts", root / "scripts")
                (root / "docker").mkdir()
                for path in list((ROOT / "docker").glob("*.yml")) + [ROOT / "docker/compose.production.files"]:
                    if path.name != missing:
                        shutil.copy(path, root / "docker" / path.name)
                (root / "docker/.env.azure-hosted-beta").write_text("")
                stub = root / "bin/docker"
                stub.parent.mkdir()
                stub.write_text('#!/bin/sh\necho "$@" >> "$CALLS"\n')
                stub.chmod(0o755)
                calls = root / "calls"
                env = {**os.environ, "PATH": f"{stub.parent}{os.pathsep}{os.environ['PATH']}", "CALLS": str(calls)}
                run = subprocess.run(["bash", str(root / "scripts/parkio-prod-compose.sh"), "ps"],
                                     env=env, capture_output=True, text=True)
                if missing:
                    self.assertNotEqual(0, run.returncode, run.stderr)
                    self.assertIn(missing, run.stderr)
                    self.assertFalse(calls.exists(), "docker was called")
                else:
                    self.assertEqual(0, run.returncode, run.stderr)
                    self.assertIn("docker-compose.civo-nonroot.yml", calls.read_text())


if __name__ == "__main__":
    unittest.main()
