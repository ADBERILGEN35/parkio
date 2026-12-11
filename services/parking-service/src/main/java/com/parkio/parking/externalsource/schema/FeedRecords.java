package com.parkio.parking.externalsource.schema;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Function;

/**
 * Reads a feed's records one at a time, so a record whose value cannot be read (a {@code "lat": "n/a"}) costs that
 * record only. Reading the array in one call would fail the whole run for it.
 */
public final class FeedRecords {

    /** Rejection reason of a record that names itself but holds a value that cannot be read. */
    public static final String RECORD_UNREADABLE = "record_unreadable";

    private FeedRecords() {
    }

    /**
     * One element of a feed: its bound record, or, when a value of the element cannot be read, no record and the id
     * the element still names ({@code null} when it names none). Such a record is rejected, but the car park it names
     * is still in the feed, so a reconcile must not remove it.
     */
    public record Element<T>(T record, boolean unreadable, String unreadableId) {
    }

    /**
     * Every element bound to {@code type}, in feed order. An element that is not an object or cannot be bound
     * becomes {@code null}, which the record validators reject like a missing record.
     */
    public static <T> List<T> bindEach(ObjectMapper mapper, JsonNode payload, Class<T> type) {
        List<T> records = new ArrayList<>(requireArray(payload).size());
        for (JsonNode element : payload) {
            records.add(element != null && element.isObject() ? bind(mapper, element, type) : null);
        }
        return records;
    }

    /**
     * Every element as an {@link Element}, in feed order. For an object that cannot be bound, the id is read on its
     * own: {@code idProperty} alone is bound to {@code type}, with the type's own deserializers, and {@code id} reads
     * it, so the id is spelled as a readable record of the same car park would spell it.
     */
    public static <T> List<Element<T>> elements(ObjectMapper mapper, JsonNode payload, Class<T> type,
            String idProperty, Function<T, String> id) {
        List<Element<T>> elements = new ArrayList<>(requireArray(payload).size());
        for (JsonNode element : payload) {
            if (element == null || !element.isObject()) {
                elements.add(new Element<>(null, false, null));
                continue;
            }
            T record = bind(mapper, element, type);
            if (record != null) {
                elements.add(new Element<>(record, false, null));
                continue;
            }
            elements.add(new Element<>(null, true, idOf(mapper, element, type, idProperty, id)));
        }
        return elements;
    }

    private static <T> String idOf(ObjectMapper mapper, JsonNode element, Class<T> type, String idProperty,
            Function<T, String> id) {
        JsonNode value = element.get(idProperty);
        if (value == null || value.isNull()) {
            return null;
        }
        ObjectNode idOnly = mapper.createObjectNode();
        idOnly.set(idProperty, value);
        T record = bind(mapper, idOnly, type);
        String text = record == null ? null : id.apply(record);
        return text == null || text.isBlank() ? null : text.trim();
    }

    private static <T> T bind(ObjectMapper mapper, JsonNode element, Class<T> type) {
        try {
            return mapper.treeToValue(element, type);
        } catch (JsonProcessingException | IllegalArgumentException unreadable) {
            return null;
        }
    }

    private static JsonNode requireArray(JsonNode payload) {
        if (payload == null || !payload.isArray()) {
            throw new IllegalArgumentException("Expected a JSON array");
        }
        return payload;
    }
}
