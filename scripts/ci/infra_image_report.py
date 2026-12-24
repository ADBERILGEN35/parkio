#!/usr/bin/env python3
"""Weekly report: how old the pinned infrastructure images are, and which known findings have a fix.

These images are pinned by digest and change only in a pull request of their own (.github/dependabot.yml, O8), so nothing else
says that one is old. Security CI scans the images that this repository builds for the services and the web app; this report
reads the others from production's Compose model. That is what the pins name, not what the host runs: a container keeps its old
image until it is made again there.

  infra_image_report.py images MODEL.json
      Prints "<name> <image>" for every image to scan, the newest one of the proxy's line included.
  infra_image_report.py report MODEL.json --scans FOLDER --out FILE [--strict]
      Writes the report from one Trivy JSON result per image, FOLDER/<name>.json. A finding never fails it. An image without a
      complete scan does, and its row says "not read", because 0 must mean that the scanner found nothing. With --strict (every
      run but a pull request's) it also fails when the newest image of the proxy's line closes a finding of the pinned one: the
      internet reaches the proxy, and the update exists. A finding that the newest image has too is only listed, because no
      update would close it.
"""
from __future__ import annotations

import argparse
import datetime
import json
import re
import sys
from pathlib import Path

PROXY = "caddy"
NEWEST = ("proxy-newest", "caddy:2")
OWN = re.compile(r"^(.+-service|web)$")
# The scanner compares these programs with their own advisories. In every other image it judges only the packages around the
# program: it finds no version of it, or one that the advisories count differently (Prometheus 2.54.1 is 0.54.1 to them).
JUDGED = {"caddy", "danielqsj/kafka-exporter", "prom/alertmanager", "prom/blackbox-exporter", "prom/node-exporter"}
PINNED = re.compile(r"^(?P<repository>[^@\s]+)@sha256:(?P<digest>[0-9a-f]{64})$")
SEVERITIES = ("CRITICAL", "HIGH")
OLD_DAYS = 365
LISTED = 40


class Broken(Exception):
    """The model is not what this report can judge."""


def infrastructure(model: dict) -> dict[str, list[str]]:
    """{image: the services that run it}, without the images of the services and the web app."""
    services = model.get("services") or {}
    images: dict[str, list[str]] = {}
    for name, service in sorted(services.items()):
        if not OWN.match(name):
            image = service.get("image") or ""
            if not PINNED.match(image):
                raise Broken(f"{name} is not pinned by digest: {image or 'no image'}")
            images.setdefault(image, []).append(name)
    public = {name for name, service in services.items() for port in service.get("ports") or []
              if port.get("host_ip") not in ("127.0.0.1", "::1")}
    if public != {PROXY}:
        raise Broken(f"the internet reaches {sorted(public)}, and this report watches only {PROXY}")
    return images


def name_of(image: str) -> str:
    pin = PINNED.match(image)
    return f"{re.sub(r'[^a-z0-9]+', '-', pin['repository'])}-{pin['digest'][:12]}"


def load(path: Path) -> dict:
    """The scan in a file; a file that was cut off holds none."""
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except ValueError:
        return {}


def read(scan: dict, image: str) -> dict | None:
    """Built, system and fixable findings {(id, package): finding} of one Trivy result; None without a complete scan of the image."""
    if scan.get("ArtifactName") != image or not scan.get("Results"):
        return None
    metadata = scan["Metadata"]
    system = metadata.get("OS") or {}
    config = metadata["ImageConfig"]
    findings = {(finding["VulnerabilityID"], finding["PkgName"]): finding
                for result in scan["Results"] for finding in result.get("Vulnerabilities") or []
                if finding.get("FixedVersion") and finding["Severity"] in SEVERITIES}
    return {"built": datetime.date.fromisoformat(config["created"][:10]), "findings": findings,
            "system": f"{system.get('Family', 'none')} {system.get('Name', '')}".strip(), "unsupported": bool(system.get("EOSL"))}


def count(row: dict, severity: str) -> int:
    return sum(finding["Severity"] == severity for finding in row["findings"].values())


def details(row: dict) -> list[str]:
    order = sorted(row["findings"].values(), key=lambda f: (SEVERITIES.index(f["Severity"]), f["PkgName"], f["VulnerabilityID"]))
    lines = [f"- {f['Severity']} {f['VulnerabilityID']}: `{f['PkgName']}` {f['InstalledVersion']}, fixed in {f['FixedVersion']}"
             for f in order[:LISTED]]
    if len(order) > LISTED:
        lines.append(f"- and {len(order) - LISTED} more, in the artifact of this run")
    return ["<details><summary>" + f"{row['title']}: {len(order)}" + "</summary>", "", *lines, "", "</details>", ""]


def report(images: dict[str, list[str]], scans: dict[str, dict], today: datetime.date) -> tuple[str, list[str], list[str], str]:
    """(the report, the images without a complete scan, the old images, why the proxy needs an update or "")."""
    rows = []
    for image, services in images.items():
        repository = PINNED.match(image)["repository"]
        shown = services if len(services) < 4 else [services[0], f"{len(services) - 1} more"]
        row = read(scans.get(name_of(image)) or {}, image) or {"built": None, "findings": {}}
        row.update(title=f"{repository} ({', '.join(shown)})", repository=repository, proxy=PROXY in services,
                   age=(today - row["built"]).days if row["built"] else None)
        rows.append(row)
    rows.sort(key=lambda row: (not row["proxy"], -count(row, "CRITICAL"), -count(row, "HIGH"), row["title"]))
    old = [f"{row['title']}: {row['age']} days" + (", system out of support" if row["unsupported"] else "")
           for row in rows if row["built"] and (row["age"] > OLD_DAYS or row["unsupported"])]
    newest = read(scans.get(NEWEST[0]) or {}, NEWEST[1])
    unread = [row["title"] for row in rows if not row["built"]] + ([] if newest else [NEWEST[1]])
    behind, proxy = "", f"not compared with {NEWEST[1]}, because one of the two images was not read"
    if newest and rows[0]["built"]:
        proxy = f"{NEWEST[1]} ({newest['built']}) closes nothing that the pinned image has"
        closed = sorted(rows[0]["findings"].keys() - newest["findings"].keys())
        if closed:
            behind = proxy = (
                f"{len(closed)} fixable HIGH or CRITICAL findings of the pinned proxy ({rows[0]['built']}) are closed in {NEWEST[1]} "
                f"({newest['built']}), for example {', '.join(sorted({name for name, _ in closed})[:5])}")

    lines = ["## Pinned infrastructure images", "",
             f"Read on {today} from the pins on this branch, not from the host: a container keeps its old image until it is made again there.",
             "", f"{len(rows)} images. {len(old)} of them are older than a year or run on a system that is out of support."
             + (f" **Not read, so this report is incomplete: {', '.join(unread)}.**" if unread else ""),
             "", f"The proxy: {proxy}.",
             "", "The scanner does not judge these programs themselves, only the packages around them, so read their release notes: "
             f"{', '.join(sorted({row['repository'] for row in rows} - JUDGED))}.",
             "", "| Image | Built | Days | System | Critical with a fix | High with a fix |", "|---|---|---|---|---|---|"]
    for row in rows:
        if not row["built"]:
            lines.append(f"| {row['title']} | **not read** | ? | ? | ? | ? |")
            continue
        system = row["system"] + (" (out of support)" if row["unsupported"] else "")
        days = f"**{row['age']}**" if row["age"] > OLD_DAYS else str(row["age"])
        lines.append(f"| {row['title']} | {row['built']} | {days} | {system} | {count(row, 'CRITICAL')} | {count(row, 'HIGH')} |")
    lines += ["", "How to update one: docs/operations/infrastructure-images.md", ""]
    for row in rows:
        if row["findings"]:
            lines += details(row)
    return "\n".join(lines), unread, old, behind


def main(arguments: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("images").add_argument("model", type=Path)
    make = commands.add_parser("report")
    make.add_argument("model", type=Path)
    make.add_argument("--scans", type=Path, required=True)
    make.add_argument("--out", type=Path, required=True)
    make.add_argument("--strict", action="store_true")
    options = parser.parse_args(arguments)
    try:
        images = infrastructure(json.loads(options.model.read_text(encoding="utf-8")))
        if options.command == "images":
            print("\n".join(f"{name} {image}" for name, image in [(name_of(image), image) for image in images] + [NEWEST]))
            return 0
    except Broken as problem:
        print(f"::error title=Infrastructure images::{problem}", file=sys.stderr)
        return 2
    scans = {path.stem: load(path) for path in options.scans.glob("*.json")}
    text, unread, old, behind = report(images, scans, datetime.datetime.now(datetime.timezone.utc).date())
    options.out.write_text(text, encoding="utf-8")
    if unread:
        print(f"::error title=Infrastructure images::not read, so this report is incomplete: {', '.join(unread)}")
    if old:
        print(f"::warning title=Old infrastructure images::{'; '.join(old)}")
    if behind:
        print(f"::{'error' if options.strict else 'warning'} title=The proxy needs an update::{behind}. "
              "docs/operations/edge-proxy-upgrade.md has the steps.")
    return 2 if unread else 1 if behind and options.strict else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
