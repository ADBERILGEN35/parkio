#!/usr/bin/env python3
"""The MinIO publication: its script against a made-up Docker and registry, the gates of its job, and the pin step."""
from __future__ import annotations

import json
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import yaml

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts" / "ci"))
import publish_minio_images as publication  # noqa: E402

SHA = "0123456789ab" + "0" * 28
SERVER, MC, OTHER = ("sha256:" + digit * 64 for digit in "123")
ENV = {"GITHUB_EVENT_NAME": "workflow_dispatch", "GITHUB_REF": "refs/heads/api", "GITHUB_SHA": SHA,
       "GITHUB_RUN_ID": "7", "APPROVED_SHA": SHA, "CONFIRM": "PUBLISH MINIO 0123456789ab",
       "PUBLISH_TAG": "2026-12-21", "MINIO_NEW_IMAGE": "parkio-minio:candidate", "MINIO_NEW_MC_IMAGE": "parkio-mc:candidate",
       "BUILT_SERVER_ID": SERVER, "BUILT_CLIENT_ID": MC}
TAGS = {name: f"ghcr.io/adberilgen35/parkio/{name}:2026-12-21" for name in ("minio-server", "minio-client")}


def digest_of(image_id: str) -> str:
    return "sha256:" + image_id[-1] * 63 + "f"


class Docker:
    """Local images by name, registry tags by name, and what was pushed."""

    def __init__(self):
        self.images = {"parkio-minio:candidate": SERVER, "parkio-mc:candidate": MC}
        self.registry, self.pushed = {}, []
        self.driver, self.platform, self.failure = "overlay2", "linux/amd64", None
        self.loads_as = self.arrives_as = lambda image_id: image_id
        self.reported = digest_of

    def __call__(self, *args):
        ok = lambda text="": subprocess.CompletedProcess(args, 0, text, "")
        match args:
            case ("docker", "info", *_):
                return ok(self.driver + "\n")
            case ("docker", "image", "inspect", _, _, name):
                return ok(f"{self.images[name]} {self.platform}\n")
            case ("docker", "save", "-o", path, name):
                Path(path).write_text(f"{name} {self.images[name]}", encoding="utf-8")
                return ok()
            case ("docker", "load", "-i", path):
                name, image_id = Path(path).read_text(encoding="utf-8").split()
                self.images[name] = self.loads_as(image_id)
                return ok()
            case ("docker", "tag", source, target):
                self.images[target] = self.images[source]
                return ok()
            case ("docker", "push", tag):
                self.pushed.append(tag)
                self.registry[tag] = self.arrives_as(self.images[tag])
                return ok(f"2026-12-21: digest: {self.reported(self.images[tag])} size: 1\n")
            case ("docker", "buildx", "imagetools", "inspect", tag, *how):
                if self.failure:
                    return subprocess.CompletedProcess(args, 1, "", self.failure)
                if tag not in self.registry:
                    return subprocess.CompletedProcess(args, 1, "", f"ERROR: {tag}: not found\n")
                if how == ["--raw"]:
                    return ok(json.dumps({"config": {"digest": self.registry[tag]}}))
                return ok(digest_of(self.registry[tag]) + "\n")
        raise AssertionError(args)


class Request(unittest.TestCase):
    def test_every_gate_is_needed(self):
        publication.check_request(ENV)
        for change in ({"GITHUB_EVENT_NAME": "pull_request"}, {"GITHUB_REF": "refs/heads/other"},
                       {"GITHUB_REF": "refs/tags/api"}, {"APPROVED_SHA": ""}, {"APPROVED_SHA": SHA[:12]},
                       {"CONFIRM": "PUBLISH 0123456789ab"}, {"CONFIRM": ""}, {"PUBLISH_TAG": ""},
                       {"PUBLISH_TAG": "latest"}, {"GITHUB_SHA": "", "APPROVED_SHA": "", "CONFIRM": "PUBLISH MINIO "}):
            with self.subTest(change), self.assertRaises(publication.Refused):
                publication.check_request(ENV | change)


class Publication(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.saved, self.record = Path(folder.name) / "saved", Path(folder.name) / "record"
        self.docker = Docker()
        self.anonymous = mock.Mock(return_value=401)
        for name, stand_in in (("run", self.docker), ("anonymous_answer", self.anonymous)):
            patch = mock.patch.object(publication, name, stand_in)
            patch.start()
            self.addCleanup(patch.stop)

    def publish(self):
        publication.publish(self.saved, self.record, ENV)
        return json.loads((self.record / "minio-images.json").read_text(encoding="utf-8"))

    def assert_refused(self, action, words):
        with self.assertRaisesRegex(publication.Refused, words):
            action()
        self.assertFalse(self.record.exists())

    def test_the_saved_images_are_pushed_and_recorded_with_what_the_registry_says(self):
        publication.export(self.saved, ENV)
        self.docker.images.clear()
        record = self.publish()
        self.assertEqual(self.docker.pushed, [TAGS["minio-server"], TAGS["minio-client"]])
        self.assertEqual((record["source_sha"], record["run_id"], record["platform"]), (SHA, "7", "linux/amd64"))
        self.assertEqual(record["images"]["minio-client"], {
            "image_id": MC, "tag": TAGS["minio-client"], "digest": digest_of(MC),
            "pin": f"ghcr.io/adberilgen35/parkio/minio-client@{digest_of(MC)}"})
        self.assertIn(f"parkio/minio-server@{digest_of(SERVER)}", (self.record / "SUMMARY.md").read_text(encoding="utf-8"))

    def test_an_image_replaced_after_the_scan_is_not_saved(self):
        self.docker.images["parkio-mc:candidate"] = OTHER
        self.assert_refused(lambda: publication.export(self.saved, ENV), "no longer the image")
        self.assertFalse(self.saved.exists())

    def test_a_tag_of_another_image_stops_the_job_before_the_first_push(self):
        publication.export(self.saved, ENV)
        self.docker.registry[TAGS["minio-client"]] = OTHER
        self.assert_refused(self.publish, "already names another image")
        self.assertEqual(self.docker.pushed, [])

    def test_a_repeated_job_pushes_only_what_is_missing(self):
        publication.export(self.saved, ENV)
        self.docker.registry[TAGS["minio-server"]] = SERVER
        self.assertEqual(self.publish()["images"]["minio-server"]["digest"], digest_of(SERVER))
        self.assertEqual(self.docker.pushed, [TAGS["minio-client"]])

    def test_an_unreadable_registry_is_not_taken_for_a_missing_tag(self):
        publication.export(self.saved, ENV)
        for self.docker.failure in ("ERROR: 401 Unauthorized", "ERROR: dial tcp: lookup ghcr.io: host not found"):
            self.assert_refused(self.publish, "could not read")
        self.assertEqual(self.docker.pushed, [])

    def test_a_package_that_does_not_exist_yet_is_created_by_the_push(self):
        read = lambda: publication.published_digest(TAGS["minio-client"], MC)
        self.docker.failure = f"ERROR: {TAGS['minio-client']}: not found"
        self.assertIsNone(read())
        self.docker.failure = "ERROR: unexpected status from HEAD request: 403 Forbidden\ndenied"
        self.assert_refused(read, "could not read")  # the package exists: 401 without a login
        self.anonymous.return_value = 403
        self.assertIsNone(read())
        self.anonymous.assert_called_with("minio-client")

    def test_the_publish_command_checks_the_request_again(self):
        publication.export(self.saved, ENV)
        for change, code in (({"APPROVED_SHA": ""}, 1), ({}, 0)):
            with mock.patch.dict(publication.os.environ, ENV | change, clear=True):
                self.assertEqual(publication.main(["publish", str(self.saved), str(self.record)]), code)
            self.assertEqual(self.record.exists(), code == 0)

    def test_a_changed_archive_is_not_loaded(self):
        publication.export(self.saved, ENV)
        (self.saved / "minio-server.tar").write_text(f"parkio-minio:candidate {OTHER}", encoding="utf-8")
        self.assert_refused(self.publish, "not the file")

        self.docker.loads_as = lambda image_id: OTHER
        publication.export(self.saved.with_name("other"), ENV)
        self.saved = self.saved.with_name("other")
        self.assert_refused(self.publish, "the loaded image is not")

    def test_a_different_image_or_digest_in_the_registry_after_the_push_is_an_error(self):
        publication.export(self.saved, ENV)
        self.docker.reported = lambda image_id: digest_of(OTHER)
        self.assert_refused(self.publish, "not what was pushed")
        self.docker.registry.clear()
        self.docker.arrives_as = lambda image_id: OTHER
        self.assert_refused(self.publish, "names another image")

    def test_a_public_package_is_published_and_a_second_tag_added(self):
        publication.export(self.saved, ENV)
        self.anonymous.return_value = 200
        self.docker.registry[TAGS["minio-server"].replace(ENV["PUBLISH_TAG"], "earlier")] = OTHER
        self.assertEqual(set(self.publish()["images"]), {"minio-server", "minio-client"})
        self.assertEqual(self.docker.pushed, [TAGS["minio-server"], TAGS["minio-client"]])

    def test_another_store_or_platform_is_refused(self):
        for name, value in (("driver", "overlayfs"), ("platform", "linux/arm64")):
            with self.subTest(name), mock.patch.object(self.docker, name, value):
                self.assert_refused(lambda: publication.export(self.saved, ENV), "overlay2|arm64")


class AnonymousAnswer(unittest.TestCase):
    def test_it_is_the_status_and_a_lost_connection_is_refused(self):
        error = publication.urllib.error
        for failure in (error.HTTPError("https://ghcr.io/token", 401, "", None, None), error.URLError("lost"), TimeoutError()):
            with self.subTest(failure), mock.patch.object(publication.urllib.request, "urlopen", side_effect=failure) as asked:
                if isinstance(failure, error.HTTPError):
                    self.assertEqual(publication.anonymous_answer("minio-server"), 401)
                    self.assertIn("scope=repository:adberilgen35/parkio/minio-server:pull", asked.call_args.args[0])
                else:
                    self.assertRaisesRegex(publication.Refused, "could not ask", publication.anonymous_answer, "minio-server")


class Workflow(unittest.TestCase):
    def setUp(self):
        text = (ROOT / ".github/workflows/minio-upgrade-drill.yml").read_text(encoding="utf-8")
        self.workflow = yaml.safe_load(text)
        self.jobs = self.workflow["jobs"]

    def test_only_the_publish_job_may_write_packages(self):
        self.assertEqual(self.workflow["permissions"], {"contents": "read", "packages": "read"})
        self.assertEqual(set(self.jobs), {"drill", "publish"})
        self.assertNotIn("permissions", self.jobs["drill"])
        self.assertEqual(self.jobs["publish"]["permissions"], {"contents": "read", "packages": "write"})

    def test_the_publish_job_waits_for_the_drill_the_owner_and_every_gate(self):
        job = self.jobs["publish"]
        self.assertEqual((job["needs"], job["environment"]), ("drill", "candidate-publication"))
        # Without a status function in the condition, a failed or cancelled drill also skips the job.
        self.assertEqual(set(" ".join(job["if"].split()).split(" && ")), {
            "github.event_name == 'workflow_dispatch'", "github.ref == 'refs/heads/api'", "inputs.publish_tag != ''",
            "vars.PARKIO_MINIO_PUBLISH_APPROVED_SHA == github.sha"})

    def test_nothing_in_the_drill_can_fail_without_failing_the_job(self):
        self.assertNotIn("continue-on-error", self.jobs["drill"])
        names = [step["name"] for step in self.jobs["drill"]["steps"]]
        for step in self.jobs["drill"]["steps"]:
            self.assertNotIn("continue-on-error", step, step["name"])
        for name in ("Build the images", "Scan the images (HIGH and CRITICAL block)", "Upgrade and rollback drill",
                     "MinIO integration tests against the candidate"):
            self.assertNotIn("if", self.jobs["drill"]["steps"][names.index(name)], name)
            self.assertLess(names.index(name), names.index("Save the images for the publish job"))

    def test_a_request_is_checked_before_anything_is_built_even_without_a_tag(self):
        steps = self.jobs["drill"]["steps"]
        names = [step["name"] for step in steps]
        self.assertEqual(steps[names.index("Check the request to publish")]["if"],
                         "inputs.publish_tag != '' || inputs.confirm != ''")
        self.assertLess(names.index("Check the request to publish"), names.index("Build the images"))

    def test_the_ci_gate_allows_the_job_to_be_skipped_on_a_pull_request(self):
        policy = json.loads((ROOT / ".github/ci-gate-policy.json").read_text(encoding="utf-8"))
        self.assertIn(("minio-upgrade-drill.yml", self.jobs["publish"]["name"]),
                      {(skip["workflow"], skip["job"]) for skip in policy["allowed_skips"]})

    def test_the_publish_job_does_not_build(self):
        script = "\n".join(step.get("run", "") for step in self.jobs["publish"]["steps"])
        self.assertIn("publish_minio_images.py publish", script)
        self.assertNotRegex(script, r"\bbuild\b|docker push")

    def test_a_publication_is_never_cancelled_by_another_run(self):
        self.assertEqual(self.workflow["concurrency"]["cancel-in-progress"], "${{ github.event_name == 'pull_request' }}")


class PinStep(unittest.TestCase):
    """The commands of runbook section 2, run on a copy of the files that name the images."""

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.tree = Path(folder.name)
        names = subprocess.run(["git", "grep", "-lE", r"parkio/(minio|mc)(-server|-client)?@sha256:"], cwd=ROOT,
                               capture_output=True, text=True, check=True).stdout.splitlines()
        for name in names:
            (self.tree / name).parent.mkdir(parents=True, exist_ok=True)
            (self.tree / name).write_bytes((ROOT / name).read_bytes().replace(b"\r\n", b"\n"))
        self.bash("git init -q . && git -c core.autocrlf=false add -A")
        self.compose = self.tree / "docker/docker-compose.yml"
        self.guard = self.tree / "scripts/ci/assert-minio-image-pins.sh"

    def bash(self, script: str) -> str:
        done = subprocess.run([shutil.which("bash"), "-euo", "pipefail", "-c", script], cwd=self.tree,
                              capture_output=True, text=True)
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        return done.stdout

    def move(self, server: str, client: str) -> None:
        runbook = (ROOT / "docs/operations/minio-upgrade-runbook.md").read_text(encoding="utf-8")
        section = runbook.split("## 2. Move the pins")[1].split("## 3.")[0]
        block = re.search(r"```bash\n(.*?)```", section, re.S).group(1)
        block = block.replace("<server digest, without sha256:>", server).replace("<client digest, without sha256:>", client)
        self.assertNotIn("<", block)
        self.assertNotIn("!$", runbook)  # an interactive bash replaces it by the last word of the command before
        self.bash(block.replace("./scripts/ci/assert", "bash scripts/ci/assert"))  # ends with the check
        text = self.compose.read_text(encoding="utf-8")
        self.assertIn(f"parkio/minio-server@sha256:{server}", text)
        self.assertIn(f"parkio/minio-client@sha256:{client}", text)

    def files_with(self, pattern: str) -> set[str]:
        return set(self.bash(f"git grep -lE '{pattern}' -- . ':!agent-tools' || true").split())

    def test_it_moves_every_pin_and_works_again_for_the_next_version(self):
        self.bash("bash scripts/ci/assert-minio-image-pins.sh")
        present = "|".join(re.findall(r"parkio/(?:minio|mc)[a-z-]*@sha256:([0-9a-f]{64})", self.compose.read_text(encoding="utf-8")))
        self.move("7" * 64, "8" * 64)
        # Only the records, the drill and the check itself may still name the images from before.
        self.assertLessEqual(self.files_with(present), {
            "docs/operations/minio-ghcr-amd64.md", "scripts/ci/assert-minio-image-pins.sh", "scripts/ci/minio-upgrade-drill.sh"})
        self.move("5" * 64, "6" * 64)
        self.assertEqual(self.files_with("7{64}|8{64}"), set())

    def test_the_check_accepts_only_a_whole_pair(self):
        self.move("7" * 64, "8" * 64)
        invite = self.tree / "docker/.env.invite-production.example"
        guard, compose, example = (path.read_text(encoding="utf-8") for path in (self.guard, self.compose, invite))
        september = re.search(r"^EXPECTED_SERVER='(.*)'$", guard, re.M).group(1)
        for path, text in ((self.compose, compose.replace("7" * 64, "9" * 64)),
                           (self.compose, compose.replace("parkio/minio-client@", "parkio/mc@")),
                           (self.compose, compose + f"# {september}\n"),
                           (invite, re.sub("^MINIO_IMAGE=.*\n", "", example, flags=re.M)),
                           (invite, re.sub("^MINIO_MC_IMAGE=.*\n", "", example, flags=re.M)),
                           (self.guard, guard.replace("8" * 64, "")), (self.guard, guard.replace("7" * 64, ""))):
            self.compose.write_text(compose, encoding="utf-8", newline="\n")
            self.guard.write_text(guard, encoding="utf-8", newline="\n")
            invite.write_text(example, encoding="utf-8", newline="\n")
            self.bash("bash scripts/ci/assert-minio-image-pins.sh")
            path.write_text(text, encoding="utf-8", newline="\n")
            with self.subTest(path=path.name), self.assertRaises(AssertionError):
                self.bash("bash scripts/ci/assert-minio-image-pins.sh")

    def test_the_drill_finds_the_pins_of_the_tests_before_and_after_the_move(self):
        steps = yaml.safe_load((ROOT / ".github/workflows/minio-upgrade-drill.yml").read_text(encoding="utf-8"))["jobs"]["drill"]["steps"]
        script = next(step["run"] for step in steps if step["name"].startswith("MinIO integration tests")).split("chmod")[0]
        pins = r"parkio/minio(-server)?@sha256:[0-9a-f]{64}"
        for moved in (False, True):
            if moved:
                self.bash("git checkout-index -fa")
                self.move("7" * 64, "8" * 64)
            self.bash("MINIO_NEW_IMAGE=parkio-minio:candidate\n" + script)
            self.assertEqual({name for name in self.files_with(pins) if name.startswith("services/")}, set())


if __name__ == "__main__":
    unittest.main()
