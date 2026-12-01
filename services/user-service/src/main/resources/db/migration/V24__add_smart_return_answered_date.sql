-- #770: the local day (Smart Return zone, Europe/Istanbul by default) a "today" answer was given on.
-- smart_return_today_date stays the day of a plan's return (#717), which the return check runs on; an
-- answer counts for the day it was given, whatever the return time. Rows saved before this column, or by
-- an older instance during a deploy, have no answer day and count for smart_return_today_date, as before.
ALTER TABLE user_preferences
    ADD COLUMN smart_return_answered_date DATE;
