#!/usr/bin/env python3
"""Operator scripts that nobody runs in CI: what they call, and that no secret ends up in a process list.

`docker` and `curl` are stand-ins that write down their arguments and their input.
"""
import os
import re
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
# shutil.which: on Windows a bare "bash" starts WSL's, not the one of the PATH.
BASH = shutil.which("bash")
WEBHOOK = "https://hooks.slack.com/services/T000/B000/example"
AUTH_ENV = {"PARKIO_GATEWAY_INTERNAL_SECRET": "example-gateway", "PARKIO_ADMIN_BOOTSTRAP_TOKEN": "example-bootstrap",
            "PARKIO_REGISTRATION_INVITE_OPERATOR_TOKEN": "example-invite", "PARKIO_INVITE_UI_LANG": "tr"}


class OperatorScriptsTest(unittest.TestCase):

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)
        (self.folder / "bin").mkdir()

    def stand_in(self, name, body):
        path = self.folder / "bin" / name
        path.write_text("#!/usr/bin/env bash\n" + body, encoding="utf-8", newline="\n")
        path.chmod(0o755)

    def run_script(self, script, *args, **env):
        base = {k: v for k, v in os.environ.items() if not k.startswith("PARKIO_") and k != "AUTH_SERVICE_URL"}
        base.update(env, STAND_INS=(self.folder / "bin").as_posix(), LOG=(self.folder / "log").as_posix(),
                    MSYS_NO_PATHCONV="1")
        inner = 'if command -v cygpath >/dev/null; then STAND_INS="$(cygpath -u "$STAND_INS")"; fi; ' \
                'PATH="$STAND_INS:$PATH"; exec bash "$@"'
        run = subprocess.run([BASH, "-c", inner, "_", str(script), *args], cwd=ROOT, env=base,
                             capture_output=True, text=True, encoding="utf-8", stdin=subprocess.DEVNULL)
        log = self.folder / "log"
        return run, log.read_text(encoding="utf-8") if log.exists() else ""

    # --- the alert webhook -------------------------------------------------------------------------------

    def test_the_webhook_script_recreates_alertmanager_through_the_production_wrapper(self):
        root = self.folder / "root"
        (root / "scripts").mkdir(parents=True)
        shutil.copy(ROOT / "scripts/install-civo-alert-slack-webhook.sh", root / "scripts")
        (root / "docker").mkdir()
        (root / "scripts/parkio-prod-compose.sh").write_text(
            '#!/usr/bin/env bash\necho "wrapper env=$PARKIO_ENV_FILE $*" >> "$LOG"\n', encoding="utf-8", newline="\n")
        self.stand_in("docker", 'echo "docker $*" >> "$LOG"\n')
        python = shutil.which("python3") or shutil.which("python")
        self.stand_in("python3", f'echo "python3 $*" >> "$LOG"\nexec "{Path(python).as_posix()}" "$@"\n')
        env_file = self.folder / "env"
        env_file.write_text("A=1\nPARKIO_ALERT_SLACK_WEBHOOK_URL=\nB=2\n", encoding="utf-8", newline="\n")
        source = self.folder / "in"
        # A pasted address can arrive wrapped over two lines.
        source.write_text(WEBHOOK.replace("/B000", "/\nB000") + "\n", encoding="utf-8", newline="\n")

        run, log = self.run_script(root / "scripts/install-civo-alert-slack-webhook.sh", source.as_posix(),
                                   PARKIO_ENV_FILE=env_file.as_posix())
        self.assertEqual(0, run.returncode, run.stdout + run.stderr)
        self.assertIn(f"wrapper env={env_file.as_posix()} "
                      "up -d --no-build --no-deps --force-recreate alertmanager", log)
        self.assertNotIn("docker ", log, "a file list of its own")
        self.assertNotIn(WEBHOOK, log + run.stdout + run.stderr)
        self.assertEqual(["A=1", f"PARKIO_ALERT_SLACK_WEBHOOK_URL={WEBHOOK}", "B=2",
                          "PARKIO_ALERT_SLACK_CHANNEL=#parkio-alert"], env_file.read_text(encoding="utf-8").split())

    # --- requests to auth-service --------------------------------------------------------------------------

    def auth_request(self, script, *args, **env):
        answer = '{"token":"example-token","expiresAt":"2027-01-01T00:00:00Z"}'
        for name in ("docker", "curl"):
            self.stand_in(name, f'{{ echo "{name} $*"; cat; }} >> "$LOG"\necho \'{answer}\'\n')
        run, log = self.run_script(ROOT / "scripts" / script, *args, **AUTH_ENV, **env)
        self.assertEqual(0, run.returncode, run.stdout + run.stderr)
        command, _, config = log.partition("\n")
        for secret in ("example-gateway", "example-bootstrap", "example-invite"):
            self.assertNotIn(secret, command)
        self.assertIn('header = "X-Gateway-Auth: example-gateway"', config)
        return command, config

    def test_the_first_super_admin_is_requested_inside_the_container(self):
        command, config = self.auth_request("bootstrap-super-admin.sh", 'a@example.com')
        self.assertTrue(command.startswith("docker exec -i parkio-auth-service-1 curl "), command)
        self.assertIn('url = "http://localhost:8081/internal/auth/admin/bootstrap-super-admin"', config)
        self.assertIn('header = "X-Parkio-Admin-Bootstrap-Token: example-bootstrap"', config)
        self.assertIn(r'data = "{\"email\": \"a@example.com\"}"', config)

    def test_quotes_and_backslashes_reach_curl_as_they_are(self):
        command = r"""source scripts/lib/auth-internal-post.sh; curl() { cat; }
                      parkio_auth_post /x '{"a":"b\"c"}' 'X-A: a\b'"""
        run = subprocess.run([BASH, "-c", command], cwd=ROOT, env={**os.environ, "AUTH_SERVICE_URL": "http://a"},
                             capture_output=True, text=True)
        self.assertIn(r'data = "{\"a\":\"b\\\"c\"}"', run.stdout)
        self.assertIn(r'header = "X-A: a\\b"', run.stdout)

    def test_an_invitation_is_requested_inside_the_container(self):
        command, config = self.auth_request("create-registration-invite.sh")
        self.assertTrue(command.startswith("docker exec -i parkio-auth-service-1 curl "), command)
        self.assertIn('url = "http://localhost:8081/internal/auth/registration-invites"', config)
        self.assertIn('header = "X-Parkio-Registration-Invite-Operator-Token: example-invite"', config)
        self.assertIn(r'data = "{\"createdBy\": \"operator\"}"', config)

    def test_a_given_address_is_asked_from_here(self):
        for script, args in (("bootstrap-super-admin.sh", ["a@example.com"]), ("create-registration-invite.sh", [])):
            with self.subTest(script=script):
                (self.folder / "log").unlink(missing_ok=True)
                command, config = self.auth_request(script, *args, AUTH_SERVICE_URL="http://127.0.0.1:18081")
                self.assertTrue(command.startswith("curl "), command)
                self.assertIn('url = "http://127.0.0.1:18081/internal/auth/', config)

    # --- the boundary probes ---------------------------------------------------------------------------------

    def boundaries(self, code):
        (self.folder / "log").unlink(missing_ok=True)
        self.stand_in("docker", "exit 0\n")
        self.stand_in("curl", f'echo "$*" >> "$LOG"\nprintf {code}\n')
        return self.run_script(ROOT / "scripts/verify-security-boundaries.sh")

    def test_the_traversal_probes_send_the_path_as_it_is(self):
        run, log = self.boundaries("400")
        self.assertEqual(0, run.returncode, run.stdout + run.stderr)
        self.assertEqual(2, len(log.splitlines()))
        for call in log.splitlines():
            self.assertIn("--path-as-is", call)
        page = (ROOT / "docs/operations/security-boundaries.md").read_text(encoding="utf-8")
        for command in re.findall(r"^curl (?:[^\n]*\\\n)*[^\n]*$", page, re.M):
            if ".." in command:
                self.assertIn("--path-as-is", command)

    def test_a_missed_traversal_probe_fails(self):
        for code in ("401", "000"):
            with self.subTest(code=code):
                run, _ = self.boundaries(code)
                self.assertEqual(1, run.returncode, run.stdout + run.stderr)

    # --- the restore drill, which writes test rows into the databases it runs on --------------------------------

    def drill(self, compose_file, *args, **env):
        """The drill of the gateway's database, which Docker says was started with `compose_file`."""
        (self.folder / "log").unlink(missing_ok=True)
        self.stand_in("docker", f'echo "$*" >> "$LOG"\ncase "$*" in *config_files*) echo "/srv/{compose_file}" ;; esac\n'
                                '[ "$1" != exec ] || exit 1\n')
        return self.run_script(ROOT / "scripts/restore-drill.sh", "--service", "gateway", *args, **env)

    def test_the_drill_needs_the_word_that_the_stack_may_be_thrown_away(self):
        env_file = self.folder / "env"
        env_file.write_text("PARKIO_DRILL_CONFIRM=local-or-ci\n", encoding="utf-8", newline="\n")
        for args in ((), ("--env-file", env_file.as_posix())):  # not from a file that lies on the host
            with self.subTest(args=args):
                run, log = self.drill("docker-compose.yml", *args)
                self.assertEqual((2, ""), (run.returncode, log), run.stdout + run.stderr)
                self.assertIn("docs/operations/restore-drill-01-isolated-database.md", run.stderr)
        # The offsite drill hands the variables of that file on to the drill.
        run, log = self.run_script(ROOT / "scripts/restore-drill-offsite.sh", "--env-file", env_file.as_posix())
        self.assertEqual((2, ""), (run.returncode, log), run.stdout + run.stderr)
        self.assertIn("PARKIO_DRILL_CONFIRM=local-or-ci", run.stderr)

    def test_the_drill_never_writes_into_production(self):
        copy = self.folder / "copy"
        copy.mkdir()
        for args in ((), ("--from-dir", copy.as_posix())):
            with self.subTest(args=args):
                run, log = self.drill("docker-compose.azure-hosted-beta.yml", *args, PARKIO_DRILL_CONFIRM="local-or-ci")
                self.assertEqual(2, run.returncode, run.stdout + run.stderr)
                self.assertIn("parkio-postgres-gateway belongs to production", run.stderr)
                self.assertNotIn("exec", log)
        self.assertIn("docker/docker-compose.azure-hosted-beta.yml",
                      (ROOT / "docker/compose.production.files").read_text(encoding="utf-8").splitlines())

    def test_the_drill_starts_on_a_stack_that_may_be_thrown_away(self):
        run, log = self.drill("docker-compose.yml", PARKIO_DRILL_CONFIRM="local-or-ci")
        self.assertIn("exec -i parkio-postgres-gateway psql", log, run.stdout + run.stderr)

    def test_a_drill_that_breaks_off_takes_its_table_and_rows_out_again(self):
        self.stand_in("docker", 'echo "$*" >> "$LOG"\ncase "$*" in *to_regclass*) echo t ;; *"CREATE TABLE"*) exit 1 ;; esac\n')
        run, log = self.run_script(ROOT / "scripts/restore-drill.sh", "--service", "gateway",
                                   PARKIO_DRILL_CONFIRM="local-or-ci")
        self.assertEqual(1, run.returncode, run.stdout + run.stderr)
        self.assertIn("INSERT INTO waitlist_interest", log)
        last = log[log.rindex("exec -i parkio-postgres-gateway"):]
        self.assertIn("DROP TABLE IF EXISTS parkio_restore_drill;", last)
        self.assertIn("DELETE FROM waitlist_interest WHERE id = 'aaaaaaaa-", last)

    # --- the lists of the databases ------------------------------------------------------------------------------

    def test_a_list_of_the_databases_has_all_of_them(self):
        services = yaml.safe_load((ROOT / "docker/docker-compose.yml").read_text(encoding="utf-8"))["services"]
        databases = {name for name in services if name.startswith("postgres-")}
        files = subprocess.run(["git", "ls-files", ".github", "scripts"], cwd=ROOT, capture_output=True, text=True).stdout
        lists = 0
        for path in files.split():
            text = (ROOT / path).read_bytes().decode("utf-8", "replace")
            for found in re.finditer(r"postgres-auth(?:[\s\\\"',]+[\w-]+)+", text):
                named = databases & set(re.findall(r"[\w-]+", found[0]))
                if len(named) > len(databases) / 2:  # fewer: chosen on purpose
                    lists += 1
                    with self.subTest(path=path, line=text.count("\n", 0, found.start()) + 1):
                        self.assertEqual(set(), databases - named)
        self.assertGreater(lists, 10)

    # --- the clean-up of the test accounts ---------------------------------------------------------------------

    def test_the_cleanup_deletes_every_row_that_refers_to_a_spot_or_a_profile_first(self):
        script = re.sub(r"--[ \t][^\n]*", "", (ROOT / "scripts/cleanup-real-e2e.sh").read_text(encoding="utf-8"))
        for service, parent in (("parking", "parking_spots"), ("parking", "outcome_history"), ("user", "user_profiles"),
                                ("media", "media_files"), ("auth", "auth_users")):
            children = self.children(service, parent)
            for child in sorted(children):
                with self.subTest(parent=parent, child=child):
                    first, last = (re.search(rf"DELETE FROM {name}\b", script) for name in (child, parent))
                    self.assertTrue(first, f"{child} refers to {parent} and is not deleted")
                    self.assertLess(first.start(), last.start())
        # These name a spot or an account without a foreign key.
        for table in ("parking_spot_claims", "media_object_writes"):
            self.assertTrue(re.search(rf"DELETE FROM {table}\b", script), f"rows of {table} are not deleted")

    def test_the_cleanup_deletes_only_what_belongs_to_the_test_accounts(self):
        script = re.sub(r"--[ \t][^\n]*", "", (ROOT / "scripts/cleanup-real-e2e.sh").read_text(encoding="utf-8"))
        selections = self.selections_of_the_cleanup(script)
        self.assertGreater(len(selections), 25)
        self.assertEqual(len(re.findall(r"\bDELETE\s+FROM\b|\bTRUNCATE\b|\bCREATE\s+TEMP\b|\bstring_agg\b", script)),
                         len(selections))
        for what, conditions, _, ours in selections:
            with self.subTest(what=what):
                self.assertTrue(ours, f"{what} WHERE {conditions or '(nothing)'}: this takes rows of others too")
        # The same script with one selection that lost its conditions, or got wider, or was turned round.
        for what, conditions, start, _ in selections:
            for worse in ("", f"WHERE {conditions} OR TRUE", f"WHERE NOT ({conditions})"):
                with self.subTest(what=what, worse=worse):
                    broken = script[:start] + script[start:].replace(f"WHERE {conditions}", worse, 1)
                    self.assertFalse(all(ours for *_, ours in self.selections_of_the_cleanup(broken)))

    @staticmethod
    def selections_of_the_cleanup(script):
        """(what, its conditions, its position, whether these leave only rows of the test accounts).

        For every DELETE, and for the lists that the deletes take their rows from: the ids of the accounts and the
        temporary tables."""
        found = []
        for match in re.finditer(r"\b(DELETE FROM \w+|CREATE TEMP TABLE _\w|string_agg)\b(.*?)(?=[;\"]|\bRETURNING\b|\bDELETE\b)",
                                 script, re.S):
            source, _, conditions = match[2].partition("WHERE ")
            joined = re.fullmatch(r" (\w+) USING \w+ (\w+)\s+", source)
            ours = (not re.search(r"\bNOT\b|<>|!=", conditions)
                    and all(re.search(r"= ANY\(:'(?:ids|emails)'|\bLIKE :'prefix'|\bIN \(SELECT id FROM _\w\)", alternative)
                            for alternative in re.split(r"\bOR\b", conditions))
                    and (not joined or re.search(rf"\b{joined[1]}\.\w+ = {joined[2]}\.", conditions)))
            found.append((match[1], conditions.strip(), match.start(), bool(ours)))
        return found

    def test_the_cleanup_asks_for_the_claims_where_a_database_may_have_none(self):
        script = (ROOT / "scripts/cleanup-real-e2e.sh").read_text(encoding="utf-8")
        self.assertRegex(script, r"\\if :has_claims\nDELETE FROM parking_spot_claims\b[^;]*;\n\\else\n\\echo .+\n\\endif\n")

    @staticmethod
    def children(service, parent):
        """Tables with a foreign key to `parent` that does not cascade."""
        found = set()
        for path in (ROOT / f"services/{service}-service/src/main/resources/db/migration").glob("V*.sql"):
            for statement in re.sub(r"--[^\n]*", "", path.read_text(encoding="utf-8")).split(";"):
                table = re.search(r"(?:CREATE TABLE(?: IF NOT EXISTS)?|ALTER TABLE(?: IF EXISTS)?)\s+(\w+)", statement)
                for reference in re.finditer(rf"REFERENCES\s+{parent}\b([^,]*)", statement):
                    if "CASCADE" not in reference[1].upper():
                        found.add(table[1])
        return found


if __name__ == "__main__":
    unittest.main()
