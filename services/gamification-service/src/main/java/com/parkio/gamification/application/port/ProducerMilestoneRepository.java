package com.parkio.gamification.application.port;

import java.time.Instant;
import java.util.Optional;

/** The earliest occurredAt seen per event type, so a consumer knows when a producer release runs. */
public interface ProducerMilestoneRepository {

    Optional<Instant> firstSeen(String milestone);

    /** Keeps the earliest {@code occurredAt} recorded for the milestone. */
    void recordSeen(String milestone, Instant occurredAt, Instant now);
}
