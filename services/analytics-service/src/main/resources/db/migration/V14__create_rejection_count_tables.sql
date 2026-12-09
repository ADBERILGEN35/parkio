-- The occurredAt of the earliest event of a type this service has consumed: tells the consumer
-- from which moment a producer release is known to be running. Additive: the previous image
-- never reads or writes this table.
CREATE TABLE IF NOT EXISTS event_producer_milestones (
    milestone         VARCHAR(64) NOT NULL,
    first_occurred_at TIMESTAMPTZ NOT NULL,
    recorded_at       TIMESTAMPTZ NOT NULL,
    CONSTRAINT pk_event_producer_milestones PRIMARY KEY (milestone)
);
