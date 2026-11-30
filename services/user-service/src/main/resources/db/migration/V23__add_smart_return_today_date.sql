-- #717: the local day (Smart Return zone, Europe/Istanbul by default) that the "today" answer or plan
-- belongs to. An answer or plan from an earlier day counts as not answered, and its return check never runs.
ALTER TABLE user_preferences
    ADD COLUMN smart_return_today_date DATE;

-- A plan made before this column existed keeps the local day of its return. Other answers ("not by car",
-- cancelled) have no time to derive a day from; they count as not answered and are asked again once.
UPDATE user_preferences
   SET smart_return_today_date = (today_expected_return_at AT TIME ZONE 'Europe/Istanbul')::date
 WHERE today_expected_return_at IS NOT NULL
   AND smart_return_today_status IN ('LEFT_BY_CAR', 'RETURN_CHECK_IN_PROGRESS');
