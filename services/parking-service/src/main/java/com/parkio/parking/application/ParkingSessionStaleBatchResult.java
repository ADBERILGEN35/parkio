package com.parkio.parking.application;

/**
 * One page of stale-session scheduler work.
 *
 * @param examined candidate rows loaded for this page (0 means the page was empty)
 * @param succeeded successful completions / reminders / deletions in this page
 * @param failed    rows that failed and stay as they were; a row its owner changed meanwhile is not one
 */
public record ParkingSessionStaleBatchResult(int examined, int succeeded, int failed) {

    public ParkingSessionStaleBatchResult(int examined, int succeeded) {
        this(examined, succeeded, 0);
    }

    public static ParkingSessionStaleBatchResult empty() {
        return new ParkingSessionStaleBatchResult(0, 0);
    }

    /** True when there is no further work for this drain (empty page or no progress). */
    public boolean exhausted() {
        return examined == 0 || succeeded == 0;
    }
}