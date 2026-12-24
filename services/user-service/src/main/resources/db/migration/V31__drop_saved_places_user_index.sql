-- An index that every write of a saved place kept up to date and no query needs: idx_saved_places_user_profile_id
-- (user_profile_id) of V16. idx_saved_places_user_updated of the same migration starts with that column and serves the
-- queries by user and the deletion of an account instead. The previous image runs the same queries on it, so a step
-- back needs nothing here. Lock and timeout: as in V30.
SELECT set_config('lock_timeout', '5s', true);

DROP INDEX IF EXISTS idx_saved_places_user_profile_id;
