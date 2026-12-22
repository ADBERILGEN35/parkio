package com.parkio.parking.application;

import java.time.Instant;
import java.time.LocalDate;
import java.time.Period;
import java.time.ZoneOffset;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.List;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Car parks an operator has recorded as missing from the İZUM feed, so that a gap somebody already knows
 * about does not keep the incomplete-snapshot alert firing and hide the next one.
 *
 * <p>An entry is {@code externalId:lastSeen:acknowledged}, both ISO dates in UTC. It covers one absence of
 * one car park, and it ends by itself:
 * <ul>
 *   <li>the car park was seen after {@code lastSeen}: it came back, and leaving again is a new absence;</li>
 *   <li>{@link #REVIEW_AFTER} has passed since {@code acknowledged}: somebody has to look again, and either
 *       record a new date or deactivate the car park.</li>
 * </ul>
 * An entry that cannot be read, or that was not acknowledged after its last sighting, covers nothing and is
 * logged; one acknowledged in the future covers nothing until that day. A mistake here leaves the alert firing,
 * it never silences it.
 *
 * <p>The single word {@value #NO_ENTRIES} is an empty list: the Compose overlay replaces an empty value with
 * its default, so an empty variable cannot clear the list there.
 */
public final class KnownFeedAbsences {
    private static final Logger log = LoggerFactory.getLogger(KnownFeedAbsences.class);
    private static final String NO_ENTRIES = "none";
    /** Fixed on purpose: a longer silence needs a new acknowledgement, not a setting. */
    public static final Period REVIEW_AFTER = Period.ofDays(45);

    private record Entry(String externalId, LocalDate lastSeen, LocalDate acknowledged) {}

    private final List<Entry> entries;

    private KnownFeedAbsences(List<Entry> entries) {
        this.entries = List.copyOf(entries);
    }

    public static KnownFeedAbsences none() {
        return new KnownFeedAbsences(List.of());
    }

    public static KnownFeedAbsences parse(List<String> values) {
        if (values.size() == 1 && values.get(0) != null && NO_ENTRIES.equalsIgnoreCase(values.get(0).strip())) {
            return none();
        }
        List<Entry> entries = new ArrayList<>();
        for (int i = 0; i < values.size(); i++) {
            String value = values.get(i);
            if (value == null || value.isBlank()) {
                continue;
            }
            Entry entry = parse(value);
            if (entry == null) {
                // The position is enough to find it; the text is operator input and stays out of the log.
                log.warn("municipal_known_absence_ignored position={} reason=unreadable", i + 1);
            } else {
                entries.add(entry);
            }
        }
        return new KnownFeedAbsences(entries);
    }

    private static Entry parse(String value) {
        String[] parts = value.split(":", -1);
        if (parts.length != 3 || parts[0].isBlank()) {
            return null;
        }
        try {
            LocalDate lastSeen = LocalDate.parse(parts[1].strip());
            LocalDate acknowledged = LocalDate.parse(parts[2].strip());
            // The day of the last sighting must be over: a return on that same day would not be noticed.
            return acknowledged.isAfter(lastSeen) ? new Entry(parts[0].strip(), lastSeen, acknowledged) : null;
        } catch (DateTimeParseException unreadable) {
            return null;
        }
    }

    /** Whether an entry names this car park at all; whether it still holds is {@link #covers}. */
    boolean names(String externalId) {
        return entries.stream().anyMatch(entry -> entry.externalId().equals(externalId));
    }

    /** Whether the absence of this car park, last seen at {@code lastSeenAt}, is recorded and not yet due for review. */
    boolean covers(String externalId, Instant lastSeenAt, Instant now) {
        if (lastSeenAt == null) {
            return false;
        }
        LocalDate seen = lastSeenAt.atZone(ZoneOffset.UTC).toLocalDate();
        LocalDate today = now.atZone(ZoneOffset.UTC).toLocalDate();
        return entries.stream().anyMatch(entry -> entry.externalId().equals(externalId)
                && !seen.isAfter(entry.lastSeen())
                && !today.isBefore(entry.acknowledged())
                && today.isBefore(entry.acknowledged().plus(REVIEW_AFTER)));
    }
}
