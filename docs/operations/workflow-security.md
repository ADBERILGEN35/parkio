# Workflow security (CL-F40)

`scripts/ci/check_workflow_security.py` runs in the *Workflow security* workflow on every change to
`.github/workflows/`, `.github/actions/` or the cosign pin. It enforces five rules, on the workflows
and on the composite actions under `.github/actions`. The fourth rule is about workflows only.

## Third-party actions are pinned

- A third-party action is pinned to the full commit SHA of the release it was taken from, with
  the version as a comment, for example `uses: docker/login-action@8aa5831… # v4.8.0`.
- A `docker://` action is pinned to its image digest.
- A tag can be moved to other code; a commit cannot.
- GitHub-owned actions (`actions/*`, `github/*`) stay on tags. Pinning those too is a separate policy
  choice (U08).
- A local action needs no pin, but it must lie in `.github/actions`, and a local reusable workflow in
  `.github/workflows`. The checker refuses any other place, because it would not read it there.

To add or update one, resolve the release tag all the way to its commit and write that SHA, with
the exact release as the comment:

```bash
gh api repos/<owner>/<repo>/commits/<tag> --jq .sha                  # peels every tag level
git ls-remote https://github.com/<owner>/<repo> 'refs/tags/<tag>^{}'  # the same, without the API
gh api repos/<owner>/<repo>/commits/<sha> --jq .sha                  # must print <sha> back
```

Do not stop at `git/ref/tags/<tag>` or one `git/tags/<sha>` lookup. An annotated tag points to a tag
object, and a major tag can point to another tag: `gradle/actions` `v4` → tag object → tag object
`v4.4.3` → commit. A tag object's SHA is not a commit SHA. The checker cannot tell the two apart
offline, so the last command above is the check.

For a docker image, use `docker buildx imagetools inspect <image>:<tag>` and take the digest.
Dependabot's `github-actions` ecosystem is enabled (`.github/dependabot.yml`). It updates SHA pins
together with their version comments. It also proposes new major versions, except for the actions that
the file holds back with a reason. It reads `.github/workflows` and the composite action folders that
the file lists, so add the folder of a new composite action there.

## Inputs never go straight into a script

A script must not contain an expression that reads any of:
- a dispatch or `workflow_call` input (`inputs`);
- the triggering event or any of its fields (`github.event`);
- the head branch name (`github.head_ref`).

The scripts are a step's `run:` and `shell:`, `defaults.run.shell` of the workflow and of each
job, and the `script` input of `actions/github-script`. Context names match in any case and in
dot or index syntax, as GitHub evaluates them: `Inputs.x`, `inputs['x']`, `github['head_ref']`
and `toJSON(github.event)` are all refused. So is the whole `github` context, as `toJSON(github)` or
the object filter `github.*`, because it contains both fields. Values passed on through `env.*`,
`steps.*.outputs` or `needs.*.outputs` are not traced; review those by hand.

Such an expression is pasted into the script before the shell parses it, so a crafted value
becomes code. Pass the value through `env:` instead and use it quoted:

```yaml
- name: Validate inputs
  env:
    DISPATCH_MODE: ${{ inputs.mode }}
  run: |
    if [ "$DISPATCH_MODE" = "hosted" ]; then …
```

Values the workflow controls (`github.sha`, `github.event_name`, `runner.temp`, …) may still be
written inline. The deploy workflows have their own, stricter guard
(`scripts/ci/test_deploy_workflow_guards.py`).

## Java is set up before Gradle

A job that runs the Gradle wrapper in a step's `run:`, itself or through `gradle/image-build.sh`, has an
`actions/setup-java` step before it. Without one, Gradle runs on the runner image's default JDK;
ubuntu-26.04 ships 25, which Gradle 8.11.1 cannot run on (G-04, #486). Other scripts called from a step
are not traced.

## Cosign is installed at its pinned version

A `sigstore/cosign-installer` step names the version of `scripts/lib/cosign-pin.env` in its
`cosign-release` input. Without that input the installer installs its own default, so a bump of the
installer would change the version that signs and verifies without anyone deciding it. The rule holds
for workflows and composite actions; a `cosign` installed in another way is not traced.

To move to another cosign version, change it in `cosign-pin.env` together with the checksums and
their address, and in every installer step. The checker lists the steps that are left. The hosts check the installed
version against the same file before a deploy (`supply-chain-security.md`), so they need it as well.

## Pull requests save no Gradle cache

In a workflow that a pull request triggers, no step saves a Gradle cache on a pull request (#653):

- `actions/setup-java` with `cache: gradle`;
- `actions/cache` or `actions/cache/save` with a path in a `.gradle` directory.

setup-java and `actions/cache` save in their post step whenever their exact key had no entry, pull
requests included, and neither has a restore-only mode. An entry that a pull request saves serves
only that pull request, and setup-java's Gradle entry takes about 0.5 GB of the repository's 10 GB
cache budget. Restore on pull requests with `actions/cache/restore`. Where a job must save, use
`actions/cache/save` under an `if:` that has `github.event_name != 'pull_request'` as an `&&` term,
on the step or on its job. `&&` binds tighter than `||`, so a condition with `||` outside
parentheses has no such term: `x || always() && <guard>` saves whenever `x` holds.

```yaml
- name: Save Gradle dependencies
  if: github.event_name != 'pull_request' && github.ref == 'refs/heads/api' && steps.gradle-deps.outputs.cache-hit != 'true'
  uses: actions/cache/save@v4
```

Backend CI and Backend integration save their entries that way, on api only. The pull request jobs
that ran Gradle on setup-java's cache restore those entries instead and save none
(`scripts/ci/test_gradle_ro_dep_cache.py`). Reusable workflows and local actions are not traced.
Nor are other cache actions (`gradle/actions/setup-gradle`), a path given only through
`GRADLE_USER_HOME`, or the `pull_request_target` trigger.

## Where the Gradle builds download from

- **Gradle itself** comes from services.gradle.org and must match `distributionSha256Sum` in
  `gradle/wrapper/gradle-wrapper.properties`, in CI and on a developer's machine. Dependabot moves the
  checksum together with the version. By hand: `./gradlew wrapper --gradle-version <version>
  --gradle-distribution-sha256-sum <checksum>`, with the value that Gradle publishes at
  `<distributionUrl>.sha256`.
- **Libraries and plugins** come from the repositories that the build files declare. Maven Central
  sometimes answers 429 to the addresses that GitHub's runners share, for longer than Gradle's retries
  last. The checks in CI therefore ask Google's copy of Maven Central first
  (`gradle/maven-central-mirror.sh`), and Maven Central for what the copy does not have.
- **Images that get published** never use the copy, nor the shared dependency cache: `release.yml`,
  `supply-chain.yml` and the candidate builds read the declared repositories.

`scripts/ci/test_gradle_supply.py` keeps it that way. A new job that runs Gradle or restores the shared
entry (`gradle-deps-*`) needs the step `bash gradle/maven-central-mirror.sh` directly after the restore.
Without it, Gradle finds nothing in the entry, because it keeps what it knows of a module per repository.
