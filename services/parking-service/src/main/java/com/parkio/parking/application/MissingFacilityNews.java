package com.parkio.parking.application;

import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import org.slf4j.event.Level;

/**
 * How loud a log line about missing car parks is. A gap can stay for months (İZUM, #523) and is reported by every
 * run, so only a line that tells something new is a warning. Kept in memory: the first run after a start warns.
 */
final class MissingFacilityNews {

    private final Map<String, Map<String, Set<String>>> logged = new ConcurrentHashMap<>();

    /** {@code WARN} unless this line was the last time about the same missing car parks. */
    Level level(String sourceKey, String line, Set<String> missing) {
        Set<String> before = logged.computeIfAbsent(sourceKey, key -> new ConcurrentHashMap<>()).put(line, missing);
        return missing.equals(before) ? Level.INFO : Level.WARN;
    }

    /** No car park is missing any more, so the next gap is news even if it is the same one. */
    void closed(String sourceKey) {
        logged.remove(sourceKey);
    }
}
