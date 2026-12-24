package com.parkio.parking.application;

import java.util.HashSet;
import java.util.Set;
import java.util.UUID;

/**
 * The spots that the expiry job could not expire. One that never can be is in every batch of every run, so each is
 * warned of once a run, and with its stack trace only in the first of the runs that fail at it.
 */
public final class UnexpiredSpots {

    private Set<UUID> lastRun = Set.of();
    private Set<UUID> thisRun = new HashSet<>();

    public void startRun() {
        lastRun = thisRun;
        thisRun = new HashSet<>();
    }

    /** @return whether this run fails at the spot for the first time */
    public boolean add(UUID spotId) {
        return thisRun.add(spotId);
    }

    public boolean failedLastRun(UUID spotId) {
        return lastRun.contains(spotId);
    }
}
