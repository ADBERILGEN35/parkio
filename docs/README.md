# Parkio Documentation

This directory is the canonical map for Parkio architecture, operations,
releases, startup material, brand guidance, and contributor rules.

## First 10 Minutes

Read these in order if you are evaluating the project:

1. [Root README](../README.md) - what Parkio is and current maturity.
2. [Architecture Overview](architecture/README.md) - how the system is shaped.
3. [Hosted Beta Runbook](../HOSTED-BETA-RUNBOOK.md) - how it runs in production.
4. [Backup and restore: what is proven](operations/backup-restore-readiness.md) -
   an assessment of September 2026; its first lines name the gaps that are left. The other work that is open stands in
   the [issues](https://github.com/ADBERILGEN35/parkio/issues).
5. [Startup README](startup/README.md) - company, market, and roadmap package.

## Documentation Map

| Area | Start here | Purpose |
|------|------------|---------|
| Contributor rules | [ai-context/README.md](ai-context/README.md) | Architecture rules, service boundaries, API/database/event/security standards |
| Architecture | [architecture/README.md](architecture/README.md) | Gateway, services, data, messaging, storage, security, observability, deployment |
| Production | [../HOSTED-BETA-RUNBOOK.md](../HOSTED-BETA-RUNBOOK.md) | Deploy, rollback, backup, incident, and env guide |
| Operations | [operations/README.md](operations/README.md) | In an incident start there; every runbook, by topic |
| Administration | [operations/ADMIN-PANEL.md](operations/ADMIN-PANEL.md) | Admin RBAC, APIs, audit, SUPER_ADMIN bootstrap, web `/admin` |
| Account deletion by e-mail | [operations/account-deletion-by-email.md](operations/account-deletion-by-email.md) | Checking who asks, the one-shot command, reading its state |
| Releases | [releases/README.md](releases/README.md) | What ran in production and since when, records of the images |
| Phone app | [../frontend/apps/mobile-v2/README.md](../frontend/apps/mobile-v2/README.md) | The current app: running it, its architecture, release builds |
| Tests | [testing/WEB-EXACT-CANDIDATE-ACCEPTANCE.md](testing/WEB-EXACT-CANDIDATE-ACCEPTANCE.md) | The browser run against the images of a release |
| Startup | [startup/README.md](startup/README.md) | Executive summary, market, GTM, accelerator packages, roadmap |
| Brand | [brand/README.md](brand/README.md) | Voice, copy, UI principles. The colours are in [../PARKIO-DESIGN-BRIEF.md](../PARKIO-DESIGN-BRIEF.md) |

Kept as history: [certification](certification/FINAL-PRODUCTION-CERTIFICATION.md) and [RC1](releases/RC1-READINESS.md) (July
2026), [production readiness](architecture/production-readiness.md) and [Azure](azure/README.md) (August 2026),
[the first landing page](design/README.md), [the retired phone app](mobile-architecture.md).

## Authoritative Engineering Rules

Use [`ai-context/`](ai-context/) as the source of truth for code changes:

- [Project Overview](ai-context/00-project-overview.md)
- [Architecture Rules](ai-context/01-architecture-rules.md)
- [Domain Rules](ai-context/02-domain-rules.md)
- [Service Boundaries](ai-context/03-service-boundaries.md)
- [API Guidelines](ai-context/04-api-guidelines.md)
- [Database Guidelines](ai-context/05-database-guidelines.md)
- [Event Guidelines](ai-context/06-event-guidelines.md)
- [Security Guidelines](ai-context/07-security-guidelines.md)
- [Coding Standards](ai-context/08-coding-standards.md)

Service contracts belong in documentation, not shared domain code between
microservices.

## Status Language

- "Production" is what runs at <https://app.parkio.dev>, on one machine, with registration closed. Many names still say
  "hosted beta" (files, the profile of the preflight script): that is the same machine.
- "Public launch" has not happened.
- A page that describes a past state says so in its first lines ("Kept as history").
- Do not claim users, revenue, funding, partnerships, awards or production HA
  without evidence.
