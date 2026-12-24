# WP-05.11 Trust Engine - Shadow Mode

## 1. Executive summary

WP-05.11 introduces a standalone shadow-only trust module in `com.parkio.parking.trust`.
It consumes immutable `OutcomeHistoryRecord` facts, maps them into canonical
`TrustEvidence`, calculates deterministic reporter trust updates, appends them to an
immutable `trust_ledger`, and maintains a rebuildable `trust_snapshot` projection.
No Decision, Availability, Authority, Search, Reward, Fraud, API, or Kafka behavior is changed.

## 2. Scope and non-goals

In scope:
- reporter trust only
- one contextual domain: `PARKING_REPORT_ACCURACY`
- immutable ledger + derived snapshot
- replayable deterministic engine
- internal metrics, recording rules, Grafana dashboard

Out of scope:
- trust-based publication authority
- trust-based search, reward, gamification, fraud, or user-visible labels
- device/session trust
- public APIs or Kafka contracts

## 3. Repository-backed trust-input audit

- Durable outcome facts exist in `services/parking-service/src/main/java/com/parkio/parking/outcome/history/OutcomeHistoryRecord.java` via `OutcomeHistoryRecord`.
- Outcome history is persisted append-only through `services/parking-service/src/main/java/com/parkio/parking/infrastructure/persistence/OutcomeHistoryRepositoryAdapter.java` and `services/parking-service/src/main/java/com/parkio/parking/infrastructure/persistence/entity/OutcomeHistoryEntity.java`.
- Durable outcome draining already exists as the repository pattern in `services/parking-service/src/main/java/com/parkio/parking/infrastructure/lifecycle/OutcomeValidationTriggerJob.java` and `services/parking-service/src/main/java/com/parkio/parking/infrastructure/persistence/jpa/OutcomeEvaluationTriggerJpaRepository.java`.
- Reporter identity is durable on the parking aggregate through `services/parking-service/src/main/java/com/parkio/parking/domain/ParkingSpot.java` symbol `ownerUserId`.
- Current trust linkage can safely join `outcome_history.parking_spot_id` to `parking_spots.id` and read `owner_user_id`; see `services/parking-service/src/main/java/com/parkio/parking/infrastructure/persistence/jpa/OutcomeHistoryJpaRepository.java` symbol `claimPendingReporterOutcomes`.
- A trust extension point already exists but was intentionally noop in WP-05.10 through `services/parking-service/src/main/java/com/parkio/parking/outcome/port/OutcomeTrustConsumerPort.java`.

## 4. Supported and unsupported trust subjects

- `REPORTER`: `SUPPORTED_NOW`. Stable identity and deterministic durable linkage through `ParkingSpot.ownerUserId` and `OutcomeHistoryRecord.parkingSpotId`.
- `VERIFIER`: `PARTIALLY_SUPPORTED`. Verification rows are durable, but actor attribution is not yet wired into trust processing and self-confirmation rules are not fully repository-proven for production scope.
- `CLAIMANT`: `PARTIALLY_SUPPORTED`. Claims exist in the lifecycle, but current durable outcome-to-claimant attribution remains too coarse for safe v1 penalties.
- `FILLED_REPORTER`: `PARTIALLY_SUPPORTED`. Filled signals exist, but their correctness semantics are often ambiguous relative to original publication-time truth.
- `MODERATOR`: `UNSUPPORTED` for trust v1. Moderator actions are operational authority signals, not end-user contribution trust.
- `DEVICE`: `PRIVACY_REVIEW_REQUIRED`. No privacy-reviewed stable internal device identifier was established in repository-backed outcome history.
- `SESSION`: `PRIVACY_REVIEW_REQUIRED`. No stable cross-outcome session identity is stored for trust learning.
- `REGION` / location: `PRIVACY_REVIEW_REQUIRED`. Coordinates and region derivations would introduce additional privacy and attribution questions.
- `PARKING_SPOT`: `SUPPORTED_NOW` as an internal concept but not selected for v1 because the objective is subject trust, not spot trust.
- `EVIDENCE_SOURCE_TYPE`: `SUPPORTED_NOW` as bounded metadata in the evidence model, not as the primary trust subject.

The initial production scope is therefore `TrustSubjectType.REPORTER` only in `TrustDomain.PARKING_REPORT_ACCURACY`.

## 5. Trust domain boundaries

The trust module is pure and framework-free in `services/parking-service/src/main/java/com/parkio/parking/trust`.
It does not import Spring, JPA, Kafka, or Micrometer. The application boundary lives in
`TrustShadowApplicationService`; persistence lives under `infrastructure.persistence`; metrics live under `infrastructure.metrics`.

## 6. Trust-domain taxonomy

Current bounded trust taxonomy:
- subject types in `TrustSubjectType`
- domain `PARKING_REPORT_ACCURACY` in `TrustDomain`
- levels in `TrustSnapshot.Level`
- direction in `TrustEvaluation.Direction`

No global cross-domain trust score is created.

## 7. Outcome-to-trust mapping

`ValidatedTrustEvidenceFactory.reporterEvidence()` maps `OutcomeHistoryRecord` to canonical reporter trust evidence.

- `CONFIRMED_CORRECT` and `LIKELY_CORRECT` can produce positive evidence.
- `UNKNOWN` and `EXPIRED_WITHOUT_EVIDENCE` are neutral.
- `LIKELY_INCORRECT` is only eligible when the reason is a direct negative verification.
- `CONFIRMED_INCORRECT` is only eligible when the reason is `NEGATIVE_VERIFICATION` or `MODERATOR_REJECTION`.
- `TIME_EXPIRED`, `TIME_EXPIRED_NO_EVIDENCE`, and `COMMUNITY_FILLED_REPORTS` stay ambiguous and do not penalize the reporter.

`trust-policy-v2` (owner decision D-C2, PKTRUST-07) keeps this mapping and the v1 weights but counts each spot once: the spot is the evidence group, the spot's latest evidence replaces what its earlier evidence contributed, and a moderator's rejection (`CONFIRMED_INCORRECT` with `MODERATOR_REJECTION`) is the last word of its spot, so later evidence of that spot changes nothing. Under v1 every outcome row counts on its own, so each verification of one popular spot added a full confirmed weight. Outcomes that are not evidence never enter the ledger under either version. The engine takes what the group contributed before (`TrustGroupPrior`, stored in the evaluation JSON of v2 rows only) out of the snapshot before it adds the new evidence; replay uses the stored prior.

## 8. Attribution model

Reporter attribution quality is explicit in `TrustEvidence.AttributionQuality` and chosen by `ValidatedTrustEvidenceFactory.attributionQuality()`.

- `MULTIPLE_AVAILABLE_VERIFICATIONS`, `COMMUNITY_CLAIM_CONFIRMED`: `DIRECT`
- `SINGLE_AVAILABLE_VERIFICATION`: `STRONG`
- `NEGATIVE_VERIFICATION`, `MODERATOR_REJECTION`: `DIRECT`
- `COMMUNITY_FILLED_REPORTS`, `TIME_EXPIRED`, `TIME_EXPIRED_NO_EVIDENCE`, `VALIDATION_WINDOW_OPEN`, `INSUFFICIENT_EVIDENCE`, `TERMINAL_STATUS`: `AMBIGUOUS`
- `AI_REJECTION`, `REVIEW_FAILED`: `PARTIAL` or `NONE` depending on outcome classification

## 9. Circularity and self-confirmation protections

- Exactly one trust evidence item is created per durable `OutcomeHistoryRecord` and reporter subject through `ValidatedTrustEvidenceFactory.reporterEvidence()`.
- `TrustEvidence.evidenceGroupId` is the durable `OutcomeHistoryRecord.recordId`, which prevents one real-world outcome from creating multiple full-weight reporter updates.
- Trust processing queries only reporter candidates today; it does not also award verifier or claimant trust from the same outcome.
- Ambiguous sources such as filled reports and passive expiration are marked ineligible.

## 10. Cold-start model

Cold start is implemented in `TrustEngine.initialSnapshot()` and `TrustPolicyConfig.referenceV1()`:
- neutral prior score from symmetric prior mass
- zero confidence
- zero effective evidence count
- level `UNKNOWN`

No-history is therefore uncertainty, not low trust.

## 11. Score, confidence and evidence-volume model

`TrustSnapshot` stores:
- `score`
- `confidence`
- `positiveEvidenceMass`
- `negativeEvidenceMass`
- `effectiveEvidenceCount`

These remain distinct. Confidence saturates separately from score, and trust levels also depend on support volume.

## 12. Mathematical/update model

`TrustEngine.evaluate()` applies:
- classification weight
- attribution multiplier
- confidence multiplier
- per-event max impact cap

All math is integer / basis-point based via `TrustPolicyConfig.BASIS_POINTS`. No floating-point trust math is used.

## 13. Policy configuration

`TrustPolicyConfig` defines immutable `trust-policy-v1` values:
- symmetric prior mass
- confidence saturation mass
- positive/negative weights
- attribution multipliers
- confidence multipliers
- negative-learning minimum confidence
- trust level thresholds
- per-event max impact

Invalid monotonic or out-of-range configurations are rejected in the constructor.

## 14. Time-decay decision

No active temporal decay is implemented in v1. `TrustEvaluationContext.evaluatedAt` is injected and replayable, leaving a clean extension point for future decay without rewriting history.

## 15. TrustEngine architecture

- Pure engine: `TrustEngine`
- Deterministic input context: `TrustEvaluationContext`
- Immutable update result: `TrustEvaluation`
- Immutable current state: `TrustSnapshot`
- Immutable provenance row: `TrustLedgerEntry`
- Offline replay helper: `TrustReplayer`

## 16. TrustEvidence identity

`ValidatedTrustEvidenceFactory.deterministicId()` builds `TrustEvidence.evidenceId` from:
- outcome record id
- reporter subject id
- domain
- policy version

`TrustEvidence.evidenceGroupId` is the source outcome record id under `trust-policy-v1` and the parking spot id under `trust-policy-v2` (attribution mapping `trust-attribution-v2`). The policy version is part of the evidence id, so a v2 evaluation of an outcome is a new ledger row next to its v1 row.

## 17. Ledger model

The append-only ledger is represented by:
- domain: `TrustLedgerEntry`
- entity: `TrustLedgerEntity`
- port: `TrustLedgerPort`
- adapter: `TrustLedgerRepositoryAdapter`

It stores the canonical evidence, previous snapshot, evaluation result, versions, and audit indexes required for replay.

## 18. Projection decision

WP-05.11 uses ledger + derived transactional projection:
- authoritative source: `trust_ledger`
- current derived read model: `trust_snapshot`

`TrustSnapshotEntity.version` provides optimistic-lock based rebuildable projection safety.

## 19. Persistence schema

Flyway migration `V23__trust_shadow_ledger.sql` adds:
- `trust_ledger`
- `trust_snapshot`
- subject/domain ordering indexes
- deterministic uniqueness on `evaluation_id` and `source_evidence_id`

No FK is created from trust rows to user-service identities.

## 20. Idempotency semantics

Logical duplicate suppression is keyed by deterministic `source_evidence_id` and surfaced via `DuplicateTrustLedgerEntryException`.
Exact outcome redelivery therefore results in one logical trust update.

## 21. Ordering and concurrency

Ordering is canonical by durable outcome evaluation time and id:
- ledger history reads order by `evaluated_at`, then `id`, and the fold follows them
- the claim hands outcomes out in the order they were stored (section 22), which is nearly always the order they were evaluated in; an outcome that comes out of order is folded into its place

Projection updates use optimistic locking in `TrustSnapshotEntity.version`, surfaced as `TrustShadowProjectionConflictException`.

An update locks the subject's snapshot row (`TrustSnapshotWritePort.lock`) before it reads anything (PKDB-07, PKTRUST-08). When the locked snapshot is of the running policy version, no ledger row of that version is later than it, and the new evidence comes after it (the normal case, as the claim hands outcomes out in the order they were stored), the update starts from the locked snapshot and does not read the subject's ledger; under v2 it reads only the rows of the evidence's spot. Otherwise (no snapshot yet, a snapshot of the other version, or out-of-order evidence) it reads the subject's rows of the running version once and folds them in canonical order around the new evidence (`TrustLedgerFold`). Two first updates of a subject without a snapshot row have nothing to lock: the second insert fails with `SNAPSHOT_CONFLICT` and the outcome runs again.

## 22. Trigger/delivery model

Shadow trust drains from durable outcome history, not request payloads:
- claim port: `ValidatedOutcomeForTrustReadPort`
- repository claim queries: `OutcomeHistoryJpaRepository.claimPendingReporterOutcomes` and `claimFailedReporterOutcomes`
- scheduler: `TrustShadowJob`
- row transaction boundary: `TrustShadowRowProcessor.process`

The checkpoint is trust-side idempotency in `trust_ledger`, not mutation of outcome history.

A claim does not read every outcome of the retention period to see that it has its ledger row. It takes the outcomes that failed and whose next attempt is due, whatever their age. Then it reads on in the order the outcomes were stored (`created_at`), from the first one the claim before it found pending, or from ten minutes ago if that is earlier: an outcome takes its time before its transaction commits, so it can appear behind later ones. That position is in memory. One claim a day looks at every outcome of the period again, and so does the first claim of a process, which is also what a switch of the policy version needs (section 25).

## 23. Failure isolation

Trust processing is isolated from parking lifecycle writes:
- parking lifecycle still commits outcome facts first
- trust scheduler runs later
- single-row trust processing uses `@Transactional(propagation = Propagation.REQUIRES_NEW)` in `TrustShadowRowProcessor`
- duplicate and projection failures are converted into bounded internal results
- a failed update of any stage rolls its row transaction back, so no ledger row stays without its snapshot
- failed runs are counted per outcome in `trust_shadow_outcome_attempts`; after five in a row (an outcome the running build cannot read, or an update that fails) the claim leaves the outcome out for a day at a time

## 24. Replay and rebuild

Single-entry replay is supported by `TrustReplayer.replay(TrustLedgerEntry)`.
Projection rebuild is supported by replaying subject ledger rows in canonical order using `TrustLedgerPort.findBySubject(...)`, starting from the first row's previous snapshot: the outcome retention may have deleted rows before it (section 30). What rows deleted from between or after the ones that are left had added is not in the ledger any more; only the current snapshot has it.

## 25. Policy and schema versioning

Separated version dimensions:
- trust policy: `TrustPolicyConfig.POLICY_VERSION`
- trust snapshot schema: `TrustSnapshotSchemaVersion`
- trust attribution mapping: `ValidatedTrustEvidenceFactory.ATTRIBUTION_MAPPING_VERSION`

Unknown policy and schema versions fail explicitly.

The policy the job writes is `parkio.lifecycle.trust-shadow.policy-version` (`PARKIO_TRUST_SHADOW_POLICY_VERSION`), `trust-policy-v1` (default) or `trust-policy-v2`; any other value stops the start (`TrustShadowPolicy`). The claim looks for outcomes without a ledger row of the running version, from the oldest on when the process starts, so switching to v2 makes the existing job evaluate every evidence outcome of the retention period (365 days, section 30) again under v2 (idempotent and restartable, at the job's batch size and delay: about 6,000 outcomes an hour at the defaults). The v1 rows stay; the subject's snapshot is replaced by the v2 fold at its first v2 update. Switching back to v1 claims the outcomes first evaluated under v2, which have only v2 rows, and evaluates them under v1; the v2 rows stay. A subject's snapshot stays of v2 until its next v1 update, which refolds its v1 rows.

Rollback, by the source commit of the parking-service image a rollback would start (`docker/docker-compose.gmp-release-pins.yml` names it):

| Image | Knows `trust-policy-v2` | Knows `outcome-history-retention` | Before rolling back to it |
|---|---|---|---|
| `69232b0e7` (live from 2026-12-12; the image before the release that brings `outcome-history-retention`) | yes | no | Nothing for v2, on or off. Only while `outcome-history-retention` is still in dry run (below) |
| `e4bfef6a` (live before that) and older | no | no | With v2 ever switched on: the SQL below. Only while `outcome-history-retention` is still in dry run |

v1 rows written by an image that knows v2 are byte-for-byte what earlier images write (the group prior is stored only in v2 rows). An image without v2 knows only `trust-policy-v1` and folds every ledger row of a subject, whatever its version: once a subject has v2 rows, each update of that subject fails there (`UnsupportedTrustPolicyVersionException`). `e4bfef6a` has no attempts table and claims such an outcome again at every run, so those outcomes take part of every batch, and all of it once a batch of them fails. Before rolling back to it with v2 ever switched on, switch the setting to `trust-policy-v1` and delete the v2 rows, the snapshots (they are derived and rebuilt by the next update) and the failed runs:

```sql
DELETE FROM trust_ledger WHERE trust_policy_version = 'trust-policy-v2';
DELETE FROM trust_snapshot;
DELETE FROM trust_shadow_outcome_attempts;
```

The last statement also belongs to a switch back to v1 on the same image. The failed runs are counted per outcome, not per version: an outcome set aside under v2 that has a v1 row is not claimed under v1, so nothing would clear its count and the set-aside gauge would not fall. An outcome that still fails is counted again from its next run.

Once `outcome-history-retention` has deleted rows, the snapshots cannot be rebuilt from the ledger alone: `DELETE FROM trust_snapshot` then also drops the trust the deleted rows earned. For a reporter with a ledger row left, the first one carries what was deleted before it, and only that.

An image built before `outcome-history-retention`, `69232b0e7` included, does not know that rows can be missing: once rows have been deleted, it starts a reporter without ledger rows from the initial snapshot at the next outcome, and a reporter with rows left at the next out-of-order one, and stores the result over the kept snapshot. The trust of the deleted period is then lost. Turn the dry run of `outcome-history-retention` off only when no rollback to such an image is planned any more.

A rollback to `e4bfef6a` or older also writes rows under the erased-user id again (D-C1): that image ledgers the outcomes of erased owners' spots under it and moves later erasures' rows there. Nothing to run for them: after the roll forward the shadow jobs delete them at their next runs (section 30).

## 26. Metrics catalogue

Micrometer component: `TrustShadowMetrics`

Families emitted:
- `parkio.parking.trust.outcome.received`
- `parkio.parking.trust.evidence.produced`
- `parkio.parking.trust.evidence.skipped`
- `parkio.parking.trust.update.success`
- `parkio.parking.trust.update.duplicate`
- `parkio.parking.trust.update.failure`
- `parkio.parking.trust.evaluation.duration`
- `parkio.parking.trust.replay.success`
- `parkio.parking.trust.replay.mismatch`
- `parkio.parking.trust.replay.failure`
- scheduler candidate/completed/failed metrics

Only bounded labels are used.

## 27. Prometheus ratio definitions

`docker/prometheus/trust-shadow-recording-rules.yml` defines:
- `parkio:trust_shadow:success_rate5m`
- `parkio:trust_shadow:duplicate_rate5m`
- `parkio:trust_shadow:failure_rate5m`
- `parkio:trust_shadow:eligible_ratio5m`

Each is a share of the outcomes received (or of the evidence produced) in five minutes. Without any in that
time there is no sample, and a panel shows the last share it had.

Duplicates are intentionally separate from failures.

## 28. Grafana dashboard

`docker/grafana/provisioning/dashboards/parkio-trust-shadow.json` provides:
- success / duplicate / failure rate stats
- update-direction distribution
- trust-level distribution
- attribution-quality distribution
- p95 evaluation latency

## 29. Privacy/fairness review

- no public endpoints
- no trust labels in API responses
- no PII fields in trust storage
- no device fingerprinting
- no coordinates in trust ledger columns
- no subject ids in metric labels
- no protected-class signals
- ambiguous outcomes remain neutral
- no automatic reward or enforcement path

## 30. Retention/account-deletion review

Current design keeps trust rows as internal historical audit keyed by internal UUIDs without foreign keys to user-service tables. At account erasure the user's trust ledger rows, trust snapshot and their calibration copies are deleted, not moved to the erased-user id (owner decision D-C1, PKTRUST-12), and outcomes of spots whose owner was erased are never claimed again (PKTRUST-11). Migration `V50__delete_shadow_rows_of_erased_users.sql` deletes the rows earlier erasures had moved to the erased-user id. An image before this release, run after V50 (a rollback), writes such rows again: its erasure moves a later erasure's rows there and its claim ledgers the erased owners' outcomes under that id. V50 does not run again, so each run of the trust, fraud or reward shadow job starts with the same deletes, up to 500 rows per table with their calibration copies (`ErasedUserShadowRowsAdapter`). The same run deletes the attempts rows (`*_shadow_outcome_attempts`) of outcomes on the erased-user id's spots: no claim hands those outcomes out any more, so a set-aside one would otherwise stay counted by the set-aside gauges for ever. After a roll forward there is nothing to do; erasure is not retention, so there is no dry run.

A user's trust history is kept for 365 days: `outcome-history-retention` deletes the ledger rows with the outcomes they came from, a whole spot at a time, in dry run until the owner turns that off (`wp-05-outcome-operationalization.md`, section 25). The snapshot stays, so a reporter keeps the trust the deleted rows earned:

- evidence later than the snapshot adds to it, whether or not the ledger still has a row;
- out-of-order evidence folds the rows that are left, starting from what the deleted ones had added up to. The masses and the count of a snapshot are sums over the reporter's spots, so that is the locked snapshot less the fold of the rows that are left, wherever in the history the deleted spots lie;
- after a switch of the policy version the locked snapshot is of the other version. The fold then starts from the snapshot stored with the first row that is left (`previous_snapshot_json`), which knows the deleted rows before that row only;
- under `trust-policy-v2`, evidence for a spot whose rows are already deleted (a moderator's rejection more than a year after the spot ended) is added next to what the spot had contributed, not in its place: the rows that say what that was are gone.

## 31. Backward-compatibility proof

No runtime integration was added from trust into:
- Decision Engine
- authority selection
- availability engine
- search
- reward / gamification
- public API controllers
- Kafka contracts

All trust work is internal to parking-service and scheduler-driven.

## 32. Exact files and symbols

Primary trust symbols:
- `TrustEngine`
- `TrustPolicyConfig`
- `TrustSnapshot`
- `TrustLedgerEntry`
- `ValidatedTrustEvidenceFactory.reporterEvidence`
- `TrustShadowApplicationService.process`
- `TrustShadowJob.processPendingOutcomes`
- `OutcomeHistoryJpaRepository.claimPendingReporterOutcomes`
- `TrustLedgerRepositoryAdapter.append`
- `TrustSnapshotRepositoryAdapter.upsert`

## 33. WP-05.12 prerequisites

Reward work should consume validated outcomes and/or stable trust reads through a dedicated read boundary. WP-05.12 now uses `OutcomeHistoryRecord`-driven reporter reward attribution in `ValidatedRewardContributionFactory` and intentionally keeps `RewardEngine` trust-independent. It must not mutate or derive business rewards directly from raw trust score without separate calibration and product rules.

## 34. Deferred scope and open questions

- verifier / claimant / filled-report trust attribution
- explicit projection rebuild command path
- retention and erasure policy for user-linked internal ids
- future trust reads by reward/fraud modules
- any future decay policy

## 35. Verification closure

Operational proof for WP-05.11A lives in `docs/architecture/wp-05-trust-verification-closure.md`.
That closure verifies:
- PostgreSQL migration execution through `V23__trust_shadow_ledger.sql`
- real transaction semantics for `TrustShadowRowProcessor.process`
- bounded retry on snapshot conflicts
- replay/rebuild parity from `TrustLedgerPort.findBySubject(...)`
- Prometheus/Grafana wiring for trust shadow observability
