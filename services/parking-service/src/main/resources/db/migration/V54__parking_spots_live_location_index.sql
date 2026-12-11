-- The nearby search lists only live spots (ACTIVE and VERIFIED, and SUSPICIOUS ones when listed), but
-- the only spatial index covers every spot ever stored, and expired spots are never deleted. For a wide
-- radius with fewer live spots than the page, a nearest-first walk of that index visits every stored
-- spot in the circle before it stops. This index holds the live spots only. The full index stays for
-- the other spatial reads. No rows change here.
--
-- The predicate is written the way the search writes its status filter, an IN list of ACTIVE and
-- VERIFIED OR a SUSPICIOUS arm. A single IN list of the three statuses would still serve that search
-- in a bitmap scan, which matches each arm of its OR filter on its own, but PostgreSQL could not prove
-- the whole filter against it: the search that lists SUSPICIOUS spots (and its generic prepared plan)
-- could not walk it nearest-first, the ordered scan that stops after one page on a wide radius.
--
-- Plain CREATE INDEX, as V47: the build reads parking_spots once and blocks writes to it meanwhile;
-- the index itself is small (live spots only). lock_timeout as in V53.
SELECT set_config('lock_timeout', '5s', true);

CREATE INDEX IF NOT EXISTS idx_parking_spots_location_live
    ON parking_spots USING GIST (location)
    WHERE status IN ('ACTIVE', 'VERIFIED') OR status = 'SUSPICIOUS';
