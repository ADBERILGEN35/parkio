# Database Migration Governance

Never edit an applied Flyway migration: every change is a new one, and forward only. The newest one of a service has
the highest number in `services/<service>/src/main/resources/db/migration`.

A database keeps the checksum of every migration that it has run. After a change to the file, a new name or its
removal, the service does not start there any more. So the CI gate refuses all three for a migration that `api` has,
also when no release has brought it to production yet. Line ends and a byte order mark do not count, and a migration
that only the branch has stays changeable.

Only a file that no database can have run is corrected in place, because no later migration runs before it. Three files
were like that, in notification-service (V13), user-service (V15) and parking-service (V19): they were UTF-16, and
PostgreSQL refused them. The change then brings a comment that says so, and the check reads the file like a new one:

```sql
-- No database has run this: PostgreSQL refused the file, which was UTF-16.
```

To take such a migration out, keep the file with this comment and `SELECT 1;`.

Expand/contract: nullable columns first; destructive changes require PRR.

Tests: Testcontainers upgrade path. Monotonicity: OperationalReadinessGovernanceTest.

Managed PostgreSQL: `parkio_parking` begins at V2 behind an explicit Flyway baseline — the migration role may not run `CREATE EXTENSION`. See [managed-parking-flyway-baseline.md](managed-parking-flyway-baseline.md).

## Locks

Flyway runs the migrations while a service starts, after its old container has stopped. As long as a statement reads or
rewrites a whole table, the service is not there. About four minutes after its start (`start_period` of 180 s and five
failed checks) the container counts as unhealthy. The statement also has to wait first for whoever has the table open,
such as a backup or an operator. `lock_timeout` limits this wait, not the time that the statement itself takes.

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
- A new column without a default, with a constant one or with `now()` changes only the catalogue. `gen_random_uuid()`, an
  identity and a generated column rewrite the table; the check assumes the same of every other function.
- `CONCURRENTLY` never stands in a migration. `CREATE INDEX CONCURRENTLY` waits for every open transaction, with Flyway's
  default lock also for Flyway's own: the service never starts. After a kill an INVALID index stays, and `IF NOT EXISTS`
  takes it for the finished one. For a large table an operator builds the index that way before the release
  ([procedure](sql/parking-session-indexes-concurrent.md)); the migration has `CREATE INDEX IF NOT EXISTS` and a `DO`
  block that refuses an index that is INVALID or defined in another way. V23 of notification-service is the model.

`scripts/ci/check_migration_locks.py` refuses a change to a merged migration, a new one that holds a whole existing table
without the limit and the comment, and `CONCURRENTLY` in any case. It only looks for words: whoever reviews the migration
has to read the comments, judge the time, and ask whether really no database has run a corrected file. What it does not
see stands at the top of the script. The CI gate runs it for each pull request; before a push,
`python3 scripts/ci/check_migration_locks.py` compares with `origin/api`.
