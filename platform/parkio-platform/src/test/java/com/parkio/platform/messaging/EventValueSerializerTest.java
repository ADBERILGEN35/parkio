package com.parkio.platform.messaging;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.node.JsonNodeFactory;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.Map;
import java.util.UUID;
import org.apache.kafka.common.header.internals.RecordHeaders;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.kafka.support.serializer.JsonSerializer;

@SuppressWarnings("removal")
class EventValueSerializerTest {

    private static final String TOPIC = "parkio.dlt.example";
    private static final EventEnvelope ENVELOPE = new EventEnvelope(
            UUID.fromString("11111111-1111-1111-1111-111111111111"), "ParkingSpotCreated", "ParkingSpot",
            UUID.fromString("22222222-2222-2222-2222-222222222222"), Instant.parse("2026-06-09T12:00:00.123Z"),
            EventEnvelope.CURRENT_VERSION, "trace-1",
            JsonNodeFactory.instance.objectNode().put("note", "Kadıköy \"önü\"").put("points", 5));

    private final EventValueSerializer<Object> serializer = new EventValueSerializer<>();
    private final JsonSerializer<Object> jsonSerializer = new JsonSerializer<>();

    @BeforeEach
    void configureAsTheServicesDo() {
        serializer.configure(Map.of(JsonSerializer.ADD_TYPE_INFO_HEADERS, false), false);
        jsonSerializer.configure(Map.of(JsonSerializer.ADD_TYPE_INFO_HEADERS, false), false);
    }

    @AfterEach
    void close() {
        serializer.close();
        jsonSerializer.close();
    }

    @Test
    void textIsSentAsItIs() {
        for (String text : new String[] {"{\"eventId\":\"1\",\"note\":\"Kadıköy\"}", "{ this is not valid json", ""}) {
            assertThat(serializer.serialize(TOPIC, text)).isEqualTo(text.getBytes(StandardCharsets.UTF_8));
            assertThat(serializer.serialize(TOPIC, new RecordHeaders(), text))
                    .isEqualTo(text.getBytes(StandardCharsets.UTF_8));
        }
    }

    /** During a release old and new services write the same topics, so an envelope must not change by a byte. */
    @Test
    void anEnvelopeIsWrittenByteForByteAsJsonSerializerWritesIt() {
        RecordHeaders headers = new RecordHeaders();

        assertThat(serializer.serialize(TOPIC, headers, ENVELOPE))
                .isEqualTo(jsonSerializer.serialize(TOPIC, new RecordHeaders(), ENVELOPE));
        assertThat(serializer.serialize(TOPIC, ENVELOPE)).isEqualTo(jsonSerializer.serialize(TOPIC, ENVELOPE));
        assertThat(headers).isEmpty();
    }

    @Test
    void aMissingValueStaysMissing() {
        assertThat(serializer.serialize(TOPIC, null)).isNull();
        assertThat(serializer.serialize(TOPIC, new RecordHeaders(), null)).isNull();
    }
}
