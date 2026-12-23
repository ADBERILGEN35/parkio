package com.parkio.tools.dltredrive;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.charset.StandardCharsets;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

class DeadLetterValueTest {

    /** The spacing, the escapes and the order must survive: the text is sent, not written anew. */
    private static final String ENVELOPE =
            "{ \"eventId\":\"event-1\", \"payload\":{\"note\":\"Kadıköy \\\"önü\\\"\\n\", \"b\":1,\"a\":1.10} }";

    @ParameterizedTest
    @ValueSource(ints = {0, 1, 2, 5})
    void theEnvelopeComesOutAsItWentIn(int layers) throws Exception {
        String stored = ENVELOPE;
        for (int i = 0; i < layers; i++) {
            // What JsonSerializer does with a String.
            stored = new ObjectMapper().writeValueAsString(stored);
        }

        DeadLetterValue value = DeadLetterValue.of(stored.getBytes(StandardCharsets.UTF_8));

        assertThat(value.redrivable()).isTrue();
        assertThat(value.unwrapped()).isEqualTo(layers);
        assertThat(new String(value.value(), StandardCharsets.UTF_8)).isEqualTo(ENVELOPE);
    }

    @ParameterizedTest
    @ValueSource(strings = {"{ this is not valid json", "\"{ this is not valid json\"", "", "\"\"", "null", "42",
            "[{\"eventId\":\"event-1\"}]", "\"[]\"", "{\"eventId\":\"event-1\"} {}", "plain text"})
    void anythingButOneJsonObjectIsRefused(String stored) {
        DeadLetterValue value = DeadLetterValue.of(stored.getBytes(StandardCharsets.UTF_8));

        assertThat(value.redrivable()).isFalse();
        assertThat(value.value()).isNull();
        assertThat(value.problem()).isEqualTo("its value is not a JSON object");
    }

    @Test
    void aLetterWithoutAValueIsRefused() {
        assertThat(DeadLetterValue.of(null).redrivable()).isFalse();
        assertThat(DeadLetterValue.of(null).problem()).isEqualTo("it has no value");
    }
}
