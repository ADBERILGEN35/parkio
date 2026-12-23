package com.parkio.platform.messaging;

import java.nio.charset.StandardCharsets;
import org.apache.kafka.common.header.Headers;
import org.springframework.kafka.support.serializer.JsonSerializer;

/**
 * The value serializer of every service's Kafka producer ({@code spring.kafka.producer.value-serializer}).
 * An {@link EventEnvelope} becomes JSON as {@link JsonSerializer} writes it; a {@code String} is sent as it is.
 *
 * <p>The outbox relays send envelopes. The dead-letter recoverer sends the text a listener received, which is
 * JSON already: {@code JsonSerializer} would write it as a JSON string, and no listener can read that when an
 * operator sends the record back to its topic.
 *
 * <p>Needs spring-kafka, which this module does not bring along: only a service that has it can use this class.
 */
@SuppressWarnings("removal")
public class EventValueSerializer<T> extends JsonSerializer<T> {

    @Override
    public byte[] serialize(String topic, T data) {
        return data instanceof String text ? text.getBytes(StandardCharsets.UTF_8) : super.serialize(topic, data);
    }

    @Override
    public byte[] serialize(String topic, Headers headers, T data) {
        return data instanceof String ? serialize(topic, data) : super.serialize(topic, headers, data);
    }
}
