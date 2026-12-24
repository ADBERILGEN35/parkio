#!/usr/bin/env python3
"""Unit tests for scripts/ci/check_public_host_details.py (G-05, #487). Fixtures use documentation addresses."""
from __future__ import annotations

import codecs
import contextlib
import io
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import check_public_host_details as check  # noqa: E402


def reasons(line: str) -> list[str]:
    return [problem.split(": ", 1)[1] for problem in check.problems_in("f.md", line)]


class Refused(unittest.TestCase):
    def test_a_login_at_a_raw_address(self):
        self.assertIn("login at a raw IP address", reasons("Probed as `deploy@203.0.113.7`."))

    def test_a_login_at_a_parkio_host_name(self):
        for line in ("Probed as `operator@api.parkio.dev` on the host.", "as ops@Staging.Parkio.Dev",
                     "Collected as deploy@parkio-civo-prod."):
            self.assertIn("login at a Parkio host name", reasons(line), line)

    def test_user_at_host_in_an_ssh_line(self):
        for line in ("ssh -L 3000:localhost:3000 user@vps", "SSH to admin@build-box failed",
                     "scp backup.tgz ops@files.example.org:/srv", "rsync -a ./x deploy@mirror:/y"):
            self.assertIn("user@host in an ssh/scp/sftp/rsync line", reasons(line), line)

    def test_an_ssh_user_named_outright(self):
        for line in ("Collected over SSH as `deploy` with read-only commands only.", "SSH_USER=deploy"):
            self.assertIn("SSH user named", reasons(line), line)

    def test_an_address_of_a_personal_machine(self):
        for line in ("| Developer machine | `198.51.100.23` (TR residential) |", "my laptop at 203.0.113.9"):
            self.assertIn("IP address of a personal or residential machine", reasons(line), line)

    def test_an_address_next_to_ssh_access_or_the_production_host(self):
        for line in ("The VM (203.0.113.40) accepts SSH on port 22.", "Expected host: `parkio-civo-prod` / `198.51.100.4`"):
            self.assertIn("IP address next to SSH access or the production host", reasons(line), line)


class SentenceEnd(unittest.TestCase):
    def test_an_address_ending_a_sentence_is_still_seen(self):
        self.assertIn("IP address of a personal or residential machine",
                      reasons("My laptop's residential IP is 198.51.100.23."))
        self.assertIn("login at a raw IP address", reasons("Probed as deploy@203.0.113.7."))
        self.assertIn("IP address next to SSH access or the production host",
                      reasons("The VM accepts SSH on 203.0.113.40."))

    def test_longer_version_strings_are_still_not_addresses(self):
        for line in ("ssh 1.2.3.4.5 installed", "busybox@1.37.0.8.10-r1 on my laptop"):
            self.assertEqual(reasons(line), [], line)


class Allowed(unittest.TestCase):
    def test_mail_addresses_placeholders_and_roles(self):
        for line in ("Auth sends from `verify@parkio.dev`.", "./scripts/bootstrap-super-admin.sh admin@example.com",
                     "ssh -L 9090:localhost:9090 <user>@<host>", "SSH to the production host (owner access) works.",
                     "Probed on the production host `parkio-civo-prod` (owner access).",
                     "SSH_USER=(owner access, not recorded)", "Collected over SSH as the owner with read-only commands."):
            self.assertEqual(reasons(line), [], line)

    def test_local_addresses_identify_no_one(self):
        for line in ("Open Grafana (`http://127.0.0.1:3000` via SSH tunnel on the VPS).",
                     "Android emulator `http://10.0.2.2:8080/api/v1` on my laptop",
                     "ssh tunnel to 192.168.1.20 and 172.16.0.5", "root@127.0.0.1 inside the container"):
            self.assertEqual(reasons(line), [], line)

    def test_addresses_without_a_personal_or_access_context(self):
        for line in ("dig +short A api.parkio.dev @8.8.8.8", "| Hosted-beta host | `203.0.113.50` | none |",
                     '"PURL": "pkg:apk/alpine/busybox@1.37.0.8.10-r1?arch=x86_64"', "version 1.2.3.4 shipped"):
            self.assertEqual(reasons(line), [], line)


# Put together here, because the check reads this file too.
AT_GMAIL = "@" + "gmail.com"


class Mailboxes(unittest.TestCase):
    REASON = "mailbox at a private mail provider"

    def test_a_mailbox_at_a_private_provider(self):
        for provider in ("gmail.com", "googlemail.com", "outlook.com", "outlook.com.tr", "hotmail.com", "hotmail.co.uk",
                         "live.com", "msn.com", "icloud.com", "me.com", "yahoo.com", "yahoo.com.tr", "yandex.com.tr",
                         "proton.me", "protonmail.com", "gmx.de", "aol.com", "mynet.com"):
            for line in (f"### 1) TR - some.body+tag@{provider}", f"mailto:Some.Body%40{provider.upper()}?subject=x"):
                self.assertEqual(reasons(line), [self.REASON], line)

    def test_other_mail_addresses_pass(self):
        for line in ("verify@parkio.dev", "admin@example.com", "driver@mail.example.org", "ops@notgmail.com",
                     "team@gmail.community", "<INBOX_TR>", "https://live.com/x", "npm i @live/me.com"):
            self.assertEqual(reasons(line), [], line)

    def test_only_the_named_made_up_addresses_pass(self):
        self.assertEqual(reasons(f'email_allowed "user{AT_GMAIL}" "ATTACKER{AT_GMAIL.upper()}"'), [])
        self.assertEqual(reasons(f"user{AT_GMAIL} and some.body{AT_GMAIL}"), [self.REASON])
        self.assertEqual(reasons(f"the.user{AT_GMAIL}"), [self.REASON])

    def test_published_authorship_of_other_software_passes(self):
        for line in (f'          "Maintainer": "Some Body \\u003csome.body{AT_GMAIL}\\u003e",',
                     f"+ * Copyright (c) 2017, Some Body <some.body{AT_GMAIL}>"):
            self.assertEqual(reasons(line), [], line)
        self.assertEqual(reasons(f"The maintainer is some.body{AT_GMAIL}"), [self.REASON])

    def test_the_whole_repository_is_searched_for_mailboxes_and_only_the_docs_for_the_rest(self):
        with tempfile.TemporaryDirectory() as root:
            for folder in ("docs", "services"):
                Path(root, folder).mkdir()
                Path(root, folder, "a.md").write_text(f"deploy@203.0.113.7\nsome.body{AT_GMAIL}\n", encoding="utf-8")
            subprocess.run(["git", "init", "-q", root], check=True)
            subprocess.run(["git", "-C", root, "add", "docs", "services"], check=True, capture_output=True)
            output = io.StringIO()
            with mock.patch.object(check, "ROOT", Path(root)), contextlib.redirect_stdout(output):
                self.assertEqual(check.main([]), 1)
        found = [line.strip() for line in output.getvalue().splitlines()[1:]]
        self.assertEqual(found, ["docs/a.md:1: login at a raw IP address", f"docs/a.md:2: {self.REASON}",
                                 f"services/a.md:2: {self.REASON}"])
        self.assertNotIn("some.body", output.getvalue())


class HomeFolders(unittest.TestCase):
    REASON = "home folder of a named person or login"

    def test_the_folder_of_a_person_or_a_login(self):
        for who in ("jane", "Jane.Doe", "deploy"):
            for line in (rf"cd C:\Users\{who}\Documents\parkio", rf'"path": "C:\\Users\\{who}\\x"', f"cd /c/Users/{who}/parkio",
                         f"/mnt/d/Users/{who}", f"open /Users/{who}/parkio", f"DOCKER_CONFIG=/home/{who}/.docker", f"`/home/{who}`"):
                self.assertEqual(reasons(line), [self.REASON], line)

    def test_placeholders_build_machines_and_routes_pass(self):
        for line in (r"C:\Users\<name>\parkio", r"<home>\Documents", "DOCKER_CONFIG=/home/<account>/.docker", "/home/runner/work",
                     r"%USERPROFILE%\.gradle", "/users/me/stats", "GET /api/v1/users/42", "/home/${USER}/x", "docs/home/start.md"):
            self.assertEqual(reasons(line), [], line)


class CloudAccounts(unittest.TestCase):
    REASON = "id of a cloud account"
    ID = "-".join(("3f2a9c1e", "7b64", "4d0f", "9a58", "c0d1e2f3a4b5"))

    def test_the_id_of_a_subscription_a_tenant_or_a_billing_account(self):
        for line in (f"| Subscription ID | `{self.ID}` |", f"/subscriptions/{self.ID}/resourceGroups/x", f"tenantId={self.ID}",
                     f"AZURE_TENANT_ID: {self.ID.upper()}", "billing account " + "-".join(("01A2B3", "C4D5E6", "F7A8B9"))):
            self.assertEqual(reasons(line), [self.REASON], line)

    def test_made_up_ids_and_ids_of_other_things_pass(self):
        for line in ("/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/x",
                     f"subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '{self.ID}')",
                     f'{{"eventId":"{self.ID}","eventType":"waitlist.subscription_confirmed"}}', f"request {self.ID}",
                     "billingAccounts/ABCDEF-123456-7890AB"):
            self.assertEqual(reasons(line), [], line)


class Report(unittest.TestCase):
    def test_the_report_names_file_and_line_but_not_the_value(self):
        with tempfile.TemporaryDirectory() as root:
            path = Path(root, "notes.md")
            path.write_text("ok\nProbed as `deploy@203.0.113.7`.\n", encoding="utf-8")
            output = io.StringIO()
            with contextlib.redirect_stdout(output):
                self.assertEqual(check.main([str(path)]), 1)
            self.assertIn("notes.md:2: login at a raw IP address", output.getvalue())
            self.assertNotIn("203.0.113.7", output.getvalue())
            self.assertNotIn("deploy@", output.getvalue())

    def test_utf16_and_8bit_text_are_scanned(self):
        line = "Probed as deploy@203.0.113.7.\r\n"
        with tempfile.TemporaryDirectory() as root:
            for name, data in (("bom.txt", codecs.BOM_UTF16_LE + line.encode("utf-16-le")),
                               ("no-bom.txt", line.encode("utf-16-le")),
                               ("cp1254.md", ("Şirket notu: " + line).encode("cp1254"))):
                path = Path(root, name)
                path.write_bytes(data)
                with contextlib.redirect_stdout(io.StringIO()):
                    self.assertEqual(check.main([str(path)]), 1, name)

    def test_utf16_text_under_docs_is_refused(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder).resolve()
            data = {"docs/bom.md": codecs.BOM_UTF16_LE + "Plan\n".encode("utf-16-le"),
                    "docs/no-bom.md": "Plan\n".encode("utf-16-le"),
                    "docs/utf-8.md": "Plan: İzmir\n".encode("utf-8"),
                    "docs/picture.png": b"\x89PNG\0\1\2\3\4",
                    "agent-tools/evidence.txt": codecs.BOM_UTF16_LE + "Plan\n".encode("utf-16-le")}
            for name, content in data.items():
                (root / name).parent.mkdir(exist_ok=True)
                (root / name).write_bytes(content)
            output = io.StringIO()
            with mock.patch.object(check, "ROOT", root), contextlib.redirect_stdout(output):
                self.assertEqual(check.main([str(root / name) for name in data]), 1)
        refused = [line.strip() for line in output.getvalue().splitlines() if "UTF-16" in line]
        self.assertEqual(refused, ["docs/bom.md: UTF-16 text, save it as UTF-8",
                                   "docs/no-bom.md: UTF-16 text, save it as UTF-8"])

    def test_binary_files_are_skipped(self):
        with tempfile.TemporaryDirectory() as root:
            path = Path(root, "blob.bin")
            path.write_bytes(b"\0deploy@203.0.113.7")
            with contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(check.main([str(path)]), 0)


class Repository(unittest.TestCase):
    def test_the_tracked_files_pass(self):
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(check.main([]), 0)


if __name__ == "__main__":
    unittest.main()
