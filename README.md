# Parkio

> Community-powered parking intelligence for drivers who need fresh, trustworthy
> parking availability signals.

[![Backend CI](https://github.com/ADBERILGEN35/parkio/actions/workflows/backend-ci.yml/badge.svg?branch=api)](https://github.com/ADBERILGEN35/parkio/actions/workflows/backend-ci.yml?query=branch%3Aapi)
[![Frontend CI](https://github.com/ADBERILGEN35/parkio/actions/workflows/frontend-ci.yml/badge.svg?branch=api)](https://github.com/ADBERILGEN35/parkio/actions/workflows/frontend-ci.yml?query=branch%3Aapi)
[![Security CI](https://github.com/ADBERILGEN35/parkio/actions/workflows/security-ci.yml/badge.svg?branch=api)](https://github.com/ADBERILGEN35/parkio/actions/workflows/security-ci.yml?query=branch%3Aapi)
[![Supply chain](https://github.com/ADBERILGEN35/parkio/actions/workflows/supply-chain.yml/badge.svg?branch=api)](https://github.com/ADBERILGEN35/parkio/actions/workflows/supply-chain.yml?query=branch%3Aapi)

Parkio helps drivers find, share, verify, and manage real-world parking
availability through a community-powered, privacy-conscious platform. A driver
can share a spot with photo/context, nearby drivers can verify, claim, or report
it, and Parkio uses trust signals, moderation, notifications, and optional Smart
Return workflows to keep the signal useful.

This repository is a Java 21 / Spring Boot microservices monorepo with a React
web app, Expo mobile app, PostgreSQL/PostGIS, Kafka, Redis, MinIO-compatible
media storage, observability, CI, runbooks, startup docs, and the landing page
with its waiting list.

## Current Status

Parkio runs at <https://app.parkio.dev>, on one machine. The map of car parks is open to everybody.
Registration is closed; the waiting list for new accounts is on <https://parkio.dev>.

| Track | Status |
|-------|--------|
| Web app | Live at <https://app.parkio.dev>, registration closed |
| Landing page and waiting list | Live at <https://parkio.dev> |
| Phone app | [`frontend/apps/mobile-v2`](https://github.com/ADBERILGEN35/parkio/blob/api/frontend/apps/mobile-v2/README.md); not in the app stores yet |
| Releases | Recorded in [docs/releases](https://github.com/ADBERILGEN35/parkio/blob/api/docs/releases/README.md). The release candidate `v1.0.0-rc1` of July 2026 is history |
| Public launch | Not yet |
| Open-source license | Not selected yet; see [License](#license) |

Parkio does **not** currently claim active users, revenue, funding,
partnerships, awards, production HA, or a public launch.

## Public Surfaces

The canonical, directly deployable `parkio.dev` marketing source lives in
[`web/marketing`](https://github.com/ADBERILGEN35/parkio/tree/api/web/marketing/). The authenticated product and its independently
declared public explore route live in [`frontend/apps/web`](https://github.com/ADBERILGEN35/parkio/tree/api/frontend/apps/web/).

![Parkio social preview](https://raw.githubusercontent.com/ADBERILGEN35/parkio/api/web/marketing/assets/social-preview.png)

## Why Parkio Exists

Parking decisions are still made with stale guesses: a spot may be available,
blocked, illegal, risky, too far away, or already taken. Parkio treats parking as
a local intelligence problem:

- Fresh observations are more useful than static maps.
- Trust and verification matter more than one-off submissions.
- Privacy-sensitive location behavior must be explained and minimized.
- Real use has to prove the idea before a public launch.

## Architecture Overview

Parkio uses gateway-only ingress and independently deployable services. Each
service owns its own database/schema and communicates through HTTP APIs or Kafka
events. There are no shared domain models between services.

```text
Web / Mobile
    |
    v
Spring Cloud Gateway              PostgreSQL (waiting list)
    |
    +-- auth-service              PostgreSQL
    +-- user-service              PostgreSQL
    +-- parking-service           PostgreSQL + PostGIS
    +-- media-service             PostgreSQL + MinIO + ClamAV
    +-- gamification-service      PostgreSQL
    +-- notification-service      PostgreSQL
    +-- moderation-service        PostgreSQL
    +-- ai-validation-service     PostgreSQL
    +-- analytics-service         PostgreSQL
    |
    +-- Kafka events / DLTs
    +-- Redis rate limits / caches
    +-- Prometheus, Grafana, Loki, Alertmanager
```

Start with [Architecture Overview](https://github.com/ADBERILGEN35/parkio/blob/api/docs/architecture/README.md), then read
[Service Boundaries](https://github.com/ADBERILGEN35/parkio/blob/api/docs/ai-context/03-service-boundaries.md),
[Security Guidelines](https://github.com/ADBERILGEN35/parkio/blob/api/docs/ai-context/07-security-guidelines.md), and the
[Hosted Beta Runbook](https://github.com/ADBERILGEN35/parkio/blob/api/HOSTED-BETA-RUNBOOK.md), the guide for production.

## Features

Implemented:

- Parking spot creation with media references and location context.
- Nearby parking discovery with PostGIS-backed search.
- Spot verification, claim, report, and moderation flows.
- Media upload pipeline with malware scanning and signed access URLs.
- Auth with RS256/JWKS, refresh-token rotation, session epoch, and web/mobile
  token transport separation.
- Gamification, trust/score foundations, notifications, and Smart Return beta
  workflows.
- Map of municipal car parks without an account, with free spaces where a city shares them.
- Landing page, waiting list, and legal pages.
- Docker Compose local/hosted-beta topology and operator scripts.
- Prometheus/Grafana/Loki/Alertmanager observability assets.
- CI for backend, frontend, mobile, security, supply chain, runtime validation,
  backup/restore, and performance smoke.

## Tech Stack

| Layer | Stack |
|-------|-------|
| Backend | Java 21, Spring Boot 4.1.x, Spring Cloud Gateway |
| Data | PostgreSQL, PostGIS, Flyway, Redis |
| Messaging | Kafka, transactional outbox/inbox, DLTs |
| Media | MinIO/S3-compatible storage, ClamAV scanning |
| Web | React, Vite, TypeScript, Tailwind, Playwright |
| Mobile | Expo, React Native, TypeScript |
| Tooling | Gradle Kotlin DSL, pnpm workspace, Docker Compose |
| Observability | Prometheus, Grafana, Loki, Alertmanager, OpenTelemetry |
| Security/Supply chain | gitleaks, Trivy, CodeQL gate, Dependabot, SBOMs |

## Repository Structure

| Path | Purpose |
|------|---------|
| [`services/`](https://github.com/ADBERILGEN35/parkio/tree/api/services/) | Spring Boot microservices |
| [`frontend/`](https://github.com/ADBERILGEN35/parkio/tree/api/frontend/) | Web app, phone app (`apps/mobile-v2`), shared TypeScript packages |
| [`docker/`](https://github.com/ADBERILGEN35/parkio/tree/api/docker/) | Local and hosted-beta Compose stack |
| [`scripts/`](https://github.com/ADBERILGEN35/parkio/tree/api/scripts/) | Developer, deploy, preflight, backup, smoke scripts |
| [`docs/`](https://github.com/ADBERILGEN35/parkio/tree/api/docs/) | Architecture, operations, release, startup, brand docs |
| [`docs/startup/`](https://github.com/ADBERILGEN35/parkio/tree/api/docs/startup/) | Accelerator/investor/startup narrative package |
| [`docs/brand/`](https://github.com/ADBERILGEN35/parkio/tree/api/docs/brand/) | Brand, voice, visual identity, copy guidance |
| [`web/marketing/`](https://github.com/ADBERILGEN35/parkio/tree/api/web/marketing/) | The landing page <https://parkio.dev> |
| [`docs/design/`](https://github.com/ADBERILGEN35/parkio/tree/api/docs/design/) | Drafts of the first landing page (history) and the design file of the phone app |
| [`docs/certification/`](https://github.com/ADBERILGEN35/parkio/tree/api/docs/certification/) | Certification reports of July 2026 (history) |
| [`benchmarks/`](https://github.com/ADBERILGEN35/parkio/tree/api/benchmarks/) | k6 smoke/load harness |
| [`tools/`](https://github.com/ADBERILGEN35/parkio/tree/api/tools/) | Operational utilities such as DLT redrive |
| [`platform/`](https://github.com/ADBERILGEN35/parkio/tree/api/platform/) | Service-agnostic infrastructure helpers only |

## Quick Start

Start from the branch `api`, and open pull requests into `api`. `master` is only the default branch for scheduled workflows.

```bash
git clone -b api https://github.com/ADBERILGEN35/parkio.git
```

### Prerequisites

- JDK 21
- Docker Desktop or Docker Engine with Compose v2
- Node.js 24.15 or later (`.node-version`) and Corepack
- pnpm version pinned by [`frontend/package.json`](https://github.com/ADBERILGEN35/parkio/blob/api/frontend/package.json)

### Backend Build

```bash
./gradlew build
./gradlew integrationTest
```

`build` runs unit tests and does not require Docker. `integrationTest` runs
Testcontainers suites; add `-Pparkio.integrationTest.requireDocker=true` when a
Docker-backed run must fail instead of skip.

### Frontend Build

```bash
cd frontend
corepack pnpm install
corepack pnpm -r typecheck
corepack pnpm -r lint
corepack pnpm -r test
corepack pnpm -r build
```

If workspace-level test orchestration hangs in a local WSL/Windows environment,
run package-level tests:

```bash
corepack pnpm --filter @parkio/api-client test
corepack pnpm --filter @parkio/web test
corepack pnpm --filter @parkio/mobile-v2 test
```

### Local Stack

```bash
cd docker
cp .env.example .env          # then set PARKIO_JWT_PRIVATE_KEY_PEM in it
docker compose -f docker-compose.yml -f docker-compose.apps.yml up -d --build
```

[How to make that key](https://github.com/ADBERILGEN35/parkio/blob/api/docker/BETA_RUNBOOK.md#generate-the-jwt-signing-key-required). With Docker Desktop add `--scale node-exporter=0` to the last line: the host
exporter needs a Linux host, and there it stops the whole start.

Read [docker/README.md](https://github.com/ADBERILGEN35/parkio/blob/api/docker/README.md) before running the full stack. It
documents required secrets, service ports, health checks, the hosted beta overlay and
its proxy, and common troubleshooting.

## Development

Common commands:

| Command | Purpose |
|---------|---------|
| `./gradlew build` | Compile and unit-test backend services |
| `./gradlew integrationTest` | Run backend integration suites |
| `./gradlew :services:<service>:test` | Test one backend service |
| `./gradlew :services:<service>:bootRun` | Run one backend service |
| `cd frontend && corepack pnpm -r typecheck` | Typecheck frontend workspace |
| `cd frontend && corepack pnpm --filter @parkio/web dev` | Start web app |
| `cd frontend && corepack pnpm --filter @parkio/web exec playwright test` | Run web e2e |
| `scripts/preflight-hosted-beta.sh` | Validate hosted-beta env before deploy |

Contributor rules live in [CONTRIBUTING.md](CONTRIBUTING.md) and
[`docs/ai-context/`](https://github.com/ADBERILGEN35/parkio/tree/api/docs/ai-context/).

## Production

One machine with Docker Compose, behind Caddy. Its guide is the
[Hosted Beta Runbook](https://github.com/ADBERILGEN35/parkio/blob/api/HOSTED-BETA-RUNBOOK.md).

- What ran, and since when: [docs/releases](https://github.com/ADBERILGEN35/parkio/blob/api/docs/releases/README.md).
- Making a release: [Production release](https://github.com/ADBERILGEN35/parkio/blob/api/docs/operations/production-release-runbook.md).
- In an incident: [Operations](https://github.com/ADBERILGEN35/parkio/blob/api/docs/operations/README.md).

## Roadmap

| Horizon | Focus |
|---------|-------|
| Now | The map is open, registration is closed; shared places become more reliable |
| Next | The phone app, and more places on the map |
| Later | New data sources; a second machine, managed databases and what else a public launch needs |

## Documentation Index

| Need | Start here |
|------|------------|
| Product overview | [Startup README](https://github.com/ADBERILGEN35/parkio/blob/api/docs/startup/README.md) |
| Architecture map | [Architecture README](https://github.com/ADBERILGEN35/parkio/blob/api/docs/architecture/README.md) |
| Service boundaries | [Service Boundaries](https://github.com/ADBERILGEN35/parkio/blob/api/docs/ai-context/03-service-boundaries.md) |
| Security model | [Security Guidelines](https://github.com/ADBERILGEN35/parkio/blob/api/docs/ai-context/07-security-guidelines.md) |
| Event transport | [Kafka Transport](https://github.com/ADBERILGEN35/parkio/blob/api/docs/architecture/kafka-transport.md) |
| Observability | [Observability Metrics](https://github.com/ADBERILGEN35/parkio/blob/api/docs/architecture/observability-metrics.md) |
| Operations and incidents | [Operations](https://github.com/ADBERILGEN35/parkio/blob/api/docs/operations/README.md) |
| Production | [Hosted Beta Runbook](https://github.com/ADBERILGEN35/parkio/blob/api/HOSTED-BETA-RUNBOOK.md) |
| Releases | [Releases](https://github.com/ADBERILGEN35/parkio/blob/api/docs/releases/README.md) |
| Brand and copy | [Brand docs](https://github.com/ADBERILGEN35/parkio/tree/api/docs/brand/) |
| Landing page and waiting list | [`web/marketing`](https://github.com/ADBERILGEN35/parkio/tree/api/web/marketing/), [how it is put online](https://github.com/ADBERILGEN35/parkio/blob/api/docs/releases/MARKETING-SOURCE-DEPLOYMENT.md) |
| Phone app | [`frontend/apps/mobile-v2`](https://github.com/ADBERILGEN35/parkio/blob/api/frontend/apps/mobile-v2/README.md) |

## Contributing

Parkio is not yet accepting broad public contribution intake as an open-source
project because a final license has not been selected. Documentation, issue
reports, and private review are still welcome.

Before contributing, read:

- [CONTRIBUTING.md](CONTRIBUTING.md)
- [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)
- [SUPPORT.md](SUPPORT.md)
- [SECURITY.md](SECURITY.md)
- [CODEOWNERS](CODEOWNERS)

## Security

Do not open public issues for vulnerabilities. Follow [SECURITY.md](SECURITY.md).

Security-relevant documentation:

- [Security Guidelines](https://github.com/ADBERILGEN35/parkio/blob/api/docs/ai-context/07-security-guidelines.md)
- [Security Boundaries](https://github.com/ADBERILGEN35/parkio/blob/api/docs/operations/security-boundaries.md)
- [Supply Chain Security](https://github.com/ADBERILGEN35/parkio/blob/api/docs/operations/supply-chain-security.md)

## License

No open-source license has been selected yet. See [LICENSE](LICENSE).

Until the maintainer replaces that file with an explicit open-source license,
the repository should be treated as source-visible for review only, not as a
permissively reusable open-source package.

## FAQ

**Is Parkio live?**

Yes, at <https://app.parkio.dev>. Everybody can use the map of car parks. New
accounts are closed for now; <https://parkio.dev> has a waiting list.

**Is this a parking payment app?**

No. Parkio is a parking intelligence layer focused on availability, freshness,
trust, verification, and parking context.

**Does Parkio decide whether parking is legal?**

No. Parkio can carry user-reported legal/risk context and moderation signals,
but it is not a legal authority and does not guarantee a spot is legal or safe.

**Can I run it locally?**

Yes. Use the Gradle, pnpm, and Docker Compose commands above. The full stack is
heavier than a simple demo because it mirrors the microservice topology.

**Is the repository production-ready?**

It runs in production on one machine, with a backup every night. When that machine is
away, Parkio is away. A public launch still lacks a second machine or managed
databases, a store for secrets, and tests at that scale.

**Why is there no final open-source license?**

License selection is a maintainer/legal decision. The repo now makes that status
explicit so reviewers do not mistake source visibility for reuse permission.
