package com.parkio.platform.messaging;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.core.JsonParseException;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.json.JsonMapper;
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.apache.kafka.clients.consumer.Consumer;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.apache.kafka.clients.consumer.MockConsumer;
import org.apache.kafka.clients.producer.MockProducer;
import org.apache.kafka.clients.producer.Producer;
import org.apache.kafka.clients.producer.ProducerRecord;
import org.apache.kafka.common.serialization.Serializer;
import org.apache.kafka.common.serialization.StringSerializer;
import org.junit.jupiter.api.Test;
import org.springframework.boot.env.YamlPropertySourceLoader;
import org.springframework.core.env.PropertySource;
import org.springframework.core.io.FileSystemResource;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.kafka.config.ConcurrentKafkaListenerContainerFactory;
import org.springframework.kafka.core.DefaultKafkaProducerFactory;
import org.springframework.kafka.core.KafkaTemplate;
import org.springframework.kafka.listener.ConcurrentMessageListenerContainer;
import org.springframework.kafka.listener.ListenerExecutionFailedException;

/**
 * What every service's Kafka consumers do with a record they cannot handle. Each service extends this with its own
 * listener container factory; the value serializer is the one of the service's {@code application.yml}, because
 * that is what writes a dead letter in production. No broker: the producer is a mock, and a stopped container
 * makes the error handler skip its pauses.
 */
public abstract class ConsumerFailureContract {

    private static final String TOPIC = "parkio.example.topic";
    private static final int MORE_THAN_ANY_BUDGET = 100;

    private final ObjectMapper objectMapper = JsonMapper.builder().addModule(new JavaTimeModule()).build();
    private final CapturingProducerFactory producerFactory = new CapturingProducerFactory(valueSerializerOfTheService());

    /** The service's container factory, built with this template; no container of it is started. */
    protected abstract ConcurrentKafkaListenerContainerFactory<String, String> containerFactory(
            KafkaTemplate<Object, Object> kafkaTemplate);

    protected abstract String deadLetterTopic();

    /** Attempts before a record that is not JSON is given up. */
    protected int attemptsForAnUnreadableRecord() {
        return 3;
    }

    /** Attempts before a readable record is given up whose handler fails for another reason than the database. */
    protected int attemptsForAnyOtherFailure() {
        return 3;
    }

    /** A redrive copies the dead letter to its topic, where every listener reads it as an envelope. */
    @Test
    void theDeadLetterIsTheEnvelopeItself() throws IOException {
        UUID eventId = UUID.randomUUID();
        String envelope = "{\"eventId\":\"" + eventId + "\",\"eventType\":\"ExampleHappened\",\"aggregateType\":\"Example\","
                + "\"aggregateId\":\"" + UUID.randomUUID() + "\",\"occurredAt\":\"2026-06-09T12:00:00Z\",\"version\":1,"
                + "\"payload\":{\"note\":\"Kadıköy \\\"önü\\\"\"}}";

        attemptsUntilDeadLettered(new IllegalStateException("the handler fails on this event"), envelope);

        ProducerRecord<Object, Object> deadLetter = producerFactory.onlyRecord();
        assertThat(deadLetter.topic()).isEqualTo(deadLetterTopic());
        byte[] value = producerFactory.valueOnTheWire(deadLetter);
        assertThat(objectMapper.readValue(value, EventEnvelope.class).eventId()).isEqualTo(eventId);
        assertThat(new String(value, StandardCharsets.UTF_8)).isEqualTo(envelope);
    }

    /** Ten attempts take more than two minutes of pauses; a restart of the database must not cost an event. */
    @Test
    void aRecordIsRetriedForMinutesWhileTheDatabaseIsAway() {
        assertThat(attemptsUntilDeadLettered(new DataAccessResourceFailureException("connection refused"), "{}"))
                .isBetween(12, 20);
    }

    @Test
    void aRecordWhoseHandlerFailsIsGivenUpAfterTheAttemptsOfThisService() {
        assertThat(attemptsUntilDeadLettered(new IllegalStateException("the handler fails on this event"), "{}"))
                .isEqualTo(attemptsForAnyOtherFailure());
    }

    @Test
    void anUnreadableRecordIsGivenUpQuickly() {
        assertThat(attemptsUntilDeadLettered(new JsonParseException(null, "not JSON"), "{ not JSON"))
                .isEqualTo(attemptsForAnUnreadableRecord());
        assertThat(producerFactory.valueOnTheWire(producerFactory.onlyRecord()))
                .isEqualTo("{ not JSON".getBytes(StandardCharsets.UTF_8));
    }

    private int attemptsUntilDeadLettered(Exception failure, String value) {
        ConcurrentMessageListenerContainer<String, String> container =
                containerFactory(new KafkaTemplate<>(producerFactory)).createContainer(TOPIC);
        ConsumerRecord<String, String> record = new ConsumerRecord<>(TOPIC, 0, 42L, "key", value);
        Consumer<String, String> consumer = new MockConsumer<>("earliest");
        for (int attempt = 1; attempt <= MORE_THAN_ANY_BUDGET; attempt++) {
            if (container.getCommonErrorHandler().handleOne(
                    new ListenerExecutionFailedException("Listener failed", failure), record, consumer, container)) {
                return attempt;
            }
            assertThat(producerFactory.records()).as("dead letters after attempt %d", attempt).isEmpty();
        }
        throw new AssertionError("still not dead-lettered after " + MORE_THAN_ANY_BUDGET + " attempts");
    }

    /** From the file itself: the tests' own application.yml hides it on the class path. */
    private static Serializer<Object> valueSerializerOfTheService() {
        try {
            PropertySource<?> settings = new YamlPropertySourceLoader()
                    .load("application", new FileSystemResource("src/main/resources/application.yml")).getFirst();
            String className = String.valueOf(settings.getProperty("spring.kafka.producer.value-serializer"));
            @SuppressWarnings("unchecked")
            Serializer<Object> serializer =
                    (Serializer<Object>) Class.forName(className).getDeclaredConstructor().newInstance();
            serializer.configure(Map.of("spring.json.add.type.headers", false), false);
            return serializer;
        } catch (IOException | ReflectiveOperationException ex) {
            throw new IllegalStateException("cannot create the value serializer of application.yml", ex);
        }
    }

    private static final class CapturingProducerFactory extends DefaultKafkaProducerFactory<Object, Object> {

        private final Serializer<Object> valueSerializer;
        private final MockProducer<Object, Object> producer;

        CapturingProducerFactory(Serializer<Object> valueSerializer) {
            super(Map.of());
            this.valueSerializer = valueSerializer;
            this.producer = new MockProducer<>(true, null, (topic, key) ->
                    new StringSerializer().serialize(topic, (String) key), valueSerializer);
        }

        @Override
        protected Producer<Object, Object> createRawProducer(Map<String, Object> rawConfigs) {
            return producer;
        }

        List<ProducerRecord<Object, Object>> records() {
            return producer.history();
        }

        ProducerRecord<Object, Object> onlyRecord() {
            assertThat(records()).hasSize(1);
            return records().getFirst();
        }

        byte[] valueOnTheWire(ProducerRecord<Object, Object> record) {
            return valueSerializer.serialize(record.topic(), record.headers(), record.value());
        }
    }
}
