#!/usr/bin/env python3
"""Unit tests for scripts/ci/check_workflow_security.py (CL-F40)."""
from __future__ import annotations

import contextlib
import io
import os
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import yaml

sys.path.insert(0, str(Path(__file__).resolve().parent))
import check_workflow_security as check  # noqa: E402

SHA = "0123456789abcdef0123456789abcdef01234567"
DIGEST = "sha256:" + "ab" * 32


def workflow(*steps, job_uses=None):
    job = {"runs-on": "ubuntu-latest", "steps": list(steps)}
    if job_uses:
        job = {"uses": job_uses}
    return {"permissions": {"contents": "read"}, "jobs": {"build": job}}


class ActionPins(unittest.TestCase):
    def test_third_party_actions_need_a_full_commit_sha(self):
        self.assertEqual(check.check_workflow("w.yml", workflow({"uses": f"pnpm/action-setup@{SHA}"})), [])
        self.assertEqual(check.check_workflow("w.yml", workflow({"uses": f"gradle/actions/wrapper-validation@{SHA}"})), [])
        for ref in ("pnpm/action-setup@v4", f"pnpm/action-setup@{SHA[:12]}", "pnpm/action-setup@main"):
            problems = check.check_workflow("w.yml", workflow({"uses": ref}))
            self.assertEqual(len(problems), 1, ref)
            self.assertIn("not pinned to a full commit SHA", problems[0])

    def test_docker_actions_need_a_digest(self):
        self.assertEqual(check.check_workflow("w.yml", workflow({"uses": f"docker://zricethezav/gitleaks@{DIGEST}"})), [])
        problems = check.check_workflow("w.yml", workflow({"uses": "docker://zricethezav/gitleaks:v8.28.0"}))
        self.assertIn("not pinned to an image digest", problems[0])

    def test_github_owned_and_local_actions_are_exempt(self):
        steps = [{"uses": "actions/checkout@v4"}, {"uses": "github/codeql-action/init@v4"}, {"uses": "./.github/actions/x"}]
        self.assertEqual(check.check_workflow("w.yml", workflow(*steps)), [])

    def test_a_local_action_that_nothing_checks_is_refused(self):
        for uses in ("./tools/x", "./", "./.github/actions/../../tools/x", "./.github/workflows/x"):
            problems = check.check_workflow("w.yml", workflow({"uses": uses}))
            self.assertEqual(len(problems), 1, uses)
            self.assertIn("outside ./.github/actions/", problems[0])
        for uses in ("./tools/build.yml", "./.github/actions/x"):
            problems = check.check_workflow("w.yml", workflow(job_uses=uses))
            self.assertEqual(len(problems), 1, uses)
            self.assertIn("outside ./.github/workflows/", problems[0])

    def test_a_reusable_workflow_from_another_repository_needs_a_pin(self):
        problems = check.check_workflow("w.yml", workflow(job_uses="octo/shared/.github/workflows/build.yml@v1"))
        self.assertEqual(len(problems), 1)
        self.assertEqual(check.check_workflow("w.yml", workflow(job_uses="./.github/workflows/build.yml")), [])


class ScriptInjection(unittest.TestCase):
    def test_inputs_and_event_fields_in_a_script_are_refused(self):
        for expression in ("inputs.git_sha", "github.event.inputs.mode", "github.event.pull_request.title",
                           "github.head_ref", "github.event.issue.body"):
            problems = check.check_workflow("w.yml", workflow({"run": f"echo ${{{{ {expression} }}}}"}))
            self.assertEqual(len(problems), 1, expression)
            self.assertIn("pass it through env:", problems[0])

    def test_a_step_shell_is_checked_too(self):
        problems = check.check_workflow("w.yml", workflow({"run": "true", "shell": "bash -c ${{ inputs.x }}"}))
        self.assertEqual(len(problems), 1)

    def test_values_the_workflow_controls_and_env_use_are_allowed(self):
        step = {"env": {"MODE": "${{ inputs.mode }}"},
                "run": 'echo "$MODE" ${{ github.sha }} ${{ github.event_name }} ${{ runner.temp }}'}
        self.assertEqual(check.check_workflow("w.yml", workflow(step)), [])

    def test_a_multiline_expression_is_still_seen(self):
        problems = check.check_workflow("w.yml", workflow({"run": "echo ${{\n  inputs.x\n}}"}))
        self.assertEqual(len(problems), 1)

    def test_context_names_match_in_any_case_as_github_does(self):
        for expression in ("Inputs.x", "INPUTS.x", "github.EVENT.issue.title", "GITHUB.HEAD_REF"):
            problems = check.check_workflow("w.yml", workflow({"run": f"echo ${{{{ {expression} }}}}"}))
            self.assertEqual(len(problems), 1, expression)

    def test_index_syntax_and_whole_objects_are_refused(self):
        for expression in ("inputs['x']", 'inputs["x"]', "github['head_ref']", "github.event['pull_request'].title",
                           "toJSON(github.event)", "toJSON(inputs)", "github [ 'event' ].issue.body",
                           "toJSON(github)", "fromJSON(toJSON(GitHub)).event.issue.title"):
            problems = check.check_workflow("w.yml", workflow({"run": f"echo ${{{{ {expression} }}}}"}))
            self.assertEqual(len(problems), 1, expression)

    def test_object_filters_on_github_are_refused(self):
        # github.* yields every property of github, event and head_ref included (#238 review R4).
        for expression in ("toJSON(github.*)", "join(github.*, ',')", "github.*.pull_request",
                           "toJSON(GitHub . *.issue)"):
            problems = check.check_workflow("w.yml", workflow({"run": f"echo ${{{{ {expression} }}}}"}))
            self.assertEqual(len(problems), 1, expression)

    def test_similar_names_that_are_not_inputs_or_event_fields_pass(self):
        for expression in ("github.event_name", "github['event_name']", "github.event_path",
                           "steps.inputs_check.outputs.ok", "needs.version.outputs.version", "github.base_ref",
                           "steps.inputs.outputs.ok", "needs.github.outputs.sha", "matrix.inputs"):
            self.assertEqual(check.check_workflow("w.yml", workflow({"run": f"echo ${{{{ {expression} }}}}"})), [],
                             expression)

    def test_default_shells_are_checked_at_workflow_and_job_level(self):
        flow = workflow({"run": "true"})
        flow["defaults"] = {"run": {"shell": "bash -c ${{ inputs.x }}"}}
        flow["jobs"]["build"]["defaults"] = {"run": {"shell": "bash -c ${{ github.head_ref }}"}}
        problems = check.check_workflow("w.yml", flow)
        self.assertEqual(len(problems), 2)
        self.assertTrue(problems[0].startswith("w.yml: defaults.run.shell:"))
        self.assertTrue(problems[1].startswith("w.yml: build: defaults.run.shell:"))

    def test_the_github_script_input_is_a_script(self):
        script_step = {"uses": "actions/github-script@v7", "with": {"script": "core.info('${{ inputs.x }}')"}}
        self.assertEqual(len(check.check_workflow("w.yml", workflow(script_step))), 1)
        data_step = {"uses": f"some/action@{SHA}", "with": {"script": "${{ inputs.x }}"}}
        self.assertEqual(check.check_workflow("w.yml", workflow(data_step)), [])


class GradleNeedsSetupJava(unittest.TestCase):
    SETUP_JAVA = {"uses": "actions/setup-java@v4", "with": {"distribution": "temurin", "java-version": "21"}}

    def test_a_job_running_gradlew_needs_setup_java_first(self):
        # Without it Gradle runs on the runner's default JDK; ubuntu-26.04 ships 25, which Gradle 8.11.1
        # cannot run on (#486).
        problems = check.check_workflow("w.yml", workflow({"uses": "actions/checkout@v4"}, {"run": "./gradlew build"}))
        self.assertEqual(len(problems), 1)
        self.assertIn("runs gradlew without an earlier actions/setup-java step", problems[0])
        self.assertEqual(check.check_workflow("w.yml", workflow(self.SETUP_JAVA, {"run": "./gradlew build"})), [])

    def test_setup_java_after_the_gradle_step_is_too_late(self):
        problems = check.check_workflow("w.yml", workflow({"run": "./gradlew build"}, self.SETUP_JAVA))
        self.assertEqual(len(problems), 1)

    def test_every_form_of_running_the_wrapper_counts(self):
        for script in ("./gradlew build", "gradlew.bat build", "chmod +x gradlew && ./gradlew build",
                       "set -e\n  ./gradlew :a:test \\\n    --tests X", "(cd x; ../gradlew test)",
                       "bash gradle/image-build.sh bootJar --no-daemon"):
            self.assertEqual(len(check.check_workflow("w.yml", workflow({"run": script}))), 1, script)

    def test_making_the_wrapper_executable_is_not_running_it(self):
        for script in ("chmod +x gradlew", "chmod +x ./gradlew scripts/*.sh", "# ./gradlew build runs in a script"):
            self.assertEqual(check.check_workflow("w.yml", workflow({"run": script})), [], script)


class GradleCacheOnPullRequests(unittest.TestCase):
    # setup-java and actions/cache save in their post step whenever their exact key had no entry, pull
    # requests included; such an entry serves only that pull request (#653).
    SETUP_JAVA_CACHE = {"uses": "actions/setup-java@v4",
                        "with": {"distribution": "temurin", "java-version": "21", "cache": "gradle"}}
    GRADLE_PATHS = "~/.gradle/caches/*\n!~/.gradle/caches/build-cache-1\n~/.gradle/wrapper\n"

    def flow(self, *steps, on=("pull_request",), job_if=None):
        flow = workflow(*steps)
        flow[True] = list(on)  # as PyYAML reads the key `on`
        if job_if is not None:
            flow["jobs"]["build"]["if"] = job_if
        return flow

    def cache(self, action, path=None, **step):
        return {"uses": f"actions/{action}@v4", "with": {"path": path or self.GRADLE_PATHS, "key": "gradle-k"}, **step}

    def saving_steps(self):
        return self.SETUP_JAVA_CACHE, self.cache("cache"), self.cache("cache/save")

    def test_a_step_that_saves_a_gradle_cache_on_pull_requests_is_refused(self):
        for step in self.saving_steps():
            problems = check.check_workflow("w.yml", self.flow(step))
            self.assertEqual(len(problems), 1, step)
            self.assertTrue(problems[0].startswith(f"w.yml: build: step 1 ({step['uses']}): "), problems[0])
            self.assertIn("on a pull request; restore it with actions/cache/restore", problems[0])
            self.assertIn("github.event_name != 'pull_request'", problems[0])

    def test_a_step_or_job_whose_if_excludes_pull_requests_may_save(self):
        for condition in ("github.event_name != 'pull_request' && github.ref == 'refs/heads/api'",
                          "${{ github.ref == 'refs/heads/api' && github.event_name != 'pull_request' }}",
                          "(GitHub.Event_Name!='PULL_REQUEST') && steps.deps.outputs.cache-hit != 'true'",
                          "always() && 'pull_request' != github.event_name",
                          "(steps.deps.outputs.cache-hit != 'true' || always()) && github.event_name != 'pull_request'"):
            for step in self.saving_steps():
                self.assertEqual(check.check_workflow("w.yml", self.flow({**step, "if": condition})), [], condition)
                self.assertEqual(check.check_workflow("w.yml", self.flow(step, job_if=condition)), [], condition)

    def test_a_condition_that_lets_a_pull_request_through_is_no_guard(self):
        for condition in ("github.event_name != 'pull_request' || github.ref == 'refs/heads/api'",
                          "(github.event_name != 'pull_request' || always()) && success()",
                          "!(github.event_name != 'pull_request')",
                          "github.event_name == 'pull_request'",
                          "github.ref_name != 'pull_request'",
                          "steps.deps.outputs.cache-hit != 'true'",
                          "contains('github.event_name != ''pull_request''', 'x') && true",
                          # && binds tighter than ||: these are x || (always() && guard) and (guard && x) || always().
                          "github.ref == 'refs/heads/api' || always() && github.event_name != 'pull_request'",
                          "github.event_name != 'pull_request' && steps.deps.outputs.cache-hit != 'true' || always()"):
            for step in self.saving_steps():
                problems = check.check_workflow("w.yml", self.flow({**step, "if": condition}))
                self.assertEqual(len(problems), 1, condition)

    def test_restores_and_caches_of_other_files_pass(self):
        steps = (self.cache("cache/restore"),
                 self.cache("cache", path="${{ env.TRIVY_CACHE_DIR }}/db"),
                 self.cache("cache/save", path="!~/.gradle/caches/build-cache-1\nbuild/reports"),
                 {"uses": "actions/setup-node@v4", "with": {"node-version": "22", "cache": "pnpm"}},
                 {"uses": "actions/setup-java@v4", "with": {"distribution": "temurin", "java-version": "21"}})
        self.assertEqual(check.check_workflow("w.yml", self.flow(*steps)), [])

    def test_only_a_workflow_that_a_pull_request_triggers_is_held_to_it(self):
        for on in (["push", "workflow_dispatch"], ["schedule"]):
            self.assertEqual(check.check_workflow("w.yml", self.flow(*self.saving_steps(), on=on)), [], on)
        for trigger in ("pull_request", ["push", "pull_request"], {"pull_request": {"paths": ["x"]}}):
            flow = workflow(self.SETUP_JAVA_CACHE)
            flow[True] = trigger
            self.assertEqual(len(check.check_workflow("w.yml", flow)), 1, trigger)

    def test_the_on_key_is_read_as_pyyaml_loads_a_workflow(self):
        text = ("on:\n  pull_request:\n    paths: [x]\n  push:\npermissions: {}\njobs:\n  build:\n    runs-on: ubuntu-latest\n"
                "    steps:\n      - uses: actions/setup-java@v4\n        with:\n          cache: gradle\n")
        self.assertEqual(len(check.check_workflow("w.yml", yaml.safe_load(text))), 1)
        jobs = yaml.safe_load(text[text.index("permissions"):])
        self.assertEqual(len(check.check_workflow("w.yml", {"on": "pull_request", **jobs})), 1)


class CosignVersion(unittest.TestCase):
    INSTALLER = f"sigstore/cosign-installer@{SHA}"

    def test_the_installer_names_the_pinned_version(self):
        pinned = check.cosign_version()
        self.assertRegex(pinned, r"^v\d+\.\d+\.\d+$")
        step = {"uses": self.INSTALLER, "with": {"cosign-release": pinned}}
        self.assertEqual(check.check_workflow("w.yml", workflow(step)), [])

    def test_another_version_or_none_is_refused(self):
        for inputs in ({"with": {"cosign-release": "v0.0.1"}}, {"with": {"install-dir": "x"}}, {}):
            problems = check.check_workflow("w.yml", workflow({"uses": self.INSTALLER, **inputs}))
            self.assertEqual(len(problems), 1, inputs)
            self.assertIn("scripts/lib/cosign-pin.env pins", problems[0])


class ScannerContainers(unittest.TestCase):
    """The scanner gets no Docker socket, and its image comes from the one pinned place."""

    SOCKET = "gives a container the Docker socket"
    NAMED = "names the Trivy image"

    def one_problem(self, flow, reason):
        problems = check.check_workflow("w.yml", flow)
        self.assertEqual(len(problems), 1, problems)
        self.assertIn(reason, problems[0])

    def test_a_step_that_hands_over_the_docker_socket_is_refused(self):
        for script in ("docker run --rm -v /var/run/docker.sock:/var/run/docker.sock x/scanner image a:b",
                       'docker run --rm \\\n  --mount "type=bind,src=/var/run/docker.sock,dst=/s" x/scanner',
                       "docker run -v /run/docker.sock:/run/docker.sock:ro x/scanner"):
            self.one_problem(workflow({"run": script}), self.SOCKET)

    def test_a_job_container_or_service_with_the_docker_socket_is_refused(self):
        mount = ["/var/run/docker.sock:/var/run/docker.sock"]
        for extra in ({"container": {"image": "x/y", "volumes": mount}}, {"services": {"db": {"image": "x/y", "volumes": mount}}},
                      {"container": {"image": "x/y", "options": f"-v {mount[0]}"}}):
            flow = workflow({"run": "true"})
            flow["jobs"]["build"].update(extra)
            self.one_problem(flow, self.SOCKET)

    def test_the_scan_of_a_saved_image_passes(self):
        script = ("# Not with -v /var/run/docker.sock: the scanner would be root on the runner.\n"
                  "docker save a:b -o image.tar\n"
                  'docker run --rm -v "$PWD/image.tar:/image.tar:ro" "$TRIVY_IMAGE" image --input /image.tar')
        step = {"name": "Scan without docker.sock", "run": script}
        self.assertEqual(check.check_workflow("w.yml", workflow({"uses": "./.github/actions/trivy-image"}, step)), [])

    def test_only_the_pin_names_the_trivy_image(self):
        for image in ("aquasec/trivy:0.64.1", f"aquasec/trivy:0.64.1@{DIGEST}", "ghcr.io/aquasecurity/trivy:latest"):
            for step in ({"run": "true", "env": {"TRIVY_IMAGE": image}}, {"run": f"docker run --rm {image} image x"},
                         {"uses": f"a/b@{SHA}", "with": {"trivy_image": image}}):
                self.one_problem(workflow(step), self.NAMED)
            self.one_problem({"env": {"TRIVY_IMAGE": image}, **workflow({"run": "true"})}, self.NAMED)
            flow = workflow({"run": "true"})
            flow["jobs"]["build"]["env"] = {"TRIVY_IMAGE": image}
            self.one_problem(flow, self.NAMED)
        self.one_problem(workflow({"uses": f"docker://aquasec/trivy@{DIGEST}"}), self.NAMED)

    def test_a_pull_and_the_databases_are_no_scanner(self):
        for script in ("docker pull --quiet ghcr.io/aquasecurity/trivy:latest >/dev/null",
                       "docker run x/y --db-repository ghcr.io/aquasecurity/trivy-db:2"):
            self.assertEqual(check.check_workflow("w.yml", workflow({"run": script})), [], script)
        self.one_problem(workflow({"run": "docker pull aquasec/trivy:1.0.0 && docker run aquasec/trivy:1.0.0 image x"}), self.NAMED)

    def test_a_composite_action_is_held_to_both_rules(self):
        steps = {"using": "composite", "steps": [{"run": "docker run -v /run/docker.sock:/s x", "shell": "bash"}]}
        problems = check.check_action("x/action.yml", {"runs": steps, "inputs": {"i": {"default": "aquasec/trivy:0.64.1"}}})
        self.assertEqual([self.NAMED in problems[0], self.SOCKET in problems[1], len(problems)], [True, True, 2], problems)
        self.assertIn(self.NAMED, "".join(check.check_action("x/action.yml", {"runs": {
            "using": "docker", "image": f"docker://aquasec/trivy@{DIGEST}"}})))

    def test_the_pin_needs_a_version_and_a_digest(self):
        self.assertIsNone(check.trivy_pin_problem(f"# why\nFROM aquasec/trivy:0.64.1@{DIGEST}\n"))
        # Without the version Dependabot follows `latest`; without the digest the tag can be moved.
        for text in ("", f"FROM aquasec/trivy@{DIGEST}\n", "FROM aquasec/trivy:0.64.1\n", f"FROM aquasec/trivy:latest@{DIGEST}\n",
                     f"FROM other/trivy:0.64.1@{DIGEST}\n", f"FROM aquasec/trivy:0.64.1@{DIGEST}\n" * 2):
            self.assertIn("needs one FROM line", check.trivy_pin_problem(text) or "", text)

    def test_dependabot_reads_the_pin(self):
        updates = yaml.safe_load((check.ROOT / ".github" / "dependabot.yml").read_text(encoding="utf-8"))["updates"]
        docker = [entry for entry in updates if entry["package-ecosystem"] == "docker"]
        self.assertIn("/.github/actions/trivy-image", [folder for entry in docker for folder in entry["directories"]])

    @unittest.skipIf(os.name == "nt", "runs the action's script with bash")
    def test_the_action_hands_on_the_pin_and_refuses_an_unpinned_image(self):
        folder = check.ROOT / ".github" / "actions" / "trivy-image"
        steps = yaml.safe_load((folder / "action.yml").read_text(encoding="utf-8"))["runs"]["steps"]
        pinned = (folder / "Dockerfile").read_text(encoding="utf-8")
        reference = re.search(r"^FROM (\S+)$", pinned, re.M).group(1)
        for dockerfile, expected in ((pinned, f"TRIVY_IMAGE={reference}\n"), ("FROM aquasec/trivy:0.64.1\n", "")):
            with tempfile.TemporaryDirectory() as root:
                Path(root, "Dockerfile").write_text(dockerfile, encoding="utf-8")
                env = {"PATH": os.environ["PATH"], "GITHUB_ACTION_PATH": root, "GITHUB_ENV": str(Path(root, "env"))}
                Path(root, "env").touch()
                done = subprocess.run(["bash", "-c", steps[0]["run"]], env=env, capture_output=True, text=True)
                self.assertEqual((done.returncode == 0, Path(root, "env").read_text(encoding="utf-8")),
                                 (expected != "", expected), done.stdout + done.stderr)


class SecretsOnPullRequests(unittest.TestCase):
    """Chaos validation read the map key from the `release` environment: it failed on every pull request of Dependabot."""
    ON = {"pull_request": {"paths": ["docker/**"]}, "workflow_dispatch": None}

    def problems(self, step=None, job=None, **keys):
        steps = [step] if step else []
        return check.check_workflow("w.yml", {"on": self.ON, "permissions": {}, "jobs": {"build": {"steps": steps, **(job or {})}},
                                              **keys})

    def test_a_secret_is_refused_wherever_it_is_read(self):
        read = {"KEY": "${{ secrets.MAP_KEY }}"}
        for label, found in (("step env", self.problems({"env": read, "run": "true"})),
                             ("script", self.problems({"run": "echo ${{ secrets.MAP_KEY }}"})),
                             ("comment in a script", self.problems({"run": "# ${{ secrets.MAP_KEY }}"})),
                             ("action input", self.problems({"uses": "actions/checkout@v7", "with": {"token": "${{ secrets['PAT'] }}"}})),
                             ("whole object", self.problems({"env": {"ALL": "${{ toJSON(secrets) }}"}, "run": "true"})),
                             ("fallback", self.problems({"env": {"T": "${{ secrets.PAT || secrets.GITHUB_TOKEN }}"}, "run": "true"})),
                             ("job env", self.problems(job={"env": read})),
                             ("job container", self.problems(job={"container": {"image": "x", "credentials": {"password": "${{ SECRETS.PAT }}"}}})),
                             ("called workflow", self.problems(job={"uses": "./.github/workflows/x.yml", "secrets": "inherit"})),
                             ("workflow env", self.problems(env=read))):
            with self.subTest(where=label):
                self.assertEqual(len(found), 1, found)
                self.assertIn("reads a secret on pull requests", found[0])

    def test_a_deployment_environment_is_refused(self):
        for environment in ("release", {"name": "release", "url": "https://example.invalid"}):
            found = self.problems({"run": "true"}, {"environment": environment})
            self.assertEqual(len(found), 1, found)
            self.assertIn("build: runs in a deployment environment on pull requests", found[0])

    def test_the_job_token_and_other_things_called_secrets_pass(self):
        for step in ({"with": {"password": "${{ secrets.GITHUB_TOKEN }}"}, "uses": "actions/checkout@v7"},
                     {"env": {"T": "${{ github.token }}"}, "run": "true"},
                     {"run": "python3 -c 'import secrets; print(secrets.token_urlsafe(48))'"},
                     {"run": "echo ${{ steps.secrets.outputs.count }}"}):
            self.assertEqual(self.problems(step), [], step)

    def test_a_job_or_step_of_another_event_may_read_it(self):
        step = {"env": {"KEY": "${{ secrets.MAP_KEY }}"}, "run": "true"}
        for guard in ("github.event_name == 'workflow_dispatch'", "'schedule' == github.event_name",
                      "${{ github.event_name == 'workflow_dispatch' && inputs.offsite }}",
                      "always() && github.event_name != 'pull_request'"):
            self.assertEqual(self.problems({**step, "if": guard}), [], guard)
            self.assertEqual(self.problems(step, {"if": guard, "environment": "release"}), [], guard)

    def test_a_condition_that_lets_a_pull_request_through_is_no_guard(self):
        step = {"env": {"KEY": "${{ secrets.MAP_KEY }}"}, "run": "true"}
        for condition in ("github.event_name == 'pull_request'", "github.event_name == 'pull_request_target'",
                          "github.event_name == 'workflow_dispatch' || inputs.force", "always()",
                          "!(github.event_name == 'workflow_dispatch')", "github.event_name != 'workflow_dispatch'",
                          "github.event.pull_request.head.repo.full_name == github.repository"):
            self.assertEqual(len(self.problems({**step, "if": condition})), 1, condition)
            self.assertEqual(len(self.problems(step, {"if": condition})), 1, condition)

    def test_only_a_workflow_that_a_pull_request_triggers_is_held_to_it(self):
        job = {"environment": "release", "steps": [{"env": {"KEY": "${{ secrets.MAP_KEY }}"}, "run": "true"}]}
        for on in ("push", ["workflow_dispatch"], {"schedule": [{"cron": "0 3 * * 1"}]}):
            self.assertEqual(check.check_workflow("w.yml", {"on": on, "permissions": {}, "jobs": {"build": job}}), [], on)

    def test_a_run_for_pull_request_target_gets_none_either(self):
        step = {"env": {"KEY": "${{ secrets.MAP_KEY }}"}, "run": "true"}
        for found in (self.problems(step, on="pull_request_target"), self.problems(env=step["env"], on=["pull_request_target"]),
                      self.problems(job={"environment": "release"}, on={"pull_request_target": {"types": ["labeled"]}})):
            self.assertEqual(len(found), 1, found)
            self.assertIn("on pull_request_target, whose run has the secrets for the pull request of a fork", found[0])
        self.assertEqual(self.problems({"env": {"T": "${{ secrets.GITHUB_TOKEN }}"}, "run": "true"}, on="pull_request_target"), [])

    def test_a_guard_has_to_exclude_the_trigger_that_the_workflow_has(self):
        step = {"env": {"KEY": "${{ secrets.MAP_KEY }}"}, "run": "true"}
        plain, target = "github.event_name != 'pull_request'", "'pull_request_target' != github.event_name"
        for on, guard, count in ((["pull_request"], plain, 0), (["pull_request"], target, 1),
                                 (["pull_request_target"], plain, 1), (["pull_request_target"], target, 0),
                                 (["pull_request", "pull_request_target"], plain, 1),
                                 (["pull_request", "pull_request_target"], target, 1),
                                 (["pull_request", "pull_request_target"], f"{plain} && {target}", 0),
                                 (["pull_request", "pull_request_target"], "github.event_name == 'push'", 0)):
            with self.subTest(on=on, guard=guard):
                self.assertEqual(len(self.problems({**step, "if": guard}, on=on)), count)
                self.assertEqual(len(self.problems(step, {"if": guard}, on=on)), count)
        # The job keeps one of the two away and the step the other one.
        self.assertEqual(self.problems({**step, "if": target}, {"if": plain}, on=["pull_request", "pull_request_target"]), [])


class TokenRights(unittest.TestCase):
    """Security CI gave every job the right to write alerts, and the SBOM jobs could ask for a signing token."""

    def problems(self, granted, jobs=("build", "publish"), **job):
        workflow = {"on": "push", "jobs": {name: {"steps": [{"run": "true"}], **job} for name in jobs}}
        return check.check_workflow("w.yml", workflow if granted is None else {**workflow, "permissions": granted})

    def test_a_write_right_for_all_jobs_is_refused(self):
        for granted, named in (({"contents": "read", "security-events": "write"}, "security-events: write"),
                               ({"id-token": "write", "attestations": "write"}, "id-token: write, attestations: write"),
                               ("write-all", "write-all")):
            found = self.problems(granted)
            self.assertEqual(len(found), 1, found)
            self.assertTrue(found[0].startswith(f"w.yml: gives all 2 jobs {named};"), found[0])

    def test_a_workflow_that_does_not_say_what_its_token_may_do_is_refused(self):
        found = self.problems(None)
        self.assertEqual(len(found), 1, found)
        self.assertTrue(found[0].startswith("w.yml: does not say what the token of build, publish may do"), found[0])
        for said in ({}, {"contents": "read"}, "read-all"):
            self.assertEqual(self.problems(None, permissions=said), [], said)
        jobs = {"build": {"steps": []}, "publish": {"steps": [], "permissions": {"packages": "write"}}}
        for top in ({}, {"permissions": None}):  # an empty `permissions:` says nothing
            found = check.check_workflow("w.yml", {"on": "push", **top, "jobs": jobs})
            self.assertEqual(len(found), 1, found)
            self.assertIn("the token of build may do", found[0])

    def test_nothing_gets_every_right(self):
        found = self.problems("write-all", jobs=("dispatch",))
        self.assertEqual(found, ["w.yml: gives its job write-all; name the rights that it needs"])
        for granted in ({"contents": "read"}, None):
            found = self.problems(granted, jobs=("dispatch",), permissions="write-all")
            self.assertEqual(found, ["w.yml: dispatch: gets write-all; name the rights that it needs"])

    def test_reading_and_a_right_that_one_job_names_pass(self):
        for granted in ({}, "read-all", {"contents": "read", "actions": "read", "packages": "none"}):
            self.assertEqual(self.problems(granted), [], granted)
        self.assertEqual(self.problems({"contents": "read"}, permissions={"packages": "write"}), [])

    def test_a_workflow_of_one_job_may_say_it_at_the_top(self):
        self.assertEqual(self.problems({"actions": "write"}, jobs=("dispatch",)), [])


class CompositeActions(unittest.TestCase):
    def action(self, *steps):
        return {"name": "x", "runs": {"using": "composite", "steps": list(steps)}}

    def test_its_steps_are_held_to_the_rules_of_a_job(self):
        for step, reason in (({"uses": "docker/login-action@v3"}, "not pinned to a full commit SHA"),
                             ({"run": "echo ${{ inputs.x }}", "shell": "bash"}, "pass it through env:"),
                             ({"run": "./gradlew build", "shell": "bash"}, "without an earlier actions/setup-java"),
                             ({"uses": f"sigstore/cosign-installer@{SHA}"}, "cosign-release is not set")):
            problems = check.check_action("x/action.yml", self.action({"uses": f"a/b@{SHA}"}, step))
            self.assertEqual(len(problems), 1, step)
            self.assertIn(reason, problems[0])
            self.assertIn("x/action.yml: runs: step 2", problems[0])

    def test_a_docker_action_needs_a_digest(self):
        for image, count in (("docker://a/b:1", 1), (f"docker://a/b@{DIGEST}", 0), ("Dockerfile", 0)):
            self.assertEqual(len(check.check_action("x/action.yml", {"runs": {"using": "docker", "image": image}})), count)

    def test_the_default_run_reads_every_action_file(self):
        for name in ("action.yml", "action.yaml"):
            with tempfile.TemporaryDirectory() as root:
                folder = Path(root, ".github", "actions", "group", "x")
                folder.mkdir(parents=True)
                folder.joinpath(name).write_text(
                    "runs:\n  using: composite\n  steps:\n    - uses: docker/login-action@v3\n", encoding="utf-8")
                output = io.StringIO()
                with mock.patch.object(check, "ROOT", Path(root)), contextlib.redirect_stdout(output):
                    self.assertEqual(check.main([]), 1)
                self.assertIn(f"x/{name}: runs: step 1", output.getvalue())


class Repository(unittest.TestCase):
    def test_every_repository_workflow_passes(self):
        self.assertEqual(check.main([]), 0)

    def test_a_merge_does_not_cancel_a_run_that_the_scheduler_started(self):
        # master's scheduler dispatches these files on api and reports a cancelled run as failed. A push to api
        # shares the ref, so in one group with it the merge cancels the dispatched run (run 51034130632).
        workflows = check.ROOT / ".github" / "workflows"
        dispatcher = (workflows / "scheduled-restore-drills.yml").read_text(encoding="utf-8")
        names = re.search(r"allowed='([^']+)'", dispatcher).group(1).split()
        pushed = {}
        for name in names:
            workflow = yaml.safe_load((workflows / name).read_text(encoding="utf-8"))
            if "push" in workflow[True]:
                pushed[name] = workflow["concurrency"]["group"]
        self.assertEqual(sorted(pushed), ["backup-restore-drill.yml", "security-ci.yml", "supply-chain.yml"])
        for name, group in pushed.items():
            with self.subTest(workflow=name):
                self.assertTrue(group.endswith("-${{ github.event_name == 'workflow_dispatch' && github.run_id || github.ref }}"), group)

    def test_every_job_uses_the_node_version_of_the_repository(self):
        # A job with a version of its own keeps it when the others move, also after its support has ended.
        major = (check.ROOT / ".node-version").read_text(encoding="utf-8").split(".")[0]
        files = [*check.ROOT.glob(".github/workflows/*.y*ml"), *check.ROOT.glob(".github/actions/*/action.y*ml")]
        steps = [(file.name, step) for file in files
                 for text in [yaml.safe_load(file.read_text(encoding="utf-8"))]
                 for part in [*text.get("jobs", {}).values(), text.get("runs", {})]
                 for step in part.get("steps", []) if str(step.get("uses", "")).startswith("actions/setup-node@")]
        self.assertGreaterEqual(len(steps), 10)
        for name, step in steps:
            with self.subTest(file=name, step=step.get("name")):
                given = step["with"]
                self.assertTrue(str(given.get("node-version", "")).split(".")[0] == major
                                or given.get("node-version-file", "").endswith(".node-version"), given)

    def test_a_workflow_named_like_an_action_is_still_checked(self):
        for extra in ("", "runs: {using: composite}\n"):
            with tempfile.TemporaryDirectory() as root:
                path = Path(root, ".github", "workflows", "action.yml")
                path.parent.mkdir(parents=True)
                path.write_text(extra + "jobs:\n  build:\n    steps:\n      - uses: pnpm/action-setup@v4\n", encoding="utf-8")
                output = io.StringIO()
                with mock.patch.object(check, "ROOT", Path(root)), contextlib.redirect_stdout(output):
                    self.assertEqual(check.main([]), 1)
                self.assertIn("action.yml: build: step 1", output.getvalue())

    def test_yaml_extension_workflows_are_scanned_too(self):
        with tempfile.TemporaryDirectory() as root:
            workflows = Path(root, ".github", "workflows")
            workflows.mkdir(parents=True)
            workflows.joinpath("ok.yml").write_text("jobs: {}\n", encoding="utf-8")
            workflows.joinpath("late.yaml").write_text(
                "jobs:\n  build:\n    steps:\n      - uses: pnpm/action-setup@v4\n", encoding="utf-8")
            output = io.StringIO()
            with mock.patch.object(check, "ROOT", Path(root)), contextlib.redirect_stdout(output):
                self.assertEqual(check.main([]), 1)
            self.assertIn("late.yaml: build: step 1", output.getvalue())


if __name__ == "__main__":
    unittest.main()
