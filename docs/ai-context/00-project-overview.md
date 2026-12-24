# 00 — Project Overview

Parkio is a **microservice-first parking spot sharing platform**. It runs at
https://app.parkio.dev, on one machine: the map of car parks is open to everybody,
registration is closed.

## Core concept

Users upload photos of empty parking spots. Each submission carries:

- **Automatic location** (captured from device), with **optional manual correction**.
- **Description** (free text).
- **Vehicle fit** (which vehicle sizes the spot accommodates).
- **Parking context** (street, lot, private, etc.).
- **Legal status** (legal / uncertain / illegal or risky) and any violation-risk reasons.

Users **earn points**:

- A **small** amount when the spot is published.
- A **larger** amount after the spot is **verified** or **successfully claimed** by
  another user.

Progression and reliability are tracked by:

- **Level** — follows from the points.
- **Trust Score** — long-term reliability of a contributor.

See [`02-domain-rules.md`](02-domain-rules.md) for exact rules.

## Services (Gradle modules under `services/`)

| Service                 | Port | Responsibility                                      |
|-------------------------|------|-----------------------------------------------------|
| `gateway-service`       | 8080 | API gateway / edge routing (Spring Cloud Gateway).  |
| `auth-service`          | 8081 | Authentication, authorization, token issuance.      |
| `user-service`          | 8082 | User profiles and accounts.                         |
| `parking-service`       | 8083 | Parking spots, availability, claims (core domain).  |
| `media-service`         | 8084 | Photo upload & serving (MinIO/S3).                  |
| `gamification-service`  | 8085 | Points, level, trust score, ranking.                |
| `notification-service`  | 8086 | Push, email, in-app notifications.                  |
| `moderation-service`    | 8087 | Content moderation, reporting, penalties.           |
| `ai-validation-service` | 8088 | Automatic check of each shared photo.               |
| `analytics-service`     | 8089 | Event ingestion and analytics aggregation.          |

## Shared infrastructure module

`platform/parkio-platform` is a plain Java 21 library used by backend services
for infrastructure plumbing only. It currently owns shared header/MDC constants,
the Kafka `EventEnvelope` transport record, the standard `ApiError` envelope, and
Kafka trace-context helpers. It is intentionally not a Spring Boot
auto-configuration starter.

The platform module must stay service-agnostic. It may contain constants,
transport envelopes, tracing helpers, metrics-name helpers, and test fixtures.
It must not contain aggregate roots, business use cases, repository entities,
service-specific request/response DTOs, service-specific event payloads, or
authorization decisions.

## Tech stack

- **Backend:** Java 21, Spring Boot 4.1.x, Spring Cloud, Gradle Kotlin DSL.
- **Data:** PostgreSQL + PostGIS (geospatial), Redis (rate limits, cooldowns, cache).
- **Messaging:** Kafka (asynchronous events).
- **Object storage:** MinIO / S3 (media).
- **Delivery:** Docker / Compose, on the local stack and in production.
- **Clients:** React web app (`frontend/apps/web`) and a native app with Expo
  (`frontend/apps/mobile-v2`, not in the app stores yet). `frontend/apps/mobile` is retired.

## Current state

This repository is **not scaffolding-only**. It contains real domain logic,
REST APIs, Kafka/outbox/inbox flows, Flyway schemas, security/session handling,
media upload and malware scanning, moderation, gamification, notification,
analytics, observability, frontend UX, CI, security scanning, and real-stack E2E
wiring.

It runs in production with real accounts, so treat a change of data, of an event or of
security as one that reaches people. Everything is on one machine, without a second copy of
a database that could take over; what else is missing is in
[backup-restore-readiness.md](../operations/backup-restore-readiness.md) and
[KNOWN-ISSUES.md](../releases/KNOWN-ISSUES.md).

When modifying code, do **not** assume a service is empty or safe to overwrite.
Read the relevant service README, `docs/architecture/*`, and the service's
existing tests before editing. Preserve existing security/session/media/outbox
patterns unless the task explicitly asks to change them.
