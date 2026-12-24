# Contributing to Parkio

Thank you for taking the time to look at Parkio. This repository is a Gradle +
pnpm monorepo with strict service boundaries and a strong preference for
evidence over broad rewrites.

## Current Contribution Status

Parkio runs at <https://app.parkio.dev> and does not yet have a final open-source
license. Public contribution intake should stay conservative until the maintainer
selects a license and opens the project for broader reuse.

Useful contribution types today:

- Documentation corrections.
- Reproducible bug reports.
- Test improvements for existing behavior.
- Small fixes that preserve current APIs and service boundaries.

Avoid:

- New product features without an accepted issue.
- API or event-contract changes without explicit maintainer approval.
- Cross-service shared domain models.
- Production/deployment claims without runtime evidence.

## Start Here

Read these before changing code:

- [README](README.md)
- [Architecture Overview](https://github.com/ADBERILGEN35/parkio/blob/api/docs/architecture/README.md)
- [Service Boundaries](https://github.com/ADBERILGEN35/parkio/blob/api/docs/ai-context/03-service-boundaries.md)
- [API Guidelines](https://github.com/ADBERILGEN35/parkio/blob/api/docs/ai-context/04-api-guidelines.md)
- [Database Guidelines](https://github.com/ADBERILGEN35/parkio/blob/api/docs/ai-context/05-database-guidelines.md)
- [Event Guidelines](https://github.com/ADBERILGEN35/parkio/blob/api/docs/ai-context/06-event-guidelines.md)
- [Security Guidelines](https://github.com/ADBERILGEN35/parkio/blob/api/docs/ai-context/07-security-guidelines.md)
- [Coding Standards](https://github.com/ADBERILGEN35/parkio/blob/api/docs/ai-context/08-coding-standards.md)

## Development Setup

Start from the branch `api` (`git clone -b api https://github.com/ADBERILGEN35/parkio.git`), and open pull requests into
`api`. `master` is only the default branch for scheduled workflows.

Backend:

```bash
./gradlew build
./gradlew integrationTest
```

Frontend:

```bash
cd frontend
corepack pnpm install
corepack pnpm -r typecheck
corepack pnpm -r lint
corepack pnpm -r test
corepack pnpm -r build
```

Full local stack:

```bash
cd docker
cp .env.example .env          # then set PARKIO_JWT_PRIVATE_KEY_PEM in it
docker compose -f docker-compose.yml -f docker-compose.apps.yml up -d --build
```

[How to make that key](https://github.com/ADBERILGEN35/parkio/blob/api/docker/BETA_RUNBOOK.md#generate-the-jwt-signing-key-required). With Docker Desktop add `--scale node-exporter=0` to the last line.

See [docker/README.md](https://github.com/ADBERILGEN35/parkio/blob/api/docker/README.md) for the local stack, and
[HOSTED-BETA-RUNBOOK.md](https://github.com/ADBERILGEN35/parkio/blob/api/HOSTED-BETA-RUNBOOK.md) before running hosted-beta overlays or operator scripts.

## Pull Request Expectations

- Keep one concern per PR.
- Explain the problem, root cause, and verification.
- Add or update tests for behavior changes.
- Update docs when behavior, setup, env vars, APIs, events, or operations change.
- Do not commit secrets, real tokens, private keys, production env files, or raw
  user data.
- Prefer conventional commit prefixes such as `docs:`, `fix:`, `test:`, and
  `chore:`.

## Service Boundary Rules

- Each service owns its own data and domain decisions.
- Cross-service communication is HTTP or Kafka only.
- Do not add shared domain models to `platform/`.
- Do not read another service's database.
- Gateway handles edge concerns and the narrow public waitlist intake only.
- PII and privacy-sensitive behavior must remain explicit and minimized.

## Verification Guide

Run the smallest relevant checks first, then broaden based on risk.

| Change type | Minimum checks |
|-------------|----------------|
| Docs only | `git diff --check`, `python3 -m unittest scripts/ci/test_operator_documents.py scripts/ci/test_runbook_settings.py scripts/ci/test_prometheus_metric_names.py`, `python3 scripts/ci/check_public_host_details.py` |
| Backend service | `./gradlew :services:<service>:test` |
| Backend contract/integration | `./gradlew integrationTest` |
| Web app/package | `cd frontend && corepack pnpm --filter @parkio/web test` |
| Phone app | `cd frontend && corepack pnpm --filter @parkio/mobile-v2 test` |
| Shared frontend package | `cd frontend && corepack pnpm --filter <package> test` |
| Frontend workspace | `cd frontend && corepack pnpm -r typecheck && corepack pnpm -r lint && corepack pnpm -r build` |

If a runtime proof cannot be executed, state the exact blocked command or
environment dependency. Do not present static checks as live runtime proof.

## Issue Reporting

Use GitHub issues for reproducible bugs, documentation gaps, and scoped
improvement proposals. Do not file public issues for vulnerabilities; follow
[SECURITY.md](SECURITY.md).

Good bug reports include:

- Expected behavior.
- Actual behavior.
- Steps to reproduce.
- Environment: local, Docker Compose, hosted-beta, web, mobile, or CI.
- Logs or screenshots with secrets redacted.

## Review Standard

Parkio prioritizes correctness, privacy, operational honesty, and clear service
ownership. A change is ready when a reviewer can understand what changed, why it
is safe, how it was verified, and what risk remains.
