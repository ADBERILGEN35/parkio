-- Staff read the reports behind a case and the reports that opened no case, newest first
-- (GET /cases/{caseId}/reports, GET /reports?withoutCase=true). Indexes only: no row is
-- changed and no constraint is added, so this cannot fail on existing data, and the previous
-- image, which never reads these indexes, keeps working. The case index also serves the
-- "has this reporter already fed the case" check every serious report makes.
CREATE INDEX IF NOT EXISTS idx_user_reports_case ON user_reports (case_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_reports_without_case ON user_reports (created_at DESC) WHERE case_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_user_reports_created ON user_reports (created_at DESC);
