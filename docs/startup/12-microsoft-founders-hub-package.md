# Microsoft Founders Hub Package

## Startup Description

Parkio is an early-stage parking intelligence platform that helps drivers find, share, verify, and manage real-world parking availability. It uses community contributions, photo evidence, verification, claims, reports, moderation, notifications, gamification, and Smart Return assistance to reduce parking uncertainty.

## Product Stage

- Web app: live at `app.parkio.dev`, on one machine at Google Cloud; registration is closed.
- Waiting list: open on `parkio.dev`.
- Public launch: not yet.
- Domain: `parkio.dev`.
- Users and retention: Not yet measured.
- Revenue and partnerships: none documented.

## Azure Credit Use Plan

Microsoft Founders Hub credits would help Parkio run staging and validation environments, move the data plane toward managed services, and leave the single machine before a public launch.

## Azure Services Mapping

- Azure VM: staging host.
- Azure Container Apps: managed service container path after the single machine.
- Azure Database for PostgreSQL **Flexible Server**: managed PostgreSQL/PostGIS path selected by [ADR-PP-01A](../architecture/adr/ADR-PP-01A-managed-postgresql.md) (**ACCEPTED WITH CONDITIONS**). Extension support and HA/PITR region/SKU proof remain PP-01B sandbox spikes; PP-01 implementation remains open; does not authorize public production GO or municipal production enablement.
- Azure Blob Storage: media object storage alternative.
- Azure Cache for Redis: managed Redis for rate limiting and runtime support.
- Azure Monitor: platform metrics and alerting.
- Application Insights: application telemetry and diagnostics.
- Azure Key Vault: secrets management and rotation.
- Azure Container Registry: image registry.
- Azure Communication Services: possible future communication channel if product requirements justify it.

## Why Azure Fits

Parkio's services are containerized and externally configured, which makes a gradual Azure migration plausible: start with a VM, then move stateless services to managed containers and stateful dependencies to managed Azure services as public-production blockers are addressed.

## 3-Month Plan

- Run a staging environment beside production.
- Open registration to a first small group from the waiting list.
- Measure activation, contribution, verification, claim, report, notification, retention, support, and reliability metrics.

## 6-Month Plan

- Expand to beta cohort 2 if cohort 1 validates local density.
- Move stateful services toward managed Azure services where practical.
- Improve secrets, monitoring, and incident process.
- Run load and security validation.

## 12-Month Plan

- Prepare public beta or production-hardening milestone based on measured retention, reliability, and community density.
- Validate monetization hypotheses without selling sensitive user location history.
- Build repeatable deployment and evidence-capture processes.

## Why Microsoft Support Helps

Parkio's current gap is moving from one machine to managed infrastructure. Azure credits and founder support would reduce the cost of realistic staging/beta environments, managed data services, observability, and security validation.

## Honest Current Metrics

- Active users: Not yet measured.
- Revenue: none documented.
- Retention: Not yet measured.
- Partnerships: none documented.
- Live demo URL: https://app.parkio.dev/explore
- GitHub repo: https://github.com/ADBERILGEN35/parkio
