-- Validation-result retention: finds the oldest results without a full scan. Additive only.
-- lock_timeout bounds the wait for the SHARE lock behind a long writer: the migration fails and the
-- service retries at its next start instead of queueing writes behind the index build.
SELECT set_config('lock_timeout', '5s', true);
CREATE INDEX IF NOT EXISTS idx_ai_validation_results_created_at ON ai_validation_results (created_at, id);
