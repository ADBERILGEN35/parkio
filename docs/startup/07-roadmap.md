# Roadmap

## Stage 0: Release Candidate (done, July 2026)

`v1.0.0-rc1`: the application with its release documentation and runbooks.

## Stage 1: Running in Production (done)

- One machine, the domains `parkio.dev`, `app.parkio.dev` and `api.parkio.dev`.
- Releases by pinned images, a backup every night, alerts.
- The map of car parks is open to everybody; registration is closed, the waiting list is open.

Still open from this stage: the phone app in the app stores.

## Stage 2: Beta Cohort 1

Goal: controlled validation in one constrained geography.

Focus:

- Registration and login.
- Upload photo and create spot.
- Nearby discovery.
- Spot detail and photo access.
- Verify and claim.
- Reports and moderation queue.
- Notifications.
- Smart Return only after operator smoke.

Metrics:

- Not yet measured.

Decision gate:

- Continue only if spot quality, tester support burden, and early retention justify expansion.

## Stage 3: Beta Cohort 2

Goal: expand carefully after cohort 1 shows useful local density.

Focus:

- More testers or a second nearby geography.
- Reliability under higher contribution volume.
- Moderation capacity.
- Notification quality.
- Mobile device coverage.
- Early retention signals.

Metrics:

- Not yet measured.

## Stage 4: Public Beta

Public beta requires stronger operational proof:

- Managed or hardened data backups.
- Security review beyond static CI gates.
- Load/performance evidence.
- Final legal and privacy copy.
- Account/data deletion policy and workflow.
- Support and incident process.

## Stage 5: Production Hardening

Public production blockers from repo evidence:

- Managed HA PostgreSQL/PostGIS with PITR.
- Managed Kafka or replicated broker setup.
- Secrets manager and rotation.
- CD with rollback and approval.
- Alerting and on-call process.
- Production-scale load and security testing.
- Mobile device certification completion.

## Product Roadmap

- Validate beta user journey.
- Improve spot quality and trust signals.
- Tune gamification and trust scoring with real data.
- Validate Smart Return usefulness.
- Improve beta feedback loops.
- Prepare public landing page at `parkio.dev`.
- Build future premium/partner hypotheses only after measured usage.
