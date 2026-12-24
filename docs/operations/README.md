# Operations

How Parkio runs in production and what to do when something is wrong. Production is one machine with Docker Compose. The guide
for the whole of it is [HOSTED-BETA-RUNBOOK.md](../../HOSTED-BETA-RUNBOOK.md).

## In an incident, start here

1. On the machine: `docker ps -a --filter name=parkio`. What is not running, or not healthy?
2. An alert came in: [alert-response-runbook.md](alert-response-runbook.md) says what each alert means and what to do first.
3. People report a fault and no alert came: [Incident Checklist](../../HOSTED-BETA-RUNBOOK.md#incident-checklist).
4. The table below has one page for each fault.
5. Data is lost or damaged: change nothing and read
   [Incident response while data recovery is blocked](disaster-recovery-runbook.md#incident-response-while-data-recovery-is-blocked).
   Production refuses a restore and a rollback.

How urgent it is and who decides: [incident-management.md](incident-management.md).

| Fault | Page |
|---|---|
| Nobody can sign in | [auth-outage](runbooks/auth-outage.md) |
| The map and the spots do not load | [parking-database-outage](runbooks/parking-database-outage.md) |
| The search on the map is slow | [nearby-search-latency](runbooks/nearby-search-latency.md) |
| Sharing, claiming or saving fails | [mutation-failure-rate](runbooks/mutation-failure-rate.md) |
| Photos cannot be sent or seen | [minio-outage](runbooks/minio-outage.md) |
| Requests fail or everyone is refused, and Redis is down or full | [redis-outage](runbooks/redis-outage.md) |
| Notifications, points or reviews come late or not at all | [kafka-outage-or-lag](runbooks/kafka-outage-or-lag.md) |
| A service does not start after a release | [flyway-migration-failure](runbooks/flyway-migration-failure.md) |
| Requests wait for a database connection | [connection-pool-exhaustion](runbooks/connection-pool-exhaustion.md) |
| The disk is full | [storage-exhaustion](runbooks/storage-exhaustion.md) |
| A password, key or certificate has expired or leaked | [secret-expiration](runbooks/secret-expiration.md) |
| Somebody has seen data that is not theirs | [security-privacy-incident](runbooks/security-privacy-incident.md) |
| Something was counted twice | [duplicate-processing](runbooks/duplicate-processing.md) |
| The decision engine publishes something wrong | [decision-authority-anomaly](runbooks/decision-authority-anomaly.md) |
| The background jobs of the decision engine fall behind | [shadow-job-backlog](runbooks/shadow-job-backlog.md) |
| Their numbers look wrong | [calibration-failure](runbooks/calibration-failure.md), [exposure-latency-regression](runbooks/exposure-latency-regression.md), [fraud-distribution-anomaly](runbooks/fraud-distribution-anomaly.md), [replay-mismatch](runbooks/replay-mismatch.md), [reward-shadow-anomaly](runbooks/reward-shadow-anomaly.md) |

## Work on the machine

Before any command that starts or makes a container: a root shell, the env file, the sign-in at the registry and a rehearsal, all in
[Commands on the production host](../../HOSTED-BETA-RUNBOOK.md#commands-on-the-production-host).

| Page | For |
|---|---|
| [production-release-runbook.md](production-release-runbook.md) | A new version of the services and the web app |
| [host-restart-runbook.md](host-restart-runbook.md) | A planned restart of the machine |
| [kill-switch-catalogue.md](kill-switch-catalogue.md) | Switching a feature off or on: the name of each setting and what people notice |
| [rollback-runbook.md](rollback-runbook.md) | What can be taken back and what only goes forward |
| [hosted-beta-disk-cleanup.md](hosted-beta-disk-cleanup.md) | Room on the disk, without losing the way back |
| [minio-upgrade-runbook.md](minio-upgrade-runbook.md), [minio-ghcr-amd64.md](minio-ghcr-amd64.md) | A new version of the photo store, and where its images come from |
| [edge-proxy-upgrade.md](edge-proxy-upgrade.md) | A new version of the proxy (Caddy), and the way back |
| [parking-database-upgrade-runbook.md](parking-database-upgrade-runbook.md) | New versions of PostgreSQL and PostGIS for the parking database, and the way back |
| [infrastructure-images.md](infrastructure-images.md) | The images that Parkio does not build: the weekly report, and a new version of one |
| [media-storage-account.md](media-storage-account.md) | The account of media-service in the photo store and its password |
| [registry-pull-recovery.md](registry-pull-recovery.md) | Images that cannot be fetched, and copies of them |
| [gmp-release-pins.md](gmp-release-pins.md) | The files that pin each image by its digest |
| [runtime-sizing.md](runtime-sizing.md) | Memory and processors of each container |
| [container-hardening-inventory.md](container-hardening-inventory.md), [nonroot-volume-migration.md](nonroot-volume-migration.md) | The rights of each container, and services that no longer run as root |
| [web-same-origin-api.md](web-same-origin-api.md) | The API under the address of the web app |
| [ADMIN-PANEL.md](ADMIN-PANEL.md) | The first administrator, roles and the admin pages |
| [vps-hosted-beta-checklist.md](vps-hosted-beta-checklist.md) | An installation of your own on a new host |

## Alerts and messages

| Page | For |
|---|---|
| [alerting.md](alerting.md) | How an alert reaches a person, silences, the heartbeat |
| [alert-response-runbook.md](alert-response-runbook.md) | Each alert: what it means, what to do |
| [slack-biz-notifications.md](slack-biz-notifications.md), [waitlist-slack-notifications.md](waitlist-slack-notifications.md) | Messages about registrations and the waiting list; open work: [waitlist-slack-follow-ups.md](waitlist-slack-follow-ups.md) |
| [REAL-SLACK-ACCEPTANCE-AUTHORIZATION.md](REAL-SLACK-ACCEPTANCE-AUTHORIZATION.md), [alerting-live-backup-stale-acceptance.md](alerting-live-backup-stale-acceptance.md) | Tests that send real messages to the team's channel: only with the owner's yes |

## Backup and recovery

| Page | For |
|---|---|
| [backup-runbook.md](backup-runbook.md) | The nightly backup: schedule, check, a failed run |
| [backup-restore.md](backup-restore.md) | What is saved and what is not |
| [backup-restore-readiness.md](backup-restore-readiness.md) | What has been proven about it, and the gaps |
| [backup-dated-acceptance.md](backup-dated-acceptance.md) | How one backup is accepted, with its records |
| [disaster-recovery-runbook.md](disaster-recovery-runbook.md) | The machine or its data is lost. A restore in production is still refused |
| [disaster-recovery.md](disaster-recovery.md) | The scenarios and their order |
| [restore-runbook.md](restore-runbook.md) | A restore, step by step, on an installation where it is allowed |
| [restore-drill-01-isolated-database.md](restore-drill-01-isolated-database.md) | A test restore of a real backup on a host of its own |
| [dlq-redrive-runbook.md](dlq-redrive-runbook.md) | Events that were put aside, and how to send them again |
| [production-recovery-coverage-design.md](production-recovery-coverage-design.md), [recovery-evidence-contract.md](recovery-evidence-contract.md), [erasure-evidence-key-custody.md](erasure-evidence-key-custody.md), [restore-safe-preflight.md](restore-safe-preflight.md), [n02-gcs-evidence-adapter-design.md](n02-gcs-evidence-adapter-design.md), [n02-gcs-evidence-store-compatibility.md](n02-gcs-evidence-store-compatibility.md) | The design that a restore in production waits for: deleted accounts must stay deleted |

## Features

| Page | For |
|---|---|
| [spot-moderation-lifecycle-runbook.md](spot-moderation-lifecycle-runbook.md) | The way of a spot from the photo to the map |
| [parking-session-stale-runbook.md](parking-session-stale-runbook.md) | Parking sessions that nobody has ended; load: [parking-session-performance.md](parking-session-performance.md), indexes: [parking-session-indexes-concurrent.md](sql/parking-session-indexes-concurrent.md) |
| [municipal-parking-source-runbook.md](municipal-parking-source-runbook.md) | The data of the cities: sources, alerts, switches |
| [municipal-open-data-egress.md](municipal-open-data-egress.md) | Cities that cannot be reached from the machine |
| [municipal-registry-review-runbook.md](municipal-registry-review-runbook.md) | Checking which entries of two sources are the same place |
| [izmir-admin-boundary-asset-runbook.md](izmir-admin-boundary-asset-runbook.md) | The outline of İzmir for the map data |
| [outcome-validation-runbook.md](outcome-validation-runbook.md) | The job that compares decisions with what happened |
| [account-deletion-by-email.md](account-deletion-by-email.md) | Somebody asks by e-mail for the deletion of their account |
| [waitlist-registration-opens.md](waitlist-registration-opens.md) | The mail to the waiting list on the day registration opens |

## Rules and expectations

| Page | For |
|---|---|
| [reliability-guide.md](reliability-guide.md) | What each service needs, and what happens when it is missing |
| [service-criticality.md](service-criticality.md), [critical-user-journeys.md](critical-user-journeys.md) | Which service matters most, and what people do with it |
| [slo-sli-catalogue.md](slo-sli-catalogue.md), [error-budget-policy.md](error-budget-policy.md) | Measured quality and its proposed targets |
| [gateway-timeout-governance.md](gateway-timeout-governance.md) | How long the gateway waits for each service |
| [performance-capacity.md](performance-capacity.md), [capacity-and-load-plan.md](capacity-and-load-plan.md) | Load tests and their numbers |
| [database-migration-policy.md](database-migration-policy.md) | Rules for a change of a database |
| [mobile-release-policy.md](mobile-release-policy.md) | Releases of the phone app |
| [progressive-delivery.md](progressive-delivery.md), [release-readiness-checklist.md](release-readiness-checklist.md), [production-readiness-review-template.md](production-readiness-review-template.md) | Stages and forms for a larger change |

## Tests, CI and security

| Page | For |
|---|---|
| [ci-gate.md](ci-gate.md) | The one check that a pull request needs |
| [workflow-security.md](workflow-security.md), [supply-chain-security.md](supply-chain-security.md) | Rules for workflows, and proof of where an image comes from |
| [security-boundaries.md](security-boundaries.md), [security-operational-readiness.md](security-operational-readiness.md) | What can be reached from outside, and the checks for it |
| [runtime-validation.md](runtime-validation.md) | The whole system started in CI |
| [staging-verification-runbook.md](staging-verification-runbook.md), [staging-environment-model.md](staging-environment-model.md) | Backup, restore and checks on a local stack |
| [shared-staging-verification-runbook.md](shared-staging-verification-runbook.md) | The same with a restored copy; forms: [sign-off](evidence/shared-staging-signoff-template.md), [waiver](evidence/shared-staging-waiver-template.md) |
| [real-e2e-account-rotation.md](real-e2e-account-rotation.md) | The test accounts of the browser runs |

## Records

What was planned, tried or decided at one time. **Do not follow their commands**: names, images and addresses have changed.

- Releases of July 2026: [parking-session-rc-manifest-2026-07-25.md](parking-session-rc-manifest-2026-07-25.md),
  [parking-session-tag-rollout-2026-07-25.md](parking-session-tag-rollout-2026-07-25.md),
  [parking-session-rollout-evidence-2026-07-25.md](parking-session-rollout-evidence-2026-07-25.md),
  [rc6-critical-remediation-2026-07-27.md](rc6-critical-remediation-2026-07-27.md),
  [parking-photo-moderation-rc7-release-2026-07-27.md](parking-photo-moderation-rc7-release-2026-07-27.md),
  [mobile-v2-hosted-beta-rc7-device-smoke.md](mobile-v2-hosted-beta-rc7-device-smoke.md)
- Readiness work of July 2026: [wp-06-01](wp-06-01-operational-readiness-production-governance.md),
  [wp-06-02](wp-06-02-staging-verification-backup-restore-runtime-baseline.md),
  [wp-06-02a](wp-06-02a-staging-verification-closure.md),
  [wp-06-02a-1](wp-06-02a-1-application-verification-closure-patch.md),
  [wp-06-02b](wp-06-02b-shared-staging-signoff-restored-database-verification.md),
  [wp-06-02b-1](wp-06-02b-1-evidence-finalization-signoff-preparation.md),
  [wp-06-02b-2](wp-06-02b-2-final-state-reexecution-signoff-gate.md)
- The installation on Azure of August 2026: [HOSTED-BETA-INFRASTRUCTURE-PLAN.md](HOSTED-BETA-INFRASTRUCTURE-PLAN.md),
  [invite-production-foundation.md](invite-production-foundation.md),
  [invite-production-pre-cutover-checklist.md](invite-production-pre-cutover-checklist.md),
  [invite-production-cutover-runbook.md](invite-production-cutover-runbook.md),
  [invite-production-rollback-runbook.md](invite-production-rollback-runbook.md),
  [invite-production-resource-budget.md](invite-production-resource-budget.md),
  [invite-production-runner.md](invite-production-runner.md),
  [INVITE-BACKUP-TEXTFILE-METRICS.md](INVITE-BACKUP-TEXTFILE-METRICS.md),
  [managed-parking-flyway-baseline.md](managed-parking-flyway-baseline.md)
- Logs to New Relic, switched off: [new-relic-log-pilot.md](new-relic-log-pilot.md),
  [new-relic-real-pilot-2026-09-21.md](new-relic-real-pilot-2026-09-21.md),
  [new-relic-log-continuous-operation.md](new-relic-log-continuous-operation.md)
- Work on backup and recovery that is done: [fu1-post-install-backup-acceptance.md](fu1-post-install-backup-acceptance.md),
  [backup-restore-follow-ups.md](backup-restore-follow-ups.md),
  [backup-offsite-uploaded-receipt-follow-up.md](backup-offsite-uploaded-receipt-follow-up.md),
  [recovery-persist-slice.md](recovery-persist-slice.md),
  [f25-operational-state-backup-gap-matrix.md](f25-operational-state-backup-gap-matrix.md),
  [f27-production-recovery-coverage-design-matrix.md](f27-production-recovery-coverage-design-matrix.md),
  [n02-gcs-provider-acceptance-plan.md](n02-gcs-provider-acceptance-plan.md)
- Security findings and investigations: [security-findings-2026-07-25.md](security-findings-2026-07-25.md),
  [security-findings-2026-10-06.md](security-findings-2026-10-06.md),
  [security-findings-2026-10-08.md](security-findings-2026-10-08.md),
  [codeql-2877ec81-findings.md](codeql-2877ec81-findings.md),
  [f31-repeat-action-controls.md](f31-repeat-action-controls.md),
  [f38r-analytics-snapshot-concurrency.md](f38r-analytics-snapshot-concurrency.md)
- Single steps of September to December 2026 that are done: [ordered-release-108-109.md](ordered-release-108-109.md),
  [web-map-guard-civo-install.md](web-map-guard-civo-install.md),
  [ispark-closed-occupancy-later-release.md](ispark-closed-occupancy-later-release.md),
  [waitlist-slack-release-package.md](waitlist-slack-release-package.md),
  [r01-host-verify-operator.md](r01-host-verify-operator.md),
  [legacy-policy-reset.md](legacy-policy-reset.md)

## See also

[docs/releases](../releases/README.md): what ran in production and when ·
[docs/architecture](../architecture/README.md): how the system is built ·
[observability-metrics.md](../architecture/observability-metrics.md): every metric
