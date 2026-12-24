# Founder Notes

## Open Decisions

- Initial beta geography: TBD.
- License of the public repository: TBD.
- Monetization priority: TBD.
- Market sizing model: TBD.

## Assumptions

- `parkio.dev` is the primary domain.
- The landing page is at `parkio.dev`, the web app at `app.parkio.dev`.
- Production is one machine at Google Cloud (decided in November 2026).
- New accounts come over the waiting list on `parkio.dev`.
- Beta should start in one constrained geography.

## Main Risks

- Insufficient local user density.
- Bad or stale spot data reducing trust.
- Moderation workload growing faster than expected.
- Mobile runtime issues not caught by unit tests.
- Smart Return privacy expectations.
- Single-node beta infrastructure risk.
- Public-production claims being made too early.
- Legal/privacy copy not final before broader launch.

## What Must Be Validated With Real Users

- Whether drivers will upload spots at the moment they see them.
- Whether shared spots stay useful long enough to matter.
- Verification and claim rates.
- Report rate and false-positive rate.
- Trust/gamification motivation.
- Smart Return usefulness.
- Notification usefulness vs annoyance.
- Retention after first use.
- Willingness to pay.

## What Not To Overpromise

- Do not claim public launch.
- Do not claim open registration while it is closed.
- Do not claim users, revenue, partnerships, patents, press, or investor interest.
- Do not claim guaranteed parking availability.
- Do not claim municipal partnerships.
- Do not claim production-grade HA.
- Do not claim AI automatically determines legality or safety.

## Talking Points for AWS Activate

- The web app is live on one machine, with registration closed.
- The immediate need is cloud support for managed data services.
- AWS credits would be used for compute, RDS/PostGIS, S3, streaming, secrets, observability, email, staging, and validation.
- Business traction is not yet measured; the ask is to reach measured beta validation responsibly.
- Success means a live controlled beta, real usage data, and clearer public-beta readiness, not premature production claims.

## Talking Points for Microsoft Founders Hub

- Parkio can start on Azure VM infrastructure and move toward Azure Container Apps, Azure Database for PostgreSQL, Blob Storage, Azure Cache for Redis, Azure Monitor, Application Insights, and Key Vault as maturity increases.
- Azure support would help replace avoidable single-host risk with managed services after the first beta evidence is collected.

## Talking Points for Investors

- Parking availability is local, repeated, and high-friction.
- Parkio focuses on community-powered, photo-backed, verified parking intelligence.
- The technical foundation is substantially beyond a mockup.
- Current stage is pre-traction: live, with registration closed.
- The first business milestone is validating local density, retention, and data reliability.
- The honest risk is whether the contribution loop can reach enough density in one geography.

## Talking Points for Beta Testers

- There has been no public launch.
- Testers should expect rough edges and report issues.
- The most important flows are upload, discovery, verify, claim, report, notifications, and Smart Return when enabled.
- Do not upload unsafe, illegal, or private information.
- Report bad data and confusing UX with screenshots and trace IDs where possible.
