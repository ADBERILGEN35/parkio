package com.parkio.parking.application;

import com.parkio.parking.externalsource.RejectedMunicipalRecord;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Remembers per source which records the last runs rejected. A provider whose list carries the same few bad
 * records run after run (at most {@code maxShare} of what it sends, for {@code minRuns} runs in a row) is
 * describing its data, not cutting its feed short, so such a run may remove car parks that left the list.
 * Kept in memory: a restart counts again from zero, which only delays a removal.
 */
public final class StableRejectedRecords {

    private final int minRuns;
    private final double maxShare;
    private final Map<String, Streak> streaks = new ConcurrentHashMap<>();

    public StableRejectedRecords(int minRuns, double maxShare) {
        this.minRuns = Math.max(1, minRuns);
        this.maxShare = Math.min(1d, Math.max(0d, maxShare));
    }

    /** Three runs and 2% (decision D-P10), the defaults of the settings. */
    public static StableRejectedRecords defaults() {
        return new StableRejectedRecords(3, 0.02d);
    }

    /**
     * Records this run's rejected set and says whether it is the same, small set for enough runs in a row.
     * A run without rejected records, or whose adapter does not report them, ends the streak.
     */
    public boolean observe(String sourceKey, List<RejectedMunicipalRecord> rejected, int received) {
        if (rejected == null || rejected.isEmpty() || received <= 0) {
            streaks.remove(sourceKey);
            return false;
        }
        Set<String> keys = keys(rejected);
        Streak streak = streaks.merge(sourceKey, new Streak(keys, 1),
                (prior, first) -> prior.keys().equals(keys) ? new Streak(keys, prior.runs() + 1) : first);
        return streak.runs() >= minRuns && rejected.size() <= maxShare * received;
    }

    /** A run that reconciled on its own ends the streak. */
    public void reset(String sourceKey) {
        streaks.remove(sourceKey);
    }

    /** A record is its id and reasons; records without an id are told apart by how many there are. */
    private static Set<String> keys(List<RejectedMunicipalRecord> rejected) {
        Map<String, Integer> occurrences = new HashMap<>();
        Set<String> keys = new HashSet<>();
        for (RejectedMunicipalRecord record : rejected) {
            String key = (record.externalId() == null ? "" : record.externalId())
                    + "\u0000" + String.join(",", record.reasons().stream().sorted().toList());
            keys.add(key + "\u0000" + occurrences.merge(key, 1, Integer::sum));
        }
        return keys;
    }

    private record Streak(Set<String> keys, int runs) {
    }
}
