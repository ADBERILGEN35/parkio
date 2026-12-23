#!/usr/bin/env python3
import contextlib
import importlib.util
import io
import json
import os
import subprocess
import tempfile
import textwrap
import unittest
from pathlib import Path
from unittest import mock
import sys

ROOT = Path(__file__).resolve().parents[2]
_MOD = ROOT / "scripts" / "ci" / "generate-candidate-slsa-predicate.py"
_spec = importlib.util.spec_from_file_location("gen_pred", _MOD)
_mod = importlib.util.module_from_spec(_spec)
assert _spec.loader is not None
_spec.loader.exec_module(_mod)
build_predicate = _mod.build_predicate


class PredicateContract(unittest.TestCase):
    def test_separates_images_run_from_publish_run(self):
        pred = build_predicate(
            source_sha="a" * 40,
            digest="sha256:" + "b" * 64,
            image_name="ghcr.io/adberilgen35/parkio/user-service",
            candidate_images_run_id="111",
            publish_run_id="222",
            workflow_ref="ADBERILGEN35/parkio/.github/workflows/candidate-publish.yml@refs/heads/api",
        )
        ext = pred["buildDefinition"]["externalParameters"]
        self.assertEqual(ext["candidateImagesRunId"], "111")
        self.assertEqual(ext["candidatePublishRunId"], "222")
        self.assertEqual(pred["runDetails"]["metadata"]["invocationId"], "222")
        self.assertNotEqual(ext["candidateImagesRunId"], pred["runDetails"]["metadata"]["invocationId"])
        self.assertEqual(ext["publishedDigest"], "sha256:" + "b" * 64)
        self.assertIn("a" * 40, ext["source"])
        meta = pred["runDetails"]["metadata"]
        self.assertNotIn("startedOn", meta)
        self.assertNotIn("finishedOn", meta)

    def test_cli_writes_file(self):
        import subprocess

        with tempfile.TemporaryDirectory() as td:
            out = Path(td) / "p.json"
            subprocess.run(
                [
                    sys.executable,
                    str(ROOT / "scripts/ci/generate-candidate-slsa-predicate.py"),
                    "--source-sha",
                    "c" * 40,
                    "--digest",
                    "d" * 64,
                    "--image-name",
                    "ghcr.io/adberilgen35/parkio/auth-service",
                    "--candidate-images-run-id",
                    "9",
                    "--publish-run-id",
                    "10",
                    "--workflow-ref",
                    "ADBERILGEN35/parkio/.github/workflows/candidate-publish.yml@refs/heads/api",
                    "--out",
                    str(out),
                ],
                check=True,
            )
            data = json.loads(out.read_text(encoding="utf-8"))
            self.assertEqual(data["buildDefinition"]["externalParameters"]["candidateImagesRunId"], "9")
            self.assertEqual(data["runDetails"]["metadata"]["invocationId"], "10")


class AttestationStep(unittest.TestCase):
    """The inline Python of candidate-publish.yml that attests what the run has pushed."""

    def attest(self, *services, failing=None):
        workflow = (ROOT / ".github/workflows/candidate-publish.yml").read_text(encoding="utf-8")
        script = textwrap.dedent(workflow.split("<<'ATTEST'\n")[1].split("ATTEST\n")[0])
        calls = []

        def run(command, check):
            self.assertTrue(check)
            calls.append(command)
            if failing and command[0] == "cosign" and command[-1].split("@")[0].endswith(failing):
                raise subprocess.CalledProcessError(1, command)

        env = {"PARKIO_PROVENANCE_OIDC_ISSUER": "issuer", "PARKIO_PROVENANCE_IDENTITY_REGEXP": "identity"}
        argv = ["-", "a" * 40, "1", "ghcr.io/adberilgen35/parkio", "workflow", "2"]
        with tempfile.TemporaryDirectory() as folder, mock.patch.object(sys, "argv", argv), \
                mock.patch.dict(os.environ, env), mock.patch.object(subprocess, "run", run), \
                contextlib.redirect_stdout(io.StringIO()):
            os.chdir(folder)
            Path("published").mkdir()
            rows = [{"service": name, "digest": "sha256:" + "b" * 64} for name in services]
            Path("published/published-digests.json").write_text(json.dumps({"published": rows}), encoding="utf-8")
            try:
                exec(compile(script, "candidate-publish.yml", "exec"), {"__name__": "__main__"})
            finally:
                os.chdir(ROOT)
        return [(command[1], command[-1].split("@")[0].rsplit("/", 1)[1]) for command in calls if command[0] == "cosign"]

    def test_the_web_image_alone_has_nothing_to_attest_and_is_no_failure(self):
        self.assertEqual(self.attest("web"), [])

    def test_every_service_is_attested_and_verified(self):
        self.assertEqual(self.attest("web", "auth-service", "user-service"),
                         [(action, name) for name in ("auth-service", "user-service")
                          for action in ("attest", "verify-attestation")])

    def test_a_failed_attestation_an_empty_list_and_an_unknown_image_fail_the_run(self):
        with self.assertRaises(subprocess.CalledProcessError):
            self.attest("web", "auth-service", failing="auth-service")
        for services in ((), ("auth",), ("auth-service", "other")):
            with self.subTest(services), self.assertRaisesRegex(SystemExit, "fail-closed"):
                self.attest(*services)


class PublicationSelection(unittest.TestCase):
    """The inline Python of candidate-publish.yml that pushes the images named in `services`."""

    def output(self, services):
        workflow = (ROOT / ".github/workflows/candidate-publish.yml").read_text(encoding="utf-8")
        (script,) = [part.split("PY\n")[0] for part in workflow.split("<<'PY'\n") if "\n          wanted = " in part.split("PY\n")[0]]
        with tempfile.TemporaryDirectory() as folder:
            Path(folder, "manifest").mkdir()
            images = [{"service": name, "image_id": "sha256:1"} for name in ("auth-service", "web")]
            Path(folder, "manifest/candidate-manifest.json").write_text(json.dumps({"images": images}), encoding="utf-8")
            done = subprocess.run([sys.executable, "-", "a" * 40, services, "ghcr.io/x"], input=textwrap.dedent(script),
                                  cwd=folder, capture_output=True, text=True)
        self.assertEqual(done.returncode, 1)
        return done.stdout.strip()

    def test_a_name_that_the_manifest_does_not_have_ends_the_run_before_the_first_push(self):
        for services, unknown in (("web,auth", "auth"), ("auth-service, web ,auth-servce", "auth-servce")):
            with self.subTest(services):
                self.assertEqual(self.output(services), f"::error::not in the manifest, nothing was pushed: {unknown}")

    def test_known_names_and_all_reach_the_first_image(self):
        # This folder holds no image, so the script ends there.
        for services, first in (("web", "web"), ("all", "auth-service"), ("", "auth-service")):
            with self.subTest(services):
                self.assertEqual(self.output(services), f"::error::artifact for {first} missing")


if __name__ == "__main__":
    unittest.main()
