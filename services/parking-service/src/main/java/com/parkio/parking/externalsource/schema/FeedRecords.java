package com.parkio.parking.externalsource.schema;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.ArrayList;
import java.util.List;

/**
 * Reads a feed's records one at a time, so a record whose value cannot be read (a {@code "lat": "n/a"}) costs that
 * record only. Reading the array in one call would fail the whole run for it.
 */
public final class FeedRecords {

    private FeedRecords() {
    }

    /**
     * Every element bound to {@code type}, in feed order. An element that is not an object or cannot be bound
     * becomes {@code null}, which the record validators reject like a missing record.
     */
    public static <T> List<T> bindEach(ObjectMapper mapper, JsonNode payload, Class<T> type) {
        if (payload == null || !payload.isArray()) {
            throw new IllegalArgumentException("Expected a JSON array");
        }
        List<T> records = new ArrayList<>(payload.size());
        for (JsonNode element : payload) {
            if (element == null || !element.isObject()) {
                records.add(null);
                continue;
            }
            try {
                records.add(mapper.treeToValue(element, type));
            } catch (JsonProcessingException | IllegalArgumentException unreadable) {
                records.add(null);
            }
        }
        return records;
    }
}
