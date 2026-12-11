-- Indexes for the record retention jobs. No rows change here.
--
-- A sync run can be deleted only when no occupancy snapshot refers to it. Without an index on the
-- reference, the check of each deleted run (the job's own and the foreign key's) reads the whole
-- snapshot table. The run, calibration and readiness indexes let each batch take the oldest rows
-- without reading and sorting the table.
--
-- Plain CREATE INDEX, as V47, which built an index over municipal_occupancy_snapshots the same way: the
-- build reads the table once and blocks its inserts meanwhile (the next sync waits for it). The
-- calibration tables are written only while calibration is on (off by default). lock_timeout as in V53.
SELECT set_config('lock_timeout', '5s', true);

CREATE INDEX IF NOT EXISTS idx_municipal_occupancy_snapshots_sync_run
    ON municipal_occupancy_snapshots (sync_run_id);

CREATE INDEX IF NOT EXISTS idx_municipal_source_sync_runs_started
    ON municipal_source_sync_runs (started_at);

CREATE INDEX IF NOT EXISTS idx_calibration_observation_created
    ON calibration_observation (created_at);

CREATE INDEX IF NOT EXISTS idx_calibration_report_created
    ON calibration_report (created_at);

CREATE INDEX IF NOT EXISTS idx_calibration_readiness_assessment_created
    ON calibration_readiness_assessment (created_at);
