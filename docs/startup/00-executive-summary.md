# Parkio Executive Summary

Parkio is a community-powered parking intelligence platform that helps drivers find, share, verify, and manage real-world parking availability. Drivers contribute parking spots with photos and structured context; the platform supports discovery, verification, claiming, reports, moderation, trust signals, notifications, and Smart Return assistance. Parkio runs at https://app.parkio.dev, on one machine. The map of car parks is open to everybody. Registration is closed; the waiting list is on https://parkio.dev. The phone app is not in the app stores yet, and there has been no public launch.

## Problem

Drivers can navigate to a destination, but they still do not reliably know whether a nearby parking spot is available, legal, recent, and suitable for their vehicle. The result is circling, uncertainty, wasted time, and local parking knowledge that disappears instead of becoming useful to the next driver.

## Solution

Parkio turns real driver observations into structured parking intelligence. A user can upload a spot photo, add location and parking context, discover nearby spots, verify availability, claim a spot after parking, report inaccurate or unsafe data, and build trust through contribution history. Moderation and an automatic photo check support data quality without pretending every community signal is final.

## Target Users

- Primary users: drivers who repeatedly search for parking in dense urban, campus, commuter, or visitor-heavy areas.
- Early adopters: drivers willing to contribute real spot observations and beta testers who can give structured feedback.
- Initial market focus: one constrained geography, TBD, where spot density and community participation can be measured before expansion.

## Current Stage

| Area | Status |
| --- | --- |
| Web app | Live at `app.parkio.dev`; the map is open to everybody, registration is closed |
| Waiting list | Open on `parkio.dev` |
| Phone app | Not in the app stores yet |
| Public launch | Not yet |
| Users, revenue, retention | Not yet measured |

It runs on one machine with a backup every night. What a public launch still needs stands under "Honest Limitations".

## Product Readiness

The repository contains real backend domain logic, REST APIs, Kafka/outbox/inbox flows, Flyway schemas, media scanning, moderation, gamification, notifications, analytics, observability, React web, Expo mobile, CI, security scanning, and real-stack E2E wiring. Releases and what ran since when are recorded in `docs/releases/`.

## Technical Credibility

Parkio is built as a service-owned microservice platform using Java 21, Spring Boot 4.1.x, Spring Cloud Gateway, PostgreSQL/PostGIS, Kafka, Redis, MinIO/S3-compatible storage, ClamAV, Prometheus, Grafana, Loki, Alertmanager, React/Vite, and Expo React Native. The value of this architecture is not complexity for its own sake: it gives the beta a credible path for geospatial search, media safety, event-driven trust/moderation workflows, observability, and future managed-cloud migration.

## What Cloud Credits or Startup Support Unlock

- A staging environment beside production.
- Managed PostgreSQL/PostGIS, object storage, and a safer event-streaming path.
- Secrets management, alerting, logs, backup/restore validation, and runtime monitoring.
- Email and push-provider validation.
- Load, security, and reliability testing before public beta.
- A measured beta cohort that can produce real activation, contribution, retention, and support data.

## Honest Limitations

- Registration is closed, so there are no user numbers yet.
- Everything runs on one machine, without a standby.
- A public launch still needs: managed HA data plane, secrets manager, on-call process, and production-scale load/security testing.
- The phone app is not in the app stores yet.
- The legal pages wait for a legal review.
- Market size, traction, revenue, retention, conversion, and willingness to pay are not yet measured.
