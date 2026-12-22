-- What kind of traffic caused an evaluation (stated by the operator's configuration, never derived from
-- or linked to a user), so the hourly rollups can report organic evidence apart from test traffic. Rows
-- written before this column, and rows an older image writes, are UNKNOWN: nobody classified them, and
-- unclassified evidence never counts as organic.
--
-- The constant default only changes the catalog; the check is validated against the table under the same
-- short lock. The table holds one day of evaluations and is empty while the evaluation flag is off.
-- lock_timeout as in V53.
SELECT set_config('lock_timeout', '5s', true);

ALTER TABLE ranking_evaluations
    ADD COLUMN IF NOT EXISTS traffic_class VARCHAR(32) NOT NULL DEFAULT 'UNKNOWN'
        CONSTRAINT chk_ranking_evaluations_traffic_class
            CHECK (traffic_class IN ('UNKNOWN', 'ORGANIC', 'CONTROLLED_QA'));
