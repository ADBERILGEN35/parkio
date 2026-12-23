#!/usr/bin/env python3
"""scripts/kafka-dlt-redrive.sh --in-docker, with a docker that only writes down how it was called."""
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "kafka-dlt-redrive.sh"
BASH = shutil.which("bash")
IMAGE = "example.invalid/notification-service@sha256:abc"
STUB = """#!/usr/bin/env bash
printf '%s\\n' "$@" >> "$DOCKER_CALLS"
if [ "$1" = inspect ]; then
  [ -z "${NO_CONTAINER:-}" ] || { echo "No such container" >&2; exit 1; }
  echo "$DOCKER_IMAGE"
fi
"""
SELECTION = ["--source-topic", "parkio.dlt.notification", "--target-topic", "parkio.parking.spot"]


class InDockerTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)
        stub = self.folder / "bin" / "docker"
        stub.parent.mkdir()
        stub.write_text(STUB, encoding="utf-8", newline="\n")
        stub.chmod(0o755)
        self.lib = self.folder / "lib"
        self.lib.mkdir()
        self.calls = self.folder / "calls"

    def run_script(self, *options, **environment):
        # `pwd` in the shell gives the path in the form this shell calls absolute, on Windows too.
        lib = subprocess.run([BASH, "-c", "pwd"], cwd=self.lib, capture_output=True, text=True, check=True).stdout.strip()
        env = {**os.environ, "DOCKER_CALLS": self.calls.as_posix(), "DOCKER_IMAGE": IMAGE, "PARKIO_DLT_REDRIVE_LIB": lib,
               "MSYS_NO_PATHCONV": "1", "PATH": f"{self.folder / 'bin'}{os.pathsep}{os.environ['PATH']}", **environment}
        result = subprocess.run([BASH, SCRIPT.as_posix(), "--in-docker", *options], env=env, cwd=self.folder,
                                capture_output=True, text=True)
        calls = self.calls.read_text(encoding="utf-8").splitlines() if self.calls.exists() else []
        return result, calls, lib

    def test_runs_in_the_network_of_the_stack_against_the_inner_listener(self):
        result, calls, lib = self.run_script(*SELECTION, "--reason", "consumer fixed", "--execute")

        self.assertEqual(result.returncode, 0, result.stderr)
        # The name Compose gives the container: no Compose file sets one of its own.
        self.assertEqual(calls[calls.index("run") - 1], "parkio-notification-service-1")
        self.assertEqual(calls[calls.index("run"):], [
            "run", "--rm", "--pull", "never", "--no-healthcheck", "--network", "parkio-backend",
            "--user", "10001:10001", "--read-only",
            # Snappy and zstd unpack a native library into /tmp and load it from there.
            "--tmpfs", "/tmp:exec",
            "--memory", "384m", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
            "--env", "PARKIO_OPERATOR", "--volume", f"{lib}:/opt/dlt-redrive:ro", "--entrypoint", "java", IMAGE,
            "-Xmx192m", "-cp", "/opt/dlt-redrive/*", "com.parkio.tools.dltredrive.KafkaDltRedriveTool",
            "--bootstrap-servers", "kafka:9092", *SELECTION, "--reason", "consumer fixed", "--execute"])
        self.assertNotIn("localhost", " ".join(calls))

    def test_refuses_another_broker(self):
        for option in (["--bootstrap-servers", "localhost:29092"], ["--bootstrap-servers=localhost:29092"]):
            with self.subTest(option=option):
                result, calls, _ = self.run_script(*SELECTION, *option)
                self.assertEqual(result.returncode, 2)
                self.assertIn("always uses kafka:9092", result.stderr)
                self.assertNotIn("run", calls)

    def test_says_how_to_get_the_libraries(self):
        result, calls, _ = self.run_script(*SELECTION, PARKIO_DLT_REDRIVE_LIB="/nowhere/lib")
        self.assertEqual(result.returncode, 2)
        self.assertIn(":tools:dlt-redrive:installDist", result.stderr)
        self.assertEqual(calls, [])

    def test_refuses_a_relative_folder(self):
        # Docker would take it for the name of a volume and mount an empty one.
        result, calls, _ = self.run_script(*SELECTION, PARKIO_DLT_REDRIVE_LIB="lib")
        self.assertEqual(result.returncode, 2)
        self.assertIn("must be an absolute path", result.stderr)
        self.assertEqual(calls, [])

    def test_stops_without_a_container_that_has_java(self):
        result, calls, _ = self.run_script(*SELECTION, NO_CONTAINER="1")
        self.assertEqual(result.returncode, 2)
        self.assertIn("parkio-notification-service", result.stderr)
        self.assertNotIn("run", calls)


if __name__ == "__main__":
    unittest.main()
