-- An erasure used to leave the person's id on the spots they had rejected as a moderator (parking_spots.rejected_by).
-- The service now clears it with the account; this clears it for the accounts erased before.
--
-- One update of the few spots rejected by an erased account; the rejection itself stays. The version bump keeps a
-- copy that a running service loaded earlier from writing the id back. The table is read once; other sessions can
-- read and write it meanwhile, apart from the updated rows. lock_timeout bounds each wait for a lock: the migration
-- then fails without a change and the service tries again at its next start. Rolling back needs no step.
SELECT set_config('lock_timeout', '5s', true);

UPDATE parking_spots s
SET rejected_by = NULL, version = s.version + 1
FROM erased_user_tombstones e
WHERE s.rejected_by = e.auth_user_id;
