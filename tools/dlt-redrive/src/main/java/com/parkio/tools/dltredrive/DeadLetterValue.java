package com.parkio.tools.dltredrive;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.charset.StandardCharsets;

/**
 * The value of a dead letter as its topic carried it: a JSON object, the event envelope. Service images from
 * before {@code EventValueSerializer} stored that text as a JSON string, and every redrive of such a letter that
 * failed again stored it as a string once more. The layers are taken off here; the text inside is not changed.
 *
 * @param value    the bytes to send, or {@code null} when there is no JSON object inside
 * @param unwrapped how many string layers were taken off
 * @param problem  why the letter cannot be redriven, or {@code null} when it can
 */
record DeadLetterValue(byte[] value, int unwrapped, String problem) {

    private static final ObjectMapper JSON =
            new ObjectMapper().enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS);

    static DeadLetterValue of(byte[] stored) {
        if (stored == null) {
            return new DeadLetterValue(null, 0, "it has no value");
        }
        byte[] value = stored;
        for (int unwrapped = 0; ; unwrapped++) {
            JsonNode json = parse(value);
            if (json != null && json.isObject()) {
                return new DeadLetterValue(value, unwrapped, null);
            }
            if (json == null || !json.isTextual()) {
                return new DeadLetterValue(null, unwrapped, "its value is not a JSON object");
            }
            value = json.textValue().getBytes(StandardCharsets.UTF_8);
        }
    }

    boolean redrivable() {
        return problem == null;
    }

    private static JsonNode parse(byte[] value) {
        try {
            return JSON.readTree(new String(value, StandardCharsets.UTF_8));
        } catch (JsonProcessingException ex) {
            return null;
        }
    }
}
