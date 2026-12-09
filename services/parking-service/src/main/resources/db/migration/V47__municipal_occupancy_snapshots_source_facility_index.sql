-- PKEXT-10 / PKDB-03: the occupancy retention asks, for each snapshot older than the cutoff, for the
-- newest snapshot of the same facility and source. Neither existing index has both columns, so a probe
-- through either one reads the other dimension's rows until it meets the pair: with a source whose feed
-- stopped long ago, that is every newer snapshot of the facility or of the source, for each row. This
-- index answers both retention probes exactly. No rows change here.
--
-- Plain CREATE INDEX, as V42: the repository has no CONCURRENTLY migration. It blocks inserts into the
-- table while it builds (measured in the pull request on 1,000,000 synthetic rows). Both existing indexes
-- stay in use: (facility_id, fetched_at DESC) serves the latest-snapshot reads of the facility list and
-- (source_id, fetched_at DESC) the retention's oldest-first scan of a source.
--
-- lock_timeout bounds the wait for the SHARE lock behind an open write (a running sync): the migration
-- fails and the service does not start, instead of every later insert queueing behind the waiting
-- CREATE INDEX. set_config(..., true) is SET LOCAL as a function, as in notification-service V17 and V19:
-- it ends with Flyway's migration transaction.
SELECT set_config('lock_timeout', '5s', true);

CREATE INDEX IF NOT EXISTS idx_municipal_occupancy_snapshots_source_facility_fetched
    ON municipal_occupancy_snapshots (source_id, facility_id, fetched_at DESC);
