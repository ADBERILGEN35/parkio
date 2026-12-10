-- Validation-result retention: finds the oldest results without a full scan. Additive only.
CREATE INDEX IF NOT EXISTS idx_ai_validation_results_created_at ON ai_validation_results (created_at, id);
