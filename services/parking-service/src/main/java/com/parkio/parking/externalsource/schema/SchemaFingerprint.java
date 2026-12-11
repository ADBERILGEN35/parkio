package com.parkio.parking.externalsource.schema;

import com.fasterxml.jackson.databind.JsonNode;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;
import java.util.Set;

/** Stable SHA-256 over sorted top-level record keys. */
public record SchemaFingerprint(String value, List<String> fields) {
    public static SchemaFingerprint fromArray(JsonNode payload) {
        if (payload == null || !payload.isArray() || payload.isEmpty() || !payload.get(0).isObject()) {
            throw new IllegalArgumentException("Expected a non-empty JSON array");
        }
        return of(payload.get(0));
    }

    /**
     * The fingerprint of the first record that has every required key, else of the first record, so the caller's
     * required-key check fails only when no record has them all. A single record without one is rejected by the
     * record validators instead of failing the whole feed.
     */
    public static SchemaFingerprint fromArray(JsonNode payload, Set<String> required) {
        if (payload == null || !payload.isArray() || payload.isEmpty()) {
            throw new IllegalArgumentException("Expected a non-empty JSON array");
        }
        JsonNode firstObject = null;
        for (JsonNode element : payload) {
            if (element == null || !element.isObject()) {
                continue;
            }
            if (firstObject == null) {
                firstObject = element;
            }
            if (required.stream().allMatch(element::has)) {
                return of(element);
            }
        }
        if (firstObject == null) {
            throw new IllegalArgumentException("Expected a non-empty JSON array");
        }
        return of(firstObject);
    }

    private static SchemaFingerprint of(JsonNode record) {
        List<String> fields = new ArrayList<>();
        record.fieldNames().forEachRemaining(fields::add);
        fields.sort(String::compareTo);
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256")
                    .digest(String.join(",", fields).getBytes(StandardCharsets.UTF_8));
            return new SchemaFingerprint(HexFormat.of().formatHex(digest), List.copyOf(fields));
        } catch (NoSuchAlgorithmException impossible) {
            throw new IllegalStateException(impossible);
        }
    }
}
