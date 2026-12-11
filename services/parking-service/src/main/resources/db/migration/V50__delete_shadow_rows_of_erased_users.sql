-- D-C1 (PKTRUST-12): account erasure now deletes the user's rows in the trust, fraud and reward shadow
-- ledgers, the trust snapshot and the calibration copies of the trust and fraud evaluations, instead of
-- moving them to the shared erased-user id (AccountErasureHandler.ERASED_USER_SENTINEL). This deletes
-- what earlier erasures moved there. Data only: no schema change, so the images before this release run
-- unchanged against it. Run again after it (a rollback), they write such rows anew: their erasure moves a
-- later erasure's rows to the shared id, and their trust, reward and fraud claims do not leave out the
-- erased owners' spots, so they ledger those outcomes again under the shared id. This migration does not
-- run a second time; the shadow jobs of this release delete those rows the same way, a batch at the start
-- of each run (ErasedUserShadowRowsAdapter), so a roll forward needs no operator step.
-- Forward-only and idempotent: a second run finds nothing. The rows are derived shadow data that nothing
-- user-facing reads; a rollback does not bring them back (D-C1, "Undo").
-- Each DELETE finds its rows through an index: V46's subject_id indexes on the four shadow tables and
-- V26's unique (engine_type, source_evaluation_id, label_source_id) on calibration_observation. Only the
-- shadow jobs write these tables; lock_timeout bounds the wait behind one of their open rows: the
-- migration fails and the service does not start, instead of waiting without end.
-- set_config(..., true) is SET LOCAL as a function, as in V47 and V49: it ends with Flyway's transaction.
SELECT set_config('lock_timeout', '5s', true);

-- The calibration copies first: they are found through the ledger rows deleted below.
DELETE FROM calibration_observation
WHERE engine_type = 'TRUST'
  AND source_evaluation_id IN (
      SELECT evaluation_id FROM trust_ledger WHERE subject_id = '00000000-0000-4000-8000-000000000001');

DELETE FROM calibration_observation
WHERE engine_type = 'FRAUD'
  AND source_evaluation_id IN (
      SELECT evaluation_id FROM fraud_evaluation_ledger WHERE subject_id = '00000000-0000-4000-8000-000000000001');

DELETE FROM trust_ledger WHERE subject_id = '00000000-0000-4000-8000-000000000001';

DELETE FROM trust_snapshot WHERE subject_id = '00000000-0000-4000-8000-000000000001';

DELETE FROM fraud_evaluation_ledger WHERE subject_id = '00000000-0000-4000-8000-000000000001';

DELETE FROM pending_reward_ledger WHERE reward_subject_id = '00000000-0000-4000-8000-000000000001';
