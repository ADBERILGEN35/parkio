-- N4 (review of #1001): with trust-policy-v2 each trust update asks for the latest evaluation of the running
-- policy version (the fast-path check) and for the rows of the evidence's spot (its group prior); a refold reads
-- the version's rows in order. V23's (subject_type, subject_id, trust_domain, evaluated_at, id) has neither the
-- version nor the spot, so each of these read every row of the subject and filtered them. These two indexes
-- answer them exactly: the first also gives max(evaluated_at) and the canonical order without a sort, the second
-- the spot's rows in order. V23's index stays: older images and the all-versions replay read through it.
-- No rows change; the images before this release run unchanged against the schema.
--
-- Plain CREATE INDEX, as V42, V47 and V49: the repository has no CONCURRENTLY migration. It blocks inserts into
-- trust_ledger while it builds; the only writer is the trust shadow job, which starts after Flyway.
-- lock_timeout bounds the wait for the SHARE lock behind an open write: the migration fails and the service
-- does not start, instead of every later insert queueing behind the waiting CREATE INDEX. set_config(..., true)
-- is SET LOCAL as a function: it ends with Flyway's migration transaction.
SELECT set_config('lock_timeout', '5s', true);

CREATE INDEX IF NOT EXISTS idx_trust_ledger_subject_domain_version_evaluated
    ON trust_ledger (subject_type, subject_id, trust_domain, trust_policy_version, evaluated_at, id);

CREATE INDEX IF NOT EXISTS idx_trust_ledger_subject_domain_version_group
    ON trust_ledger (subject_type, subject_id, trust_domain, trust_policy_version, source_evidence_group_id,
                     evaluated_at, id);
