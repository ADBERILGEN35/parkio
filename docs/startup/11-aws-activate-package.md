# AWS Activate Package

## Startup Description

Parkio is an early-stage, community-powered parking intelligence platform that helps drivers find, share, verify, and manage real-world parking availability. It is mobile-first and privacy-conscious. The web app is live with registration closed.

## Product Summary

Drivers can share parking spots with photos and context, discover nearby spots, verify availability, claim spots after parking, report issues, and earn trust through contribution history. Parkio's first validation goal is to prove that community-powered parking observations can create useful local density in a constrained geography.

## Current Stage

- Web app: live at `app.parkio.dev`, on one machine at Google Cloud; registration is closed.
- Waiting list: open on `parkio.dev`.
- Public launch: not yet.
- Domain: `parkio.dev`.
- Business validation: traction, revenue, retention, and willingness to pay are not yet measured.

## Technical Architecture

- 9 Spring Boot microservices plus API gateway.
- Java 21, Spring Boot 4.1.x, Spring Cloud Gateway.
- PostgreSQL/PostGIS database-per-service model.
- Kafka event bus with outbox/inbox and DLT patterns.
- Redis for edge/runtime support.
- S3-compatible object storage for media.
- ClamAV media scanning.
- React web SPA.
- Expo React Native mobile app.
- Prometheus/Grafana/Loki/Alertmanager observability.
- Docker Compose on one machine.

## Why AWS Fits

Parkio's current beta risk is mostly infrastructure maturity, not missing application scaffolding. AWS can support the natural migration path from a single-host beta to managed compute, managed PostgreSQL/PostGIS, durable media storage, observability, secrets, email, and safer event streaming.

## How AWS Credits Would Be Used

- Host a staging environment and production.
- Run application containers on EC2 first, or ECS/ECR when ready for managed container operations.
- Move PostgreSQL/PostGIS workloads to RDS with backups and PITR when AWS is the landing zone.
  Per [ADR-PP-01A](../architecture/adr/ADR-PP-01A-managed-postgresql.md), **AWS RDS for PostgreSQL**
  is the **approved alternate** (Azure Flexible Server is primary). ADR acceptance does not close
  PP-01 or public production NO-GO.
- Store media in S3 with private buckets and signed access.
- Evaluate MSK or a managed Kafka-compatible alternative.
- Use ElastiCache for Redis if moving beyond single-host beta.
- Use CloudWatch for logs, metrics, alarms, and operational visibility.
- Use SES or equivalent for transactional email.
- Use Secrets Manager or SSM Parameter Store for secrets.
- Fund load, security, and reliability testing before public beta.

## Expected AWS Services

- EC2.
- ECS and ECR.
- RDS for PostgreSQL/PostGIS (ADR-PP-01A approved alternate).
- S3.
- MSK or managed Kafka-compatible streaming.
- ElastiCache for Redis.
- CloudWatch.
- SES.
- Secrets Manager or SSM Parameter Store.

## 3-Month Plan

- Run a staging environment beside production.
- Open registration to a first small group from the waiting list.
- Measure activation, upload, verification, claim, report, notification, retention, support, and uptime metrics.
- Decide whether the next AWS step is EC2 hardening or ECS/RDS/S3/MSK migration.

## 6-Month Plan

- Expand to beta cohort 2 only if cohort 1 shows useful density and reliability.
- Move critical data services toward managed AWS equivalents.
- Add stronger secret management and operational alerting.
- Run capacity and security validation.
- Prepare a public beta decision package.

## 12-Month Plan

- Operate a production-hardened beta or public beta if metrics and infrastructure are ready.
- Validate monetization options such as premium alerts, Smart Return, local partnerships, or privacy-safe analytics.
- Build repeatable deployment, rollback, incident, and evidence-capture processes.
- Expand only where community density and reliability are proven.

## Success After Credits

Success means that Parkio has accounts in use, measured product usage, reliable operational evidence, and a clear decision on whether to continue toward a public launch.

## Honest Current Metrics

- Active users: Not yet measured.
- Revenue: none documented.
- Retention: Not yet measured.
- Partnerships: none documented.
- Market size: TBD.
- Live demo: https://app.parkio.dev/explore

## Links and Placeholders

- Domain: `parkio.dev`.
- GitHub repo: https://github.com/ADBERILGEN35/parkio
- Demo URL: https://app.parkio.dev/explore
- Release docs: `docs/releases/`.
- Operations docs: `docs/operations/`.
