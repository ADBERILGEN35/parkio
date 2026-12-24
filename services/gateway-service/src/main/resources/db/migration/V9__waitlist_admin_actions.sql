-- What administrators did to entries of the waiting list: one row for each entry taken off, written in the
-- same transaction as the removal, so neither exists without the other. Rows are only added.
--
-- No address and no name (the removal takes both out of the entry itself), and no typed reason, which could
-- hold the address. actor_user_id is the administrator's account id, kept as in auth-service's audit log.
-- No foreign key: the row stays whatever becomes of the entry, and creating this table waits for no lock on
-- waitlist_interest.
CREATE TABLE waitlist_admin_actions (
    id UUID PRIMARY KEY,
    action VARCHAR(32) NOT NULL,
    interest_id UUID NOT NULL,
    actor_user_id UUID NOT NULL,
    correlation_id VARCHAR(64),
    occurred_at TIMESTAMP WITH TIME ZONE NOT NULL
);
