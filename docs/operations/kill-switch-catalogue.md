# Kill Switch Catalogue

Which setting switches which part off, and what stops then. The defaults are those of the code; the env file of the machine
can set another value.

## Use a switch

What is set now, on the production host:

```bash
docker exec parkio-<service>-1 printenv <NAME>
```

Change the line in `/opt/parkio/docker/.env.azure-hosted-beta`, or add it. Then recreate the service, in the root shell of
[Commands on the production host](../../HOSTED-BETA-RUNBOOK.md#commands-on-the-production-host). A restart keeps the old value:

```bash
scripts/parkio-prod-compose.sh --dry-run up -d --no-build --no-deps --force-recreate <service> &&
  scripts/parkio-prod-compose.sh up -d --no-build --no-deps --force-recreate <service>
```

The service is away until its container is `healthy` again, one to two minutes. Switches without a service below belong to
parking-service.

`scripts/ci/test_runbook_settings.py` checks both directions: Compose passes every setting named here to the service, and
every on/off setting that the production files pass on is on this page.

## What users notice

| Variable | Recreate | Default | What happens |
|----------|----------|---------|--------------|
| `PARKIO_REGISTRATION_MODE` | auth-service | `closed` | `closed`: nobody can register (403 `REGISTRATION_CLOSED`). `invite`: only with an invitation. `open`: everybody ([what else that day needs](waitlist-registration-opens.md)). Existing accounts notice nothing |
| `PARKIO_ACCOUNT_ERASURE_ENABLED` | auth-service | `false` | `false`: deleting an account is refused (403 `ACCOUNT_ERASURE_DISABLED`), in the apps and for a [request by e-mail](account-deletion-by-email.md) |
| `PARKIO_PUBLIC_EXPLORE_ENABLED` | gateway-service, parking-service | `false` | `false`: visitors without an account get 401 instead of the car parks and the search for an address. The web app keeps the page: it goes only with a new image ([web-hosted-beta.release-bake.env](../../docker/web-hosted-beta.release-bake.env)) |
| `PARKIO_WAITLIST_ADMISSIONS_ENABLED` | gateway-service | `false` | `false`: signing up for the waiting list, and asking for the mail again, get 503 `WAITLIST_ADMISSIONS_DISABLED`. Confirming and leaving go on |
| `PARKIO_AI_VISION_PROVIDER` | ai-validation-service | `heuristic` | `claude` or `gemini` looks at the photos. `heuristic` looks at none: every spot waits for a moderator, for 30 minutes at most |
| `PARKIO_PUSH_DELIVERY_ENABLED` | notification-service | `true` | `false`: no push is sent and none is kept for later. The inbox goes on |
| `PARKIO_PUSH_DELIVERY_PROVIDER` | notification-service | `noop` | Only `expo` sends. `noop` drops every push without an error |
| `PARKIO_SMART_RETURN_ENABLED` | user-service, notification-service | `false` | `false`: the settings and plans of Smart Return get 404 `SMART_RETURN_DISABLED`; no question in the morning, no look for a place before the way home |
| `PARKIO_SMART_RETURN_SCHEDULER_ENABLED` | notification-service | `false` | `false`: the settings stay, the question and the look for a place stop |
| `PARKIO_PARKING_SESSION_REMINDERS_ENABLED`, `PARKIO_PARKING_SESSION_NOTIFICATION_ENABLED` | parking-service | `true` | Either one `false`: no reminder after 24 and 48 hours of an open parking session |
| `PARKIO_PARKING_SESSION_AUTO_COMPLETE_ENABLED` | parking-service | `true` | `false`: a parking session that nobody ends stays open instead of ending after 72 hours |
| `PARKIO_PARKING_SESSION_STALE_ENABLED` | parking-service | `true` | `false`: the reminders and the end after 72 hours stop together ([runbook](parking-session-stale-runbook.md)) |
| `PARKIO_MODERATION_APPEAL_WINDOW` | moderation-service, notification-service | `P30D` | `PT0S`: no new appeal is taken |
| `PARKIO_MODERATION_APPEAL_REVERSAL_ENABLED` | moderation-service | `true` | `false`: an accepted appeal gives no points and no trust back. A suspension is still lifted |
| `PARKIO_PARKING_SUSPENSION_END_OPEN_SPOTS` | parking-service | `true` | `false`: the spots of a suspended person stay until they end by themselves |
| `PARKIO_PARKING_MODERATION_CONFIRM_REJECTION_AFTER_END` | parking-service | `true` | `false`: when a moderator rejects a published spot that has already ended, its owner loses no points |
| `PARKIO_PARKING_VERIFICATION_SINGLE_REPORT_HIDES` | parking-service | `false` | `true`: one report hides a spot from the map, not only a second one |
| `PARKIO_SPA_RECOMMENDATIONS_ENABLED` | parking-service | `false` | `false`: suggestions near a destination get 404 `RECOMMENDATIONS_DISABLED` |
| `PARKIO_SPA_RANKING_ENABLED`, `PARKIO_SPA_RANKING_FAVOURITES_ENABLED` | parking-service | `false`, `true` (the production files: `false`) | Ranking `false`: the suggestions stand in the order of distance. Favourites `false`: they no longer count in the ranking |
| `PARKIO_SPA_SAVED_PLACES_ENABLED`, `PARKIO_SPA_FAVOURITES_ENABLED`, `PARKIO_SPA_RECENTS_ENABLED` | user-service | `false` | `false`: this list gets 404. What was saved stays |

## Decision & Authority (WP-05.5 / WP-05.8)

| Key | Env | Default | Scope | Recreate | Disable behavior |
|-----|-----|---------|-------|---------|------------------|
| `parkio.parking.decision.shadow-enabled` | `PARKIO_PARKING_DECISION_SHADOW_ENABLED` | `false` | Post-AI validation path | Yes | No shadow metrics/comparisons |
| `parkio.parking.decision.authority.enabled` | `PARKIO_PARKING_DECISION_AUTHORITY_ENABLED` | `false` | Controlled apply | Yes | Legacy path only |
| `parkio.parking.decision.authority.canary-percentage` | `PARKIO_PARKING_DECISION_AUTHORITY_CANARY_PERCENTAGE` | `0` | Cohort % | Yes | Zero authority apply |
| `parkio.parking.exposure-shadow.enabled` | `PARKIO_PARKING_EXPOSURE_SHADOW_ENABLED` | `false` | Nearby search request path | Yes | No shadow rerank metrics |
| `parkio.parking.exposure-shadow.sample-percent` | `PARKIO_PARKING_EXPOSURE_SHADOW_SAMPLE_PERCENT` | `10` | Sample rate when enabled | Yes | N/A when off |
| `parkio.parking.exposure-shadow.time-budget-millis` | `PARKIO_PARKING_EXPOSURE_SHADOW_TIME_BUDGET_MS` | `25` | Max shadow work per search | Yes | Hard cap when enabled |

**Verification:** `DecisionAuthoritySettings`, metrics
`parkio_parking_decision_authority_*`. Dashboard: `parkio-decision-authority.json`.

## Shadow Schedulers (WP-05.11–05.15)

| Key | Env | Default | Job class | In-flight |
|-----|-----|---------|-----------|-----------|
| `parkio.lifecycle.trust-shadow.enabled` | `PARKIO_TRUST_SHADOW_ENABLED` | `true` | Trust shadow scheduler | Completes current batch |
| `parkio.lifecycle.reward-shadow.enabled` | `PARKIO_REWARD_SHADOW_ENABLED` | `false` | Reward shadow scheduler | Completes current batch |
| `parkio.lifecycle.fraud-shadow.enabled` | `PARKIO_FRAUD_SHADOW_ENABLED` | `false` | Fraud shadow scheduler | Completes current batch |
| `parkio.lifecycle.calibration.enabled` | `PARKIO_CALIBRATION_ENABLED` | `false` | `ContinuousCalibrationJob` | REQUIRES_NEW per row |

## Operational Pipelines

| Key | Env | Default | Notes |
|-----|-----|---------|-------|
| `parkio.lifecycle.outcome-validation.enabled` | `PARKIO_OUTCOME_VALIDATION_ENABLED` | `true` | Ground-truth; not authority |
| `parkio.kafka.moderation-consumer.enabled` | `PARKIO_MODERATION_CONSUMER_ENABLED` | `true` | Disable pauses moderation ingest |
| `parkio.kafka.ai-validation-consumer.enabled` | `PARKIO_AI_VALIDATION_CONSUMER_ENABLED` | `true` | Disable pauses AI result ingest |

## Lifecycle

| Key | Env | Default | Risk if disabled |
|-----|-----|---------|------------------|
| `parkio.lifecycle.parking-expiry.enabled` | `PARKIO_PARKING_EXPIRY_ENABLED` | `true` | Stale spots remain visible |
| `parkio.lifecycle.moderation-timeout.enabled` | `PARKIO_MODERATION_TIMEOUT_ENABLED` | `true` | Spots stuck in moderation |

## Clean-up jobs

They delete old records. `…_ENABLED=false` stops a job, and the records stay. A job with `…_DRY_RUN` only counts while that is
`true`, the default. **What a job has deleted comes back only from a backup.**

| Deletes | After | Service | Variables | Default |
|---------|-------|---------|-----------|---------|
| Events that were sent | 7 days | the nine services with an outbox | `PARKIO_OUTBOX_RETENTION_ENABLED` | `true` |
| The ids of events that were processed | 30 days | the same nine | `PARKIO_INBOX_RETENTION_ENABLED` | `true` |
| Expired sign-ins | 30 days | auth-service | `PARKIO_REFRESH_TOKEN_RETENTION_ENABLED` | `true` |
| Readings of free spaces in car parks, at 04:00 UTC | 7 days | parking-service | `PARKIO_MUNICIPAL_OCCUPANCY_RETENTION_ENABLED`. It runs only after a backup that is not older than 36 hours (`PARKIO_MUNICIPAL_OCCUPANCY_RETENTION_REQUIRE_BACKUP_GATE`, `true`), and at the start too with `PARKIO_MUNICIPAL_OCCUPANCY_RETENTION_RUN_ON_STARTUP` (`false`) | `false` |
| Where somebody searched and which spots they opened | 30 days | parking-service | `PARKIO_LOCATION_LOG_RETENTION_ENABLED`, no dry run: the first run deletes | `false` |
| Parking sessions that have ended | 365 days | parking-service | `PARKIO_PARKING_SESSION_RETENTION_ENABLED`, no dry run: the first run deletes | `false` |
| Ended spots with their history and photos | 365 days | parking-service | `PARKIO_PARKING_RETENTION_ENDED_SPOTS_ENABLED`, `PARKIO_PARKING_RETENTION_ENDED_SPOTS_DRY_RUN` | dry run |
| Photos that never became a spot | 3 days | media-service | `PARKIO_MEDIA_UNATTACHED_CLEANUP_ENABLED` (`false` also keeps the photos of deleted spots), `PARKIO_MEDIA_UNATTACHED_CLEANUP_DRY_RUN` | dry run |
| Outcomes with their shadow rows; the shadow jobs keep to the period either way | 365 days | parking-service | `PARKIO_OUTCOME_HISTORY_RETENTION_ENABLED`, `PARKIO_OUTCOME_HISTORY_RETENTION_DRY_RUN` | dry run |
| Triggers that the outcome job has processed | 30 days | parking-service | `PARKIO_OUTCOME_TRIGGER_RETENTION_ENABLED`, `PARKIO_OUTCOME_TRIGGER_RETENTION_DRY_RUN` | dry run |
| Runs of the city updates, without the newest ones | 30 days | parking-service | `PARKIO_MUNICIPAL_SYNC_RUN_RETENTION_ENABLED`, `PARKIO_MUNICIPAL_SYNC_RUN_RETENTION_DRY_RUN` | dry run |
| Events set aside that somebody has acknowledged | 30 days | parking-service | `PARKIO_OUTBOX_DEADLETTER_RETENTION_ENABLED`, `PARKIO_OUTBOX_DEADLETTER_RETENTION_DRY_RUN` | dry run |
| The record of decisions | 365 days | parking-service | `PARKIO_DECISION_AUDIT_RETENTION_ENABLED`, `PARKIO_DECISION_AUDIT_RETENTION_DRY_RUN` | dry run |
| Calibration reports and what they were made from | 180 days | parking-service | `PARKIO_CALIBRATION_RETENTION_ENABLED`, `PARKIO_CALIBRATION_RETENTION_DRY_RUN` | dry run |
| Expired links for a new password | 30 days | auth-service | `PARKIO_AUTH_PASSWORD_RESET_TOKEN_RETENTION_ENABLED`, `PARKIO_AUTH_PASSWORD_RESET_TOKEN_RETENTION_DRY_RUN` | dry run |
| Expired invitations that nobody used | 30 days | auth-service | `PARKIO_AUTH_REGISTRATION_INVITE_RETENTION_ENABLED`, `PARKIO_AUTH_REGISTRATION_INVITE_RETENTION_DRY_RUN` | dry run |
| In audit rows about deleted accounts: the reason that an administrator typed ([ADMIN-PANEL.md](ADMIN-PANEL.md)) | 90 days | auth-service | `PARKIO_AUTH_ERASED_ACCOUNT_AUDIT_RETENTION_ENABLED`, `PARKIO_AUTH_ERASED_ACCOUNT_AUDIT_RETENTION_DRY_RUN` | dry run |
| Notices | 90 days | notification-service | `PARKIO_NOTIFICATION_RETENTION_ENABLED`, `PARKIO_NOTIFICATION_RETENTION_DRY_RUN` | dry run |
| The record of sent pushes | 30 days | notification-service | `PARKIO_NOTIFICATION_DELIVERY_ATTEMPT_RETENTION_ENABLED`, `PARKIO_NOTIFICATION_DELIVERY_ATTEMPT_RETENTION_DRY_RUN` | dry run |
| Moderation's notes about a spot (its end, its owner) | 90 days | moderation-service | `PARKIO_MODERATION_SPOT_NOTES_RETENTION_ENABLED`, `PARKIO_MODERATION_SPOT_NOTES_RETENTION_DRY_RUN` | dry run |
| In cases, reports and appeals: what older deletions of accounts have left of a person | no period | moderation-service | `PARKIO_MODERATION_ERASURE_BACKFILL_ENABLED`, `PARKIO_MODERATION_ERASURE_BACKFILL_DRY_RUN` | dry run |
| The history of trust scores | 365 days | user-service | `PARKIO_USER_TRUST_HISTORY_RETENTION_ENABLED`, `PARKIO_USER_TRUST_HISTORY_RETENTION_DRY_RUN` | dry run |
| Raw analytics events | 45 days | analytics-service | `PARKIO_ANALYTICS_EVENTS_RETENTION_ENABLED`, `PARKIO_ANALYTICS_EVENTS_RETENTION_DRY_RUN` | dry run |
| Results of the photo check | 90 days | ai-validation-service | `PARKIO_AI_VALIDATION_RESULT_RETENTION_ENABLED`, `PARKIO_AI_VALIDATION_RESULT_RETENTION_DRY_RUN` | dry run |

What the jobs in dry run would delete now:

```bash
docker exec parkio-prometheus promtool query instant http://127.0.0.1:9090 '{__name__=~"parkio_.+_dry_run_candidates"}'
```

Ending a dry run is the owner's decision, one job at a time. Last night's backup has to be complete, and before the ended spots
are deleted, media-service must run an image that knows `ParkingSpotDeleted`: an older one keeps the photos for good.

## Municipal parking sources (DATA-WP-01)

| Key | Env | Default | Notes |
|-----|-----|---------|-------|
| `parkio.municipal.enabled` | `PARKIO_MUNICIPAL_ENABLED` | `false` | Master gate for municipal integration |
| `parkio.municipal.izum.enabled` | `PARKIO_MUNICIPAL_IZUM_ENABLED` | `false` | Live IZUM HTTP fetch path |
| `parkio.municipal.izum.scheduler-enabled` | `PARKIO_MUNICIPAL_IZUM_SCHEDULER_ENABLED` | `false` | Scheduled sync job |
| `parkio.municipal.ispark.enabled` | `PARKIO_MUNICIPAL_ISPARK_ENABLED` | `false` | İstanbul (İSPARK), live |
| `parkio.municipal.ispark.scheduler-enabled` | `PARKIO_MUNICIPAL_ISPARK_SCHEDULER_ENABLED` | `false` | Scheduled sync job |
| `parkio.municipal.anpark.enabled` | `PARKIO_MUNICIPAL_ANPARK_ENABLED` | `false` | Ankara (ANPARK), the list of car parks without free spaces |
| `parkio.municipal.anpark.scheduler-enabled` | `PARKIO_MUNICIPAL_ANPARK_SCHEDULER_ENABLED` | `false` | Scheduled sync job |
| `parkio.municipal.kayseri.enabled` | `PARKIO_MUNICIPAL_KAYSERI_ENABLED` | `false` | Keep OFF until hosted-beta egress is allowlisted |
| `parkio.municipal.kayseri.scheduler-enabled` | `PARKIO_MUNICIPAL_KAYSERI_SCHEDULER_ENABLED` | `false` | Do not leave daily timeout jobs enabled |
| `parkio.municipal.konya.enabled` | `PARKIO_MUNICIPAL_KONYA_ENABLED` | `false` | Keep OFF; Cloudflare 403 from Azure |
| `parkio.municipal.konya.scheduler-enabled` | `PARKIO_MUNICIPAL_KONYA_SCHEDULER_ENABLED` | `false` | Do not leave daily challenge jobs enabled |
| `parkio.municipal.manual-sync-enabled` | `PARKIO_MUNICIPAL_MANUAL_SYNC_ENABLED` | `false` | Admin manual sync endpoint |

Disabling İzmir (IZUM) or İstanbul (İSPARK) leaves facility inventory intact; occupancy ages to STALE and
`availableSpaces` is withheld from facility read APIs. To stop one city, `false` for its scheduler is enough.

A run that parking-service left behind when it stopped is ended by two helpers, `PARKIO_MUNICIPAL_SYNC_STALE_RUN_RECOVERY_ENABLED`
(at the start) and `PARKIO_MUNICIPAL_SYNC_STALE_RUN_WATCHDOG_ENABLED` (every two minutes), both `true`. Without them a city can
stay blocked by its own old run.

## Gateway / Edge

| Key | Location | Default |
|-----|----------|---------|
| `PARKIO_GATEWAY_INTERNAL_SECRET` | parking + all services | **Required** (no default) |
| Rate limiting | gateway Redis | Fail-open at library level — treat Redis as required |

## No kill switches

These settings are on or off as well, but nothing gets better in an incident by turning them. Leave them as they are.

| Variable | Service | Default | Why it stays |
|----------|---------|---------|--------------|
| `PARKIO_MEDIA_SCANNER_ENABLED` | media-service | `true` | `false` stores photos without looking for malware. When ClamAV is away, new photos are refused, and that is right |
| `PARKIO_REFRESH_COOKIE_SECURE`, `PARKIO_CORS_ALLOW_CREDENTIALS` | auth-service, gateway-service | `true` (the first is fixed in the production files) | The sign-in of the web app |
| `PARKIO_AUTH_REGISTRATION_ENUMERATION_SAFE`, `PARKIO_AUTH_LOGIN_THROTTLE_DISTINCT_RESPONSE` | auth-service | `true` | The first hides whether an address has an account. The second tells a person who is locked out how long to wait |
| `PARKIO_EMAIL_REQUIRE_LIVE_PROVIDER` | auth-service | `false`, fixed as `true` in the production files | auth-service refuses to start when it cannot send mail |
| `PARKIO_WAITLIST_ALLOW_LOGGING_PROVIDER` | gateway-service | `true` | With `false` the gateway refuses to start when it cannot send mail |
| `PARKIO_EMAIL_VERIFICATION_LOG_TOKEN`, `PARKIO_PASSWORD_RESET_LOG_TOKEN` | auth-service | `false` | `true` writes links that open an account into the log. Local only |
| `PARKIO_ADMIN_BOOTSTRAP_ENABLED`, `PARKIO_REGISTRATION_INVITE_CREATION_ENABLED` | auth-service | `false` | On only for the minutes in which the first administrator or an invitation is made |
| `PARKIO_SMART_RETURN_TEST_HOOKS_ENABLED` | notification-service | `false` | Lets a test start the jobs by hand |
| `PARKIO_WAITLIST_CONSENT_REQUIRED`, `PARKIO_WAITLIST_FULL_NAME_REQUIRED` | gateway-service | `true`, `false` | What the form of the waiting list has to send |
| `PARKIO_WAITLIST_OPS_NOTIFICATIONS_ENABLED` | gateway-service | `false` | Messages to the team's Slack ([page](waitlist-slack-notifications.md)): only with the owner's yes |
| `PARKIO_EXPO_PUSH_RECEIPTS_ENABLED` | notification-service | `true` | Finds devices that no longer take pushes |
| `PARKIO_SPA_SAVED_PLACES_MIGRATION_ENABLED` | user-service | `false` | A move of old data, done once |
| `PARKIO_SPA_RANKING_SHADOW_ENABLED`, `PARKIO_SPA_RANKING_EVALUATION_ENABLED`, `PARKIO_SPA_RANKING_EVALUATION_ROLLUP_ENABLED` | parking-service | `false` | They only measure the order of the suggestions |
| `PARKIO_OPENAPI_ENABLED` | every service but the gateway | `true` | Descriptions of the API that only the machine itself reaches |
| `PARKIO_TRACING_ENABLED` | every service | `true`, fixed as `false` in the production files | Traces go nowhere while Tempo is off |

## Verification Procedure

1. Confirm property in deployed env / `application.yml` overlay.
2. Recreate the service (all switches above are read at the start only).
3. Check metrics: shadow counters should stop increasing (`parkio_parking_*_shadow_*`).
4. For authority: confirm `parkio_parking_decision_authority_applied_total` not incrementing.

## Rollback Interaction

- **Code rollback** does not change env overrides — re-verify kill switches after deploy.
- **Config rollback** takes precedence over in-repo defaults.
- **Never** set `canary-percentage` > 0 without PRR approval and calibration evidence.

See [rollback-runbook.md](rollback-runbook.md).

## OSM import (DATA-WP-02)

| Key | Env | Default | Scope |
|-----|-----|---------|-------|
| `parkio.municipal.osm.import-enabled` | `PARKIO_MUNICIPAL_OSM_IMPORT_ENABLED` | false | Admin GeoJSON import |
| `parkio.municipal.osm.scheduler-enabled` | `PARKIO_MUNICIPAL_OSM_SCHEDULER_ENABLED` | false | Reserved; unused in WP-02 |
| `parkio.municipal.osm.conflation-enabled` | `PARKIO_MUNICIPAL_OSM_CONFLATION_ENABLED` | false | Candidate generation |
| `parkio.municipal.osm.auto-match-enabled` | `PARKIO_MUNICIPAL_OSM_AUTO_MATCH_ENABLED` | false | Automatic link merge |
| `parkio.municipal.osm.publication-enabled` | `PARKIO_MUNICIPAL_OSM_PUBLICATION_ENABLED` | false | Future publication gate |
| `parkio.municipal.osm.clip-version` | `PARKIO_MUNICIPAL_OSM_CLIP_VERSION` | izmir-admin-izbb-2024-10-18-v1 | DATA-WP-08; rollback `izmir-bbox-v1` |
| `parkio.municipal.osm.boundary-dir` | `PARKIO_MUNICIPAL_OSM_BOUNDARY_DIR` | empty | Operator boundary dir; empty = envelope fallback |
| `parkio.municipal.osm.label-policy` | `PARKIO_MUNICIPAL_OSM_LABEL_POLICY` | osm-label-v1 | DATA-WP-13 display labels; kill-switch `legacy` |

Independent of import/publication/linking.
Reimport required after changing policy for existing rows to refresh `display_name`.

## DATA-WP-03 IZELMAN (default OFF)

| Flag | Env | Default | Effect |
|-----|------|---------|--------|
| `parkio.municipal.izelman.enabled` | `PARKIO_MUNICIPAL_IZELMAN_ENABLED` | false | Master gate for IZELMAN admin controller |
| `parkio.municipal.izelman.facility-import-enabled` | `PARKIO_MUNICIPAL_IZELMAN_FACILITY_IMPORT_ENABLED` | false | Facility CSV import |
| `parkio.municipal.izelman.roadside-import-enabled` | `PARKIO_MUNICIPAL_IZELMAN_ROADSIDE_IMPORT_ENABLED` | false | Roadside CSV import |
| `parkio.municipal.izelman.tariff-import-enabled` | `PARKIO_MUNICIPAL_IZELMAN_TARIFF_IMPORT_ENABLED` | false | Tariff CSV import |
| `parkio.municipal.izelman.facility-publication-enabled` | `PARKIO_MUNICIPAL_IZELMAN_FACILITY_PUBLICATION_ENABLED` | false | Hide IZELMAN-attributed facilities from public discovery |
| `parkio.municipal.izelman.roadside-publication-enabled` | `PARKIO_MUNICIPAL_IZELMAN_ROADSIDE_PUBLICATION_ENABLED` | false | Hide the streets: no roadside nearby controller, no street in public Explore, 404 for a street's detail |
| `parkio.municipal.izelman.tariff-publication-enabled` | `PARKIO_MUNICIPAL_IZELMAN_TARIFF_PUBLICATION_ENABLED` | false | Do not expose tariffs as public current prices |
| `parkio.municipal.izelman.scheduler-enabled` | `PARKIO_MUNICIPAL_IZELMAN_SCHEDULER_ENABLED` | false | No scheduled IZELMAN import |
| `parkio.municipal.izelman.candidate-generation-enabled` | `PARKIO_MUNICIPAL_IZELMAN_CANDIDATE_GENERATION_ENABLED` | false | No automatic candidate linking |
| `parkio.municipal.izelman.auto-match-enabled` | `PARKIO_MUNICIPAL_IZELMAN_AUTO_MATCH_ENABLED` | false | Unsupported. Fixed as `false` in the production files, so the env file cannot change it |

## DATA-WP-04 canonical registry (default OFF)

| Flag | Env | Default | Effect |
|-----|------|---------|--------|
| `parkio.municipal.registry.candidate-generation-enabled` | `PARKIO_MUNICIPAL_REGISTRY_CANDIDATE_GENERATION_ENABLED` | `false` | Generate conservative review candidates |
| `parkio.municipal.registry.review-api-enabled` | `PARKIO_MUNICIPAL_REGISTRY_REVIEW_API_ENABLED` | `false` | Register admin review endpoints; disabled is HTTP 404 |
| `parkio.municipal.registry.reviewed-linking-enabled` | `PARKIO_MUNICIPAL_REGISTRY_REVIEWED_LINKING_ENABLED` | `false` | Permit explicit ADMIN/SUPER_ADMIN decisions |
| `parkio.municipal.registry.automatic-linking-enabled` | `PARKIO_MUNICIPAL_REGISTRY_AUTOMATIC_LINKING_ENABLED` | `false` | Prohibited; binding `true` fails startup. Fixed as `false` in the production files |
| `parkio.municipal.registry.provenance-publication-enabled` | `PARKIO_MUNICIPAL_REGISTRY_PROVENANCE_PUBLICATION_ENABLED` | `true` | Add bounded provenance to public facility responses (DATA-WP-11; kill-switch to `false` restores null fields; on in the running deployment, DATA-WP-11A observation open; the inactive `prod` profile pins false) |
| `parkio.municipal.registry.provenance-ingest-write-enabled` | `PARKIO_MUNICIPAL_REGISTRY_PROVENANCE_INGEST_WRITE_ENABLED` | `true` | Kill-switch for DATA-WP-10/14 ingest provenance selection **and** same-source stale withdrawal (does not control publication) |

## DATA-WP-07 / DATA-WP-12 nearby duplicate-presentation

| Flag | Env | Default | Effect |
|-----|------|---------|--------|
| `parkio.municipal.discovery.duplicate-presentation-enabled` | `PARKIO_MUNICIPAL_DISCOVERY_DUPLICATE_PRESENTATION_ENABLED` | `true` | One car park, one row in nearby, in the streets and in public Explore: the rule for OpenStreetMap rows and the reviewed list of İZELMAN rows (DATA-WP-12; kill-switch to `false` shows every row again in all three; on in the running deployment since DATA-WP-12A; the inactive `prod` profile pins false) |

Independent of provenance publication, candidate generation, review API, linking, and
İZELMAN publication. Detail lookup is never suppressed. Zero suppressions is valid;
thresholds stay conservative. Do not enable in production without separate approval.

Disable publication first, then reviewed linking, review API, and candidate generation.
Ingest-write kill-switch is independent: set it false to stop new provenance selections without changing publication.
These switches do not stop IZUM availability. IZELMAN publication stays independently disabled.

## DATA-WP-15 municipal quality & coverage report (default OFF)

| Flag | Env | Default | Effect |
|------|-----|---------|--------|
| `parkio.municipal.ops.quality-report-enabled` | `PARKIO_MUNICIPAL_OPS_QUALITY_REPORT_ENABLED` | `false` | Registers the read-only ADMIN quality/coverage report endpoints; disabled is HTTP 404 |
| `parkio.municipal.ops.source-mode-sla-enabled` | `PARKIO_MUNICIPAL_OPS_SOURCE_MODE_SLA_ENABLED` | `false` | Mode-aware SLA (DATA-WP-16); false restores legacy age-based CRITICAL for operator-imported OSM |
| `parkio.municipal.ops.district-coverage-enabled` | `PARKIO_MUNICIPAL_OPS_DISTRICT_COVERAGE_ENABLED` | `false` | DATA-WP-18 district coverage section; independent kill-switch; disabled → `districtCoverage.status=DISABLED` |
| `parkio.municipal.ops.district-coverage.topology-policy-enabled` | `PARKIO_MUNICIPAL_OPS_DISTRICT_COVERAGE_TOPOLOGY_POLICY_ENABLED` | `false` | DATA-WP-19 JTS topology + normalized asset; independent of coverage enable; off → legacy WP-18 interpretation |
| `parkio.municipal.ops.recent-run-limit-default` | `PARKIO_MUNICIPAL_OPS_QUALITY_REPORT_RECENT_RUN_LIMIT_DEFAULT` | `20` | Default recent-run window on source detail |
| `parkio.municipal.ops.recent-run-limit-max` | `PARKIO_MUNICIPAL_OPS_QUALITY_REPORT_RECENT_RUN_LIMIT_MAX` | `100` | Hard cap on the `limit` query parameter |

Read-only aggregates. The report triggers no sync, import, conflation or linking, adds no
scheduler, and does not change İZELMAN publication. It reports coverage and freshness facts
only — no global quality score, trust score, linking readiness or production-readiness verdict.
Default is false in canonical `application.yml`, the `prod` profile and hosted-beta Compose;
the leave-on gate is DATA-WP-15A and is not started by this package.

DATA-WP-05 adds the bounded ADMIN generation endpoint behind the existing
`candidate-generation-enabled` switch; it adds no scheduler or new enablement
flag. Disabling the switch removes the controller (HTTP 404) once parking-service is recreated.
Generation never applies links. All hosted-beta registry values remain `false`,
and DATA-WP-05A is not started.
