# Database Migration Governance

Never edit applied Flyway migrations. Parking WP-05: V20-V26 forward-only.

Expand/contract: nullable columns first; destructive changes require PRR.

Tests: Testcontainers upgrade path. Monotonicity: OperationalReadinessGovernanceTest.

Managed PostgreSQL: `parkio_parking` begins at V2 behind an explicit Flyway baseline — the migration role may not run `CREATE EXTENSION`. See [managed-parking-flyway-baseline.md](managed-parking-flyway-baseline.md).

## Locks

A migration runs while people use the app. A statement that reads or rewrites a whole table keeps others from writing to
it, some also from reading. While it waits for its lock, every later statement on that table waits behind it.

- Say in a comment how large the table is, or how long the statement takes, and limit the wait for the lock before the
  first statement that needs it:

  ```sql
  -- parking_spots has about 3,000 rows; the build takes less than a second.
  SELECT set_config('lock_timeout', '5s', true);
  ```

  Without its lock the migration then fails, and the service tries again at its next start. V47 and V60 of
  parking-service are examples. Set the limit also for a statement that needs its lock only for a moment, such as
  `DROP INDEX` or `ADD COLUMN`.
- Fill a new column in a migration of its own. After an `ALTER TABLE` in the same migration an `UPDATE` or `DELETE` keeps
  the strongest lock on the table until the migration ends, and nobody can even read it.
- Add a `CHECK` or `FOREIGN KEY` to an existing table as `NOT VALID` and run `VALIDATE CONSTRAINT` in a later migration.
  In the same migration the lock of the first statement stays during the check.
- For `NOT NULL` on an existing column, do the same with `CHECK (column IS NOT NULL)`. `SET NOT NULL` in the migration
  after that does not read the table any more.
- A new column without a default, or with a constant one, changes only the catalogue. `gen_random_uuid()`, an identity and
  a generated column rewrite the table.
- `CONCURRENTLY` never stands in a migration. `CREATE INDEX CONCURRENTLY` waits for every open transaction, with Flyway's
  default lock also for Flyway's own: the service never starts. After a kill an INVALID index stays, and `IF NOT EXISTS`
  takes it for the finished one. For a large table an operator builds the index that way before the release
  ([procedure](sql/parking-session-indexes-concurrent.md)); the migration has `CREATE INDEX IF NOT EXISTS` and a `DO`
  block that refuses an index that is INVALID or defined in another way. V23 of notification-service is the model.

`scripts/ci/check_migration_locks.py` refuses a new migration that holds a whole existing table without the limit and the
comment. The CI gate runs it for each pull request; before a push, `python3 scripts/ci/check_migration_locks.py` compares
with `origin/api`.
