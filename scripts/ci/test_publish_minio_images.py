#!/usr/bin/env python3
"""The MinIO publication: its script against a made-up Docker and registry, and the gates of its job."""
from __future__ import annotations

import json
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
       "BUILT_MINIO_ID": SERVER, "BUILT_MC_ID": MC}
TAGS = {name: f"ghcr.io/adberilgen35/parkio/{name}:2026-12-21" for name in ("minio", "mc")}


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
        patch = mock.patch.object(publication, "run", self.docker)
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
        self.assertEqual(self.docker.pushed, [TAGS["minio"], TAGS["mc"]])
        self.assertEqual((record["source_sha"], record["run_id"], record["platform"]), (SHA, "7", "linux/amd64"))
        self.assertEqual(record["images"]["mc"], {
            "image_id": MC, "tag": TAGS["mc"], "digest": digest_of(MC),
            "pin": f"ghcr.io/adberilgen35/parkio/mc@{digest_of(MC)}"})
        self.assertIn(f"parkio/minio@{digest_of(SERVER)}", (self.record / "SUMMARY.md").read_text(encoding="utf-8"))

    def test_an_image_replaced_after_the_scan_is_not_saved(self):
        self.docker.images["parkio-mc:candidate"] = OTHER
        self.assert_refused(lambda: publication.export(self.saved, ENV), "no longer the image")
        self.assertFalse(self.saved.exists())

    def test_a_tag_of_another_image_stops_the_job_before_the_first_push(self):
        publication.export(self.saved, ENV)
        self.docker.registry[TAGS["mc"]] = OTHER
        self.assert_refused(self.publish, "already names another image")
        self.assertEqual(self.docker.pushed, [])

    def test_a_repeated_job_pushes_only_what_is_missing(self):
        publication.export(self.saved, ENV)
        self.docker.registry[TAGS["minio"]] = SERVER
        self.assertEqual(self.publish()["images"]["minio"]["digest"], digest_of(SERVER))
        self.assertEqual(self.docker.pushed, [TAGS["mc"]])

    def test_an_unreadable_registry_is_not_taken_for_a_missing_tag(self):
        publication.export(self.saved, ENV)
        for self.docker.failure in ("ERROR: 403 Forbidden", "ERROR: dial tcp: lookup ghcr.io: host not found"):
            self.assert_refused(self.publish, "could not read")
        self.assertEqual(self.docker.pushed, [])

    def test_a_changed_archive_is_not_loaded(self):
        publication.export(self.saved, ENV)
        (self.saved / "minio.tar").write_text(f"parkio-minio:candidate {OTHER}", encoding="utf-8")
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

    def test_another_store_or_platform_is_refused(self):
        for name, value in (("driver", "overlayfs"), ("platform", "linux/arm64")):
            with self.subTest(name), mock.patch.object(self.docker, name, value):
                self.assert_refused(lambda: publication.export(self.saved, ENV), "overlay2|arm64")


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

    def test_the_publish_job_does_not_build(self):
        script = "\n".join(step.get("run", "") for step in self.jobs["publish"]["steps"])
        self.assertIn("publish_minio_images.py publish", script)
        self.assertNotRegex(script, r"\bbuild\b|docker push")

    def test_a_publication_is_never_cancelled_by_another_run(self):
        self.assertEqual(self.workflow["concurrency"]["cancel-in-progress"], "${{ github.event_name == 'pull_request' }}")


if __name__ == "__main__":
    unittest.main()
