# WP-05.11A Trust Shadow Verification Closure

## 1. Executive summary

WP-05.11A closes the verification gap around the shadow-only trust engine delivered in
WP-05.11. The repository now contains PostgreSQL-backed migration proof for
`V23__trust_shadow_ledger.sql`, real transaction and concurrency tests for
`TrustShadowRowProcessor.process`, structural observability validation for the trust
Prometheus rules and Grafana dashboard, and file-integrity checks for trust assets.

No Decision, Authority, Availability, Search, Reward, Fraud, API, or Kafka runtime
behavior is changed by this closure. The only runtime-facing code changes are internal
trust-shadow durability fixes: `TrustLedgerRepositoryAdapter.append` now uses an
explicit SQL `INSERT` to preserve append-only semantics, `TrustSnapshotRepositoryAdapter.upsert`
flushes optimistic-lock conflicts inside the application transaction, and
`TrustShadowRowProcessor.process` retries bounded snapshot-conflict failures in real
`REQUIRES_NEW` transactions.

## 2. Scope and non-goals

In scope:
- verify trust migration `V23`
- verify append-only ledger behavior
- verify ledger + snapshot transaction semantics
- verify concurrent same-evidence and distinct-evidence processing
- verify replay / rebuild parity
- validate trust observability assets
- audit tracked/untracked WP-05 trust files and source encoding

Out of scope:
- trust-policy redesign
- new trust subjects
- trust decay
- trust-driven Decision / Authority / Search / Reward / Fraud behavior
- public trust APIs or Kafka contracts

## 3. Initial verification gaps

Before WP-05.11A, the repository had the trust engine implementation and focused unit
tests, but it did not yet prove:
- PostgreSQL execution of `services/parking-service/src/main/resources/db/migration/V23__trust_shadow_ledger.sql`
- real transactional rollback between `TrustLedgerRepositoryAdapter.append` and
  `TrustSnapshotRepositoryAdapter.upsert`
- real concurrent processing behavior for `TrustShadowRowProcessor.process`
- `promtool` validation of `docker/prometheus/trust-shadow-recording-rules.yml`
- Grafana provisioning path validation for
  `docker/grafana/provisioning/dashboards/parkio-trust-shadow.json`
- source-file integrity after the earlier UTF-16/NUL incident

## 4. PostgreSQL migration validation method

Validation uses Testcontainers PostGIS, matching existing parking-service integration
patterns such as `ParkingPostgisIntegrationTest`.

The new migration proof lives in:
- `services/parking-service/src/test/java/com/parkio/parking/infrastructure/persistence/trust/TrustShadowMigrationPostgresIT.java`
  - `freshSchemaMigratesThroughV23WithExpectedTrustSchema()`
  - `v22SchemaUpgradesCleanlyToV23()`

Method:
1. Start `postgis/postgis:16-3.4` via `PostgreSQLContainer`.
2. Run Flyway against `classpath:db/migration`.
3. Assert current schema version and metadata directly from PostgreSQL system catalogs.
4. Re-run with Flyway target `22`, then migrate to `23` and assert the upgrade path.

## 5. V23 schema and constraint proof

`TrustShadowMigrationPostgresIT` proves the following for
`services/parking-service/src/main/resources/db/migration/V23__trust_shadow_ledger.sql`:
- table `trust_ledger` exists
- table `trust_snapshot` exists
- `trust_snapshot.version` exists for optimistic locking
- unique constraints exist:
  - `uq_trust_ledger_evaluation`
  - `uq_trust_ledger_evidence`
  - `uq_trust_snapshot_subject_domain`
- indexes exist:
  - `idx_trust_ledger_subject_domain_evaluated`
  - `idx_trust_ledger_outcome`
- `V67` drops `idx_trust_snapshot_subject_domain`: the unique constraint serves the same lookup
- foreign key `fk_trust_ledger_outcome` exists
- Flyway history reaches version `23`

The trust write-path integration suite additionally proves real behavior for those
constraints:
- multiple legitimate entries for one subject/domain are allowed
- duplicate logical evidence is rejected/idempotent

## 6. Append-only enforcement level

Append-only semantics are enforced by a combination of application API shape, entity
shape, and database constraints:

- API / port boundary:
  - `services/parking-service/src/main/java/com/parkio/parking/application/port/TrustLedgerPort.java`
    exposes `append`, `findByEvaluationId`, and `findBySubject` only.
- Adapter behavior:
  - `services/parking-service/src/main/java/com/parkio/parking/infrastructure/persistence/TrustLedgerRepositoryAdapter.java`
    `append` performs an explicit SQL `INSERT`, not a JPA merge/save update path.
- Entity shape:
  - `services/parking-service/src/main/java/com/parkio/parking/infrastructure/persistence/entity/TrustLedgerEntity.java`
    marks all columns `updatable = false`.
- Database constraints:
  - `V23__trust_shadow_ledger.sql` defines unique identities on `evaluation_id` and
    `source_evidence_id`.

What is not claimed:
- no database trigger enforces immutable rows
- no database-permission model prevents direct DBA updates outside the application

So the correct statement is: append-only is enforced at the repository/application
contract and persistence-shape level, plus uniqueness constraints, not by hard
database immutability.

## 7. Ledger/projection transaction proof

Real transaction proof lives in:
- `services/parking-service/src/test/java/com/parkio/parking/infrastructure/persistence/trust/TrustShadowPersistencePostgresIT.java`
  - `firstUpdateCommitsLedgerAndSnapshotAtomically()`
  - `laterUpdateAppendsNewLedgerRowAndUpdatesDerivedSnapshot()`
  - `duplicateEvidenceDoesNotMutateExistingSnapshot()`
  - `snapshotFailureRollsBackLedgerAppendBeforeRetrySucceeds()`

Supporting runtime fixes:
- `TrustLedgerRepositoryAdapter.append` now uses SQL `INSERT` so duplicate deliveries
  cannot silently merge an existing deterministic ledger row.
- `TrustSnapshotRepositoryAdapter.upsert` calls `jpa.flush()` so optimistic-lock
  conflicts surface inside the application transaction.
- `TrustShadowRowProcessor.process` uses `TransactionTemplate` with
  `PROPAGATION_REQUIRES_NEW` and bounded retry for `SNAPSHOT_CONFLICT`.

This proves:
- first append creates one ledger row and one snapshot row
- later append adds a new ledger row while updating the same snapshot
- duplicate logical evidence does not double-apply the snapshot
- forced snapshot-conflict failure rolls back the ledger write before retry

## 8. Concurrency model and test results

Concurrency proof also lives in `TrustShadowPersistencePostgresIT`:
- `concurrentSameEvidenceProducesOneLogicalLedgerEntry()`
- `concurrentDistinctEvidencePreservesBothUpdatesAndMatchesReplay()`

Observed and asserted behavior:
- same evidence processed concurrently:
  - one `APPENDED`
  - one `DUPLICATE`
  - one logical ledger row
  - one effective snapshot update
- distinct evidence for the same reporter/domain processed concurrently:
  - both survive
  - final snapshot equals deterministic replay from ledger history
  - optimistic-lock conflicts are retried by `TrustShadowRowProcessor.process`

## 9. Projection rebuild proof

Rebuild proof lives in:
- `TrustShadowPersistencePostgresIT.replayAndDryRunRebuildDoNotMutateLedgerOrProjection()`

The test:
1. creates multiple trust ledger entries for one reporter/domain
2. reads the stored `TrustSnapshot`
3. rebuilds from ordered `TrustLedgerPort.findBySubject(...)`
4. compares rebuilt and stored snapshot values
5. asserts replay identity for a single ledger entry via `TrustReplayer.replay`
6. proves dry-run replay/rebuild does not mutate ledger or projection

## 10. Prometheus validation method and result

Validated files:
- `docker/prometheus/trust-shadow-recording-rules.yml`
- `docker/prometheus/prometheus.yml`

Commands run:

```bash
docker run --rm --entrypoint /bin/promtool -v "C:/Users/ADBERILGEN/Documents/parkio/docker/prometheus:/etc/prometheus:ro" prom/prometheus:v2.54.1 check config /etc/prometheus/prometheus.yml
docker run --rm --entrypoint /bin/promtool -v "C:/Users/ADBERILGEN/Documents/parkio/docker/prometheus:/etc/prometheus:ro" prom/prometheus:v2.54.1 check rules /etc/prometheus/trust-shadow-recording-rules.yml
```

Result:
- config valid
- all five referenced rule files found
- trust-shadow rule file valid with 4 rules

Repository fixes required for this:
- `docker/docker-compose.yml` now mounts
  `outcome-validation-recording-rules.yml` and `trust-shadow-recording-rules.yml`
  into `/etc/prometheus/`
- `.github/workflows/observability-validation.yml` now explicitly runs
  `promtool check rules /etc/prometheus/trust-shadow-recording-rules.yml`

## 11. Grafana validation method and result

Structural validation lives in:
- `services/parking-service/src/test/java/com/parkio/parking/infrastructure/metrics/TrustObservabilityConfigTest.java`
  - `grafanaDashboardAndProvisioningResolveTrustDashboard()`
  - `dashboardQueriesReferenceKnownRecordingOrRawMetrics()`

Validated files:
- `docker/grafana/provisioning/dashboards/parkio-trust-shadow.json`
- `docker/grafana/provisioning/dashboards/dashboards.yml`
- `docker/docker-compose.yml`

Checks performed:
- JSON parses
- dashboard UID is `parkio-trust-shadow`
- panel IDs are unique
- datasource UID is `parkio-prometheus`
- provider path is `/etc/grafana/provisioning/dashboards`
- compose mounts `./grafana/provisioning:/etc/grafana/provisioning:ro`

This is a deterministic structural validation, not a claim of full upstream Grafana
schema certification.

## 12. CI/Gradle validation commands

Repository-aligned commands used:

```bash
./gradlew :services:parking-service:test --tests "com.parkio.parking.infrastructure.metrics.TrustObservabilityConfigTest" --tests "com.parkio.parking.trust.architecture.TrustPackageIndependenceTest"
./gradlew -P"parkio.integrationTest.requireDocker=true" :services:parking-service:integrationTest --tests "com.parkio.parking.infrastructure.persistence.trust.TrustShadowMigrationPostgresIT" --tests "com.parkio.parking.infrastructure.persistence.trust.TrustShadowPersistencePostgresIT"
./gradlew -P"parkio.integrationTest.requireDocker=true" :services:parking-service:test :services:parking-service:integrationTest
docker compose --env-file docker/.env.example -f docker/docker-compose.yml config --quiet
```

CI integration updated:
- `.github/workflows/observability-validation.yml`

## 13. Encoding/file-integrity audit

Encoding validation lives in:
- `TrustObservabilityConfigTest.trustRelatedFilesContainNoNulBytesOrUtf8Bom()`

During WP-05.11A, the audit caught and removed NUL-byte contamination in:
- `services/parking-service/src/main/resources/db/migration/V23__trust_shadow_ledger.sql`

The trust-related Java, YAML, JSON, SQL, and doc files used by this package now pass the
NUL/BOM guard.

## 14. Git-status and tracked-file audit

Current branch and HEAD at audit time:
- branch: `decision`
- HEAD: `550848277748cf086a738c7135f26f1ff27ae9e8`

Observed state:
- the worktree already contains a large mixed WP-05 diff spanning Decision, Outcome,
  Availability, Trust, docs, and observability assets
- key WP-05.11 files such as `V23__trust_shadow_ledger.sql`,
  `wp-05-trust-engine-shadow.md`, `parkio-trust-shadow.json`, and
  `trust-shadow-recording-rules.yml` are still untracked in the current worktree
- generated `.gradle` noise was present in the original audit, but the validation work in
  WP-05.11A did not add destructive cleanup

## 15. Remaining limitations

- The repository still has many untracked WP-05 files outside this closure; WP-05.11A proves
  behavior but does not stage or commit them.
- The Grafana checks are structural and repository-local; they do not claim formal upstream
  dashboard schema certification beyond JSON/provisioning correctness.

## 16. Exact commands and results

Successful validation commands run in this closure:

```bash
./gradlew :services:parking-service:test --tests "com.parkio.parking.infrastructure.metrics.TrustObservabilityConfigTest" --tests "com.parkio.parking.trust.architecture.TrustPackageIndependenceTest"
./gradlew -P"parkio.integrationTest.requireDocker=true" :services:parking-service:integrationTest --tests "com.parkio.parking.infrastructure.persistence.trust.TrustShadowMigrationPostgresIT" --tests "com.parkio.parking.infrastructure.persistence.trust.TrustShadowPersistencePostgresIT"
docker run --rm --entrypoint /bin/promtool -v "C:/Users/ADBERILGEN/Documents/parkio/docker/prometheus:/etc/prometheus:ro" prom/prometheus:v2.54.1 check config /etc/prometheus/prometheus.yml
docker run --rm --entrypoint /bin/promtool -v "C:/Users/ADBERILGEN/Documents/parkio/docker/prometheus:/etc/prometheus:ro" prom/prometheus:v2.54.1 check rules /etc/prometheus/trust-shadow-recording-rules.yml
docker compose --env-file docker/.env.example -f docker/docker-compose.yml config --quiet
./gradlew -P"parkio.integrationTest.requireDocker=true" :services:parking-service:test :services:parking-service:integrationTest
```

All of the above completed successfully at the end of the closure work.

## 17. WP-05.12 readiness decision

Decision: **WP-05.11A is ready for review, but not yet repository-clean.**

Reason:
- trust shadow migration, transaction, concurrency, replay, Prometheus, Grafana, and file-integrity
  checks are now proven in-repo
- parking-service unit and integration suites are green with the new trust verification in place
- however, the broader WP-05 worktree still contains many untracked files and has not yet been
  turned into a clean tracked checkpoint
