#!/usr/bin/env python3
"""Publish the MinIO images that one run of minio-upgrade-drill.yml has built, scanned and drilled.

  request        refuse a run that may not publish, before anything is built
  export DIR     save the two images, if they are still the ones that were built
  publish DIR    load them on another runner, push them, and read them back from the registry

Nothing here builds. A tag that already names another image is never moved: an image is recognised by
its id, which is the digest of its config in the registry. That needs Docker's overlay2 store (ubuntu-24.04).
The packages are the workflow's own: `parkio/minio` and `parkio/mc` hold the September 2024 images and are
read-only for GitHub Actions. They have to stay private, which the last check after a push makes sure of.
docs/operations/minio-upgrade-runbook.md, section 1.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import subprocess
import sys
import urllib.error
import urllib.request
from pathlib import Path

REGISTRY = "ghcr.io/adberilgen35/parkio"
# Package: the variables with the local name and with the id of the image that was built.
IMAGES = {"minio-server": ("MINIO_NEW_IMAGE", "BUILT_SERVER_ID"), "minio-client": ("MINIO_NEW_MC_IMAGE", "BUILT_CLIENT_ID")}
PLATFORM = "linux/amd64"


class Refused(Exception):
    pass


def run(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(args, capture_output=True, text=True)


def output(*args: str) -> str:
    done = run(*args)
    if done.returncode != 0:
        raise Refused(f"{' '.join(args[:4])} failed: {done.stderr.strip()}")
    return done.stdout.strip()


def check_request(env: dict[str, str]) -> None:
    sha = env.get("GITHUB_SHA", "")
    problems = []
    if env.get("GITHUB_EVENT_NAME") != "workflow_dispatch" or env.get("GITHUB_REF") != "refs/heads/api":
        problems.append("only a workflow_dispatch on api may publish")
    if not re.fullmatch(r"[0-9a-f]{40}", sha) or env.get("APPROVED_SHA") != sha:
        problems.append(f"PARKIO_MINIO_PUBLISH_APPROVED_SHA is not this run's commit {sha}")
    if env.get("CONFIRM") != f"PUBLISH MINIO {sha[:12]}":
        problems.append(f"confirm must read 'PUBLISH MINIO {sha[:12]}'")
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}(-\d+)?", env.get("PUBLISH_TAG", "")):
        problems.append("publish_tag must be a date such as 2026-12-21, or 2026-12-21-2 for a second build")
    if problems:
        raise Refused("; ".join(problems))


def identify(reference: str) -> str:
    """The image id, after checking the store and the platform."""
    if output("docker", "info", "--format", "{{.Driver}}") != "overlay2":
        raise Refused("this Docker does not use the overlay2 store, so an image id is not its config digest")
    image_id, platform = output(
        "docker", "image", "inspect", "-f", "{{.Id}} {{.Os}}/{{.Architecture}}", reference).split()
    if platform != PLATFORM:
        raise Refused(f"{reference} is for {platform}, not {PLATFORM}")
    return image_id


def sha256(path: Path) -> str:
    with path.open("rb") as archive:
        return hashlib.file_digest(archive, "sha256").hexdigest()


def export(folder: Path, env: dict[str, str]) -> None:
    built = {}
    for name, (variable, built_id) in IMAGES.items():
        image_id = identify(env[variable])
        if image_id != env[built_id]:
            raise Refused(f"{env[variable]} is no longer the image this run built and scanned")
        built[name] = image_id
    folder.mkdir(parents=True)
    record = {}
    for name, (variable, _) in IMAGES.items():
        archive = folder / f"{name}.tar"
        output("docker", "save", "-o", str(archive), env[variable])
        record[name] = {"image_id": built[name], "reference": env[variable], "sha256": sha256(archive)}
    (folder / "images.json").write_text(json.dumps(record, indent=2) + "\n", encoding="utf-8")


def published_digest(reference: str, image_id: str) -> str | None:
    """The digest of `reference` in the registry if it is this image, None if there is no such tag."""
    done = run("docker", "buildx", "imagetools", "inspect", reference, "--raw")
    if done.returncode != 0:
        problem = done.stderr.strip()
        # GHCR may answer 403 for a package that does not exist yet. Without a login it answers 403 only for such
        # a package (401 for a private one), so a passing 403 on an existing tag is not taken for a missing one.
        if problem.endswith(f"{reference}: not found") or (
                problem.endswith("403 Forbidden") and anonymous_answer(reference.split("/")[-1].split(":")[0]) == 403):
            return None
        raise Refused(f"could not read {reference}: {done.stderr.strip()}")
    manifest = json.loads(done.stdout)
    if (manifest.get("config") or {}).get("digest") != image_id:  # an index has no config
        raise Refused(f"{reference} already names another image; it is not overwritten, choose another tag")
    return output("docker", "buildx", "imagetools", "inspect", reference, "--format", "{{.Manifest.Digest}}")


def anonymous_answer(name: str) -> int:
    """What GHCR answers to someone without a login who asks to pull `name`."""
    package = f"{REGISTRY}/{name}".removeprefix("ghcr.io/")
    try:
        with urllib.request.urlopen(f"https://ghcr.io/token?service=ghcr.io&scope=repository:{package}:pull", timeout=30) as reply:
            return reply.status
    except urllib.error.HTTPError as error:
        return error.code
    except OSError as error:
        raise Refused(f"could not ask GHCR whether parkio/{name} is private: {error}") from error


def publish(folder: Path, target: Path, env: dict[str, str]) -> None:
    images = json.loads((folder / "images.json").read_text(encoding="utf-8"))
    if set(images) != set(IMAGES):
        raise Refused(f"the artifact names {sorted(images)}")
    for name, image in images.items():
        archive = folder / f"{name}.tar"
        if sha256(archive) != image["sha256"]:
            raise Refused(f"{archive.name} is not the file the drill job saved")
        output("docker", "load", "-i", str(archive))
        if identify(image["reference"]) != image["image_id"]:
            raise Refused(f"{name}: the loaded image is not the one the drill job saved")
    # Both tags are read before the first push, so a refusal leaves the registry as it was.
    tags = {name: f"{REGISTRY}/{name}:{env['PUBLISH_TAG']}" for name in images}
    digests = {name: published_digest(tags[name], images[name]["image_id"]) for name in images}
    record = {"schema": "parkio.minio-publish/v1", "source_sha": env["GITHUB_SHA"], "run_id": env["GITHUB_RUN_ID"],
              "platform": PLATFORM, "images": {}}
    for name, image in images.items():
        if digests[name] is None:
            output("docker", "tag", image["reference"], tags[name])
            pushed = re.search(r"digest: (sha256:[0-9a-f]{64})", output("docker", "push", tags[name]))
            digests[name] = published_digest(tags[name], image["image_id"])
            if not pushed or digests[name] != pushed.group(1):
                raise Refused(f"{tags[name]} is {digests[name]} in the registry, which is not what was pushed")
        record["images"][name] = {"image_id": image["image_id"], "tag": tags[name], "digest": digests[name],
                                  "pin": f"{REGISTRY}/{name}@{digests[name]}"}
        print(f"{name}: {record['images'][name]['pin']}")
        answer = anonymous_answer(name)
        if answer == 200:
            raise Refused(f"parkio/{name} is public, and GitHub cannot make it private again; do not re-run this job, "
                          "see section 1 of docs/operations/minio-upgrade-runbook.md")
        if answer not in (401, 403):
            raise Refused(f"parkio/{name} is not shown to be private (GHCR answers {answer} without a login); re-run this job")
    target.mkdir(parents=True)
    (target / "minio-images.json").write_text(json.dumps(record, indent=2) + "\n", encoding="utf-8")
    lines = [f"# MinIO images `{env['PUBLISH_TAG']}`, {PLATFORM}, built from `{env['GITHUB_SHA']}`", "",
             "| Image | Pin | Image id |", "|---|---|---|"]
    lines += [f"| {name} | `{image['pin']}` | `{image['image_id']}` |" for name, image in record["images"].items()]
    (target / "SUMMARY.md").write_text("\n".join(lines) + "\n", encoding="utf-8")


def main(argv: list[str]) -> int:
    env = dict(os.environ)
    try:
        match argv:
            case ["request"]:
                check_request(env)
            case ["export", folder]:
                export(Path(folder), env)
            case ["publish", folder, target]:
                check_request(env)
                publish(Path(folder), Path(target), env)
            case _:
                raise Refused("usage: publish_minio_images.py request | export DIR | publish DIR RECORD_DIR")
    except Refused as refusal:
        print(f"::error::{refusal}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
