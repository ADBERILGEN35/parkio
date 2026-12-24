# Progressive Delivery Model

Documented stages for safe rollout. **No production canary automation** exists in
the repository; human approval required between stages.

## Stages

| Stage | Activity | Evidence |
|-------|----------|----------|
| 1 | Local verification | `./gradlew build`, compose smoke |
| 2 | CI verification | backend-ci, observability-validation |
| 3 | Ephemeral / integration | backend-integration (Testcontainers) |
| 4 | Staging / hosted-beta | runtime-validation, chaos-validation |
| 5 | Production deploy (zero authority expansion) | PRR + release checklist |
| 6 | Internal traffic | Operator-only validation |
| 7 | Small canary | **Requires explicit platform** — not automated |
| 8 | Monitored expansion | SLO/error-budget WATCH |
| 9 | Full rollout | DEPLOYED status |
| 10 | Post-rollout verification | Dashboards + smoke scripts |

## Authority-Affecting Changes (future WP)

Before any non-zero `canary-percentage` or scheduler enablement:

| Control | Requirement |
|---------|-------------|
| Scope | Documented cohort and blast radius |
| Default | Off until explicit enable |
| Max percentage | Capped in config review |
| Kill switch | [kill-switch-catalogue.md](kill-switch-catalogue.md) tested |
| Rollback owner | Named in PRR |
| Observation period | Minimum 24h BASELINING |
| Calibration evidence | WP-05 reports reviewed |
| SLO health | HEALTHY or WATCH only |
| Error budget | Not FREEZE_* |
| Incidents | No open SEV-1+ |
| Approval | Human PRR GO |

## WP-06.1 Guardrail

This work package does **not** implement stages 7–8 automation. Production is released by hand, one
service at a time, with images pinned by digest:
[production-release-runbook.md](production-release-runbook.md).
