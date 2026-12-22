package com.parkio.parking.infrastructure.lifecycle;

import java.time.Instant;

/**
 * A clean-up of records that live in several tables and may only go together. {@link ParkingRecordRetentionJob}
 * runs every bean of this type with its other jobs: same schedule, dry run, gauge, counter and log line.
 */
public interface RecordGroupRetention {

    /** The job's name, as in {@code parkio.lifecycle.<name>.*}. */
    String name();

    ParkingRecordRetentionJob.Settings settings();

    /** Rows, over all its tables, of the records that are due at this cutoff. Changes nothing. */
    long countRows(Instant cutoff);

    /**
     * Deletes at most {@code batchSize} due records, oldest first, each in a transaction of its own, so a stop
     * leaves every record whole or gone. Returns the rows deleted.
     */
    long deleteBatch(Instant cutoff, int batchSize);
}
