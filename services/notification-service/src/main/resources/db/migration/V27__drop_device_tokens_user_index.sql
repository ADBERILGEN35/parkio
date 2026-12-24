-- An index that every registration of a device kept up to date and no query needs: idx_device_tokens_user (user_id) of
-- V2. The unique (user_id, token) starts with the same column and serves the queries by user, the push recipients and
-- the deletion of an account, instead. The previous image runs the same queries on it, so a step back needs nothing.
--
-- idx_outbox_events_unpublished stays in this service: since V13 it is the index of the outbox relay. The services that
-- drop an index of that name have a partial one for it.
--
-- A drop reads no rows, whatever the size of the table, but takes an exclusive lock for a moment: lock_timeout bounds
-- the wait for it. The migration then fails and the service does not start, instead of every registration queueing
-- behind it. set_config(..., true) is SET LOCAL as a function: it ends with this migration.
SELECT set_config('lock_timeout', '5s', true);

DROP INDEX IF EXISTS idx_device_tokens_user;
