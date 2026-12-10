-- The staff case list without a status filter (GET /api/v1/moderation/cases) shows the cases that still wait
-- first, newest first within each group:
--   ORDER BY CASE WHEN status IN ('OPEN', 'IN_REVIEW') THEN 0 ELSE 1 END, opened_at DESC, id
-- No index held that order, so every page read the whole table and sorted it, and the table only grows
-- (every review queue decision adds a closed case). This index holds exactly that order, so a page reads its
-- own rows and stops.
--
-- Expand-only: one new index, nothing else changes. It is not unique, so it cannot fail on existing data, and
-- the previous image, which orders by the same expression with bound statuses, keeps working without it.
--
-- Not CONCURRENTLY: CREATE INDEX CONCURRENTLY cannot run in Flyway's migration transaction, and a failed build
-- leaves an INVALID index to drop by hand. moderation_cases holds one row per case ever opened (thousands, not
-- millions), so the build is short; it holds a SHARE lock that holds back new cases and decisions until it is
-- done, but not reads. Where the table is large, an operator creates the same index CONCURRENTLY before the
-- deploy; IF NOT EXISTS keeps it.
--
-- lock_timeout bounds the wait for the SHARE lock behind a long writer: the migration fails and the service
-- does not start, instead of new cases queueing behind it. set_config(..., true) is SET LOCAL as a function:
-- it ends with Flyway's migration transaction, and it stays silent where a file is run without a transaction.
--
-- IF NOT EXISTS accepts any index of that name, so the DO block then refuses one that cannot serve: INVALID or
-- not ready, as a failed or interrupted CREATE INDEX CONCURRENTLY leaves it, or defined in any other way. Drop
-- such an index and deploy again. PostgreSQL prints the CASE of the definition over several indented lines, so
-- the definition is compared with its white space folded.
-- The expected text is PostgreSQL 16's output; the deployed postgres image is pinned by digest (16-alpine).
SELECT set_config('lock_timeout', '5s', true);

CREATE INDEX IF NOT EXISTS idx_moderation_cases_staff_order
    ON moderation_cases ((CASE WHEN status IN ('OPEN', 'IN_REVIEW') THEN 0 ELSE 1 END), opened_at DESC, id);

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index i
        WHERE i.indexrelid = to_regclass('idx_moderation_cases_staff_order')
          AND i.indrelid = to_regclass('moderation_cases')
          AND i.indisvalid
          AND i.indisready
          AND regexp_replace(regexp_replace(regexp_replace(regexp_replace(pg_get_indexdef(i.indexrelid),
                  '\s+', ' ', 'g'), '\( ', '(', 'g'), ' \)', ')', 'g'), ' ON \S+ USING ', ' ON moderation_cases USING ')
              = 'CREATE INDEX idx_moderation_cases_staff_order ON moderation_cases USING btree ((CASE WHEN '
                || '((status)::text = ANY ((ARRAY[''OPEN''::character varying, ''IN_REVIEW''::character varying])'
                || '::text[])) THEN 0 ELSE 1 END), opened_at DESC, id)'
    ) THEN
        RAISE EXCEPTION 'idx_moderation_cases_staff_order is not a valid btree index on moderation_cases in the staff list order (found: %): drop it and deploy again',
            coalesce(pg_get_indexdef(to_regclass('idx_moderation_cases_staff_order')), 'none');
    END IF;
END
$$;
