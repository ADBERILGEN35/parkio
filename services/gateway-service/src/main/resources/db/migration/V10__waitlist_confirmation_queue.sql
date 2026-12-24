-- The waitlist sends a limited number of mails a day (parkio.waitlist.mail.daily-limit). A sign-up above it is stored
-- and waits here for its confirmation mail. An older gateway leaves the column and the table alone.
-- The column is nullable and has no default, so waitlist_interest is not rewritten. The index build reads
-- waitlist_interest once and holds back its writes meanwhile; the table has one row per address on the waitlist, and
-- 100,000 rows take about 0.2 seconds. lock_timeout bounds the wait for a lock.
SELECT set_config('lock_timeout', '5s', true);

ALTER TABLE waitlist_interest
    ADD COLUMN confirmation_queued_at TIMESTAMP WITH TIME ZONE;

COMMENT ON COLUMN waitlist_interest.confirmation_queued_at IS
    'Since when a PENDING row waits for its confirmation mail, or when a failed one is tried again; NULL when none is outstanding.';

CREATE INDEX idx_waitlist_interest_status_confirmation_queued_at
    ON waitlist_interest (status, confirmation_queued_at);

-- One row: the number of mails on the latest day (UTC, like the provider's own daily quota) that sent any.
CREATE TABLE waitlist_mail_count (
    id SMALLINT PRIMARY KEY,
    mail_day DATE NOT NULL,
    sent INT NOT NULL,
    CONSTRAINT chk_waitlist_mail_count_one_row CHECK (id = 1)
);

INSERT INTO waitlist_mail_count (id, mail_day, sent) VALUES (1, DATE '1970-01-01', 0);
