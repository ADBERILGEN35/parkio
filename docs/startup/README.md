# Parkio Startup Documentation

> Written in July 2026; the lines about the stage were corrected in December 2026. Check every status line before sending.

This directory is the startup/product-readiness source package for Parkio. It is intended for AWS Activate, Microsoft Founders Hub, Google for Startups, investor conversations, technical due diligence, beta communication, and future `parkio.dev` copy.

## Index

- [00 Executive Summary](00-executive-summary.md)
- [01 Vision and Mission](01-vision-and-mission.md)
- [02 Problem](02-problem.md)
- [03 Solution](03-solution.md)
- [04 Target Market](04-target-market.md)
- [05 Competitive Landscape](05-competitive-landscape.md)
- [06 Business Model](06-business-model.md)
- [07 Roadmap](07-roadmap.md)
- [08 Technical Overview](08-technical-overview.md)
- [09 Go To Market](09-go-to-market.md)
- [10 One-Pager](10-one-pager.md)
- [11 AWS Activate Package](11-aws-activate-package.md)
- [12 Microsoft Founders Hub Package](12-microsoft-founders-hub-package.md)
- [13 Landing Page Copy](13-landing-page-copy.md)
- [14 FAQ](14-faq.md)
- [15 Founder Notes](15-founder-notes.md)
- [Messaging Framework](messaging-framework.md)

## How To Use These Documents

- Use `messaging-framework.md` to keep pitch deck, landing page, and applications consistent.
- Use `10-one-pager.md` for short accelerator, cloud-credit, and founder-program applications.
- Use `11-aws-activate-package.md` for AWS Activate.
- Use `12-microsoft-founders-hub-package.md` for Microsoft Founders Hub.
- Use `13-landing-page-copy.md` as source copy for `parkio.dev`.
- Use `15-founder-notes.md` to keep conversations honest and prevent overclaiming.

## Canonical Positioning

Parkio is a community-powered parking intelligence platform that helps drivers find, share, verify, and manage real-world parking availability.

Stage: Parkio runs at https://app.parkio.dev, on one machine. The map of car parks is open to everybody. Registration is closed; the waiting list is on https://parkio.dev. The phone app is not in the app stores yet, and there has been no public launch.

Correct readiness language:

- Web app: live at `app.parkio.dev`, on one machine, with registration closed.
- Waiting list: open on `parkio.dev`.
- Phone app: not in the app stores yet.
- Public launch: not yet.

## Source of Truth

These startup docs summarize repository evidence. When technical status changes, update the underlying source docs first, then update this package.

Primary source materials:

- `README.md`
- `CHANGELOG.md`
- `docs/releases/README.md`
- `docs/operations/backup-restore-readiness.md`
- `docs/architecture/event-contracts.md`
- `docs/architecture/observability-metrics.md`
- `HOSTED-BETA-RUNBOOK.md`
- `docs/operations/security-boundaries.md`
- `frontend/apps/mobile-v2/README.md`
- `docs/ai-context/00-project-overview.md`
- `docs/ai-context/02-domain-rules.md`
- `docs/ai-context/07-security-guidelines.md`
- `services/parking-service/README.md`
- `docs/beta/play-store-listing.md`

## Source Audit Summary

- Product: community-powered parking spot sharing and parking intelligence.
- Core flows: upload spot, discover nearby spots, verify, claim, report, receive notifications, use Smart Return when enabled.
- Technical architecture: Java/Spring Boot microservices, gateway, Postgres/PostGIS, Kafka, Redis, S3-compatible media, React web, Expo mobile, observability stack.
- Readiness: the web app is live with registration closed; the phone app is not in the app stores yet.
- Public launch: not yet.
- Security posture: strong foundations; one machine, one env file for the secrets.
- Privacy posture: sensitive user data minimized, signed media URLs, EXIF stripping, Smart Return/location privacy caveats.
- Infrastructure: one machine at Google Cloud with Docker Compose, a backup every night, alerts, runbooks.
- Roadmap: open registration to small groups, measure, public launch only after production hardening.

## Update Before Applications

Before submitting AWS Activate, Microsoft Founders Hub, Google for Startups, investor, or press materials, update:

- GitHub repo URL.
- Demo URL.
- Contact email.
- Live deployment status.
- Beta geography.
- User metrics.
- Revenue metrics.
- Any cloud provider choice.
- Any accepted credits or program memberships.
- Any public legal/privacy URLs.

## Claims That Require Evidence

Do not claim any of the following unless repository or operational evidence is added:

- Live public launch.
- Live hosted beta.
- Active users.
- Paying customers.
- Revenue.
- Partnerships.
- Investor interest.
- Patents.
- Market size numbers.
- City coverage.
- AWS/Microsoft/Google acceptance.
- Production-grade HA.
- Account self-erasure.
