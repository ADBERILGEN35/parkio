-- Stands in for a long migration (an index build over a large table): it runs longer than the
-- idle-in-transaction guard FlywayLockIdleGuardIT sets.
SELECT pg_sleep(3);
CREATE TABLE flyway_guard_slow (id integer);
