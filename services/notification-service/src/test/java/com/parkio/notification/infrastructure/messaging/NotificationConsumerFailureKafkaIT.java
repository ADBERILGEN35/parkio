package com.parkio.notification.infrastructure.messaging;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.core.JsonParseException;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.apache.kafka.clients.consumer.ConsumerConfig;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.apache.kafka.clients.consumer.KafkaConsumer;
import org.apache.kafka.clients.producer.ProducerConfig;
import org.apache.kafka.common.serialization.StringDeserializer;
import org.apache.kafka.common.serialization.StringSerializer;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.boot.env.YamlPropertySourceLoader;
import org.springframework.core.io.FileSystemResource;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.kafka.config.ConcurrentKafkaListenerContainerFactory;
import org.springframework.kafka.core.DefaultKafkaProducerFactory;
import org.springframework.kafka.core.KafkaTemplate;
import org.springframework.kafka.listener.AcknowledgingMessageListener;
import org.springframework.kafka.listener.ConcurrentMessageListenerContainer;
import org.testcontainers.containers.KafkaContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/**
 * The retries of the real container factory against a real broker, with their pauses: a database that is away for
 * ten seconds costs no event, and an unreadable record does not wait for it.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
class NotificationConsumerFailureKafkaIT {

    private static final String TOPIC = "parkio.parking.spot";
    private static final long OUTAGE_NANOS = Duration.ofSeconds(10).toNanos();

    @Container
    static final KafkaContainer KAFKA = new KafkaContainer(DockerImageName.parse("confluentinc/cp-kafka:7.7.1"));

    private final List<String> attempts = new CopyOnWriteArrayList<>();
    private final List<String> handled = new CopyOnWriteArrayList<>();
    private final CountDownLatch lastHandled = new CountDownLatch(1);
    private volatile long outageStart;

    @Test
    void anOutageOfTenSecondsCostsNoEventAndAnUnreadableRecordIsGivenUpAfterThreeAttempts() throws Exception {
        NotificationKafkaConsumerConfig config = new NotificationKafkaConsumerConfig(KAFKA.getBootstrapServers(), true);
        KafkaTemplate<Object, Object> template = template();
        ConcurrentKafkaListenerContainerFactory<String, String> factory =
                config.gamificationScoreKafkaListenerContainerFactory(
                        config.gamificationScoreConsumerFactory(), template, null);
        ConcurrentMessageListenerContainer<String, String> container = factory.createContainer(TOPIC);
        container.getContainerProperties().setGroupId("parkio.notification-failure-it");
        container.getContainerProperties().setMessageListener((AcknowledgingMessageListener<String, String>)
                (record, ack) -> {
                    handle(record);
                    ack.acknowledge();
                });

        template.send(TOPIC, "outage", "{\"eventId\":\"1\"}").get();
        template.send(TOPIC, "unreadable", "{ not JSON").get();
        template.send(TOPIC, "last", "{\"eventId\":\"2\"}").get();
        container.start();
        try {
            assertThat(lastHandled.await(60, TimeUnit.SECONDS)).as("the records behind the outage").isTrue();
        } finally {
            container.stop();
        }

        assertThat(handled).containsExactly("outage", "last");
        assertThat(attempts.stream().filter("unreadable"::equals)).hasSize(3);
        assertThat(deadLetters()).singleElement().satisfies(letter -> {
            assertThat(letter.key()).isEqualTo("unreadable");
            assertThat(letter.value()).isEqualTo("{ not JSON");
        });
    }

    private void handle(ConsumerRecord<String, String> record) {
        attempts.add(record.key());
        switch (record.key()) {
            case "outage" -> {
                if (outageStart == 0) {
                    outageStart = System.nanoTime();
                }
                if (System.nanoTime() - outageStart < OUTAGE_NANOS) {
                    throw new DataAccessResourceFailureException("connection refused");
                }
            }
            case "unreadable" -> throw new IllegalStateException(new JsonParseException(null, "not JSON"));
            default -> lastHandled.countDown();
        }
        handled.add(record.key());
    }

    /** The producer the service runs with: the value serializer of its application.yml. */
    private static KafkaTemplate<Object, Object> template() throws Exception {
        Object valueSerializer = new YamlPropertySourceLoader()
                .load("application", new FileSystemResource("src/main/resources/application.yml"))
                .getFirst().getProperty("spring.kafka.producer.value-serializer");
        return new KafkaTemplate<>(new DefaultKafkaProducerFactory<>(Map.of(
                ProducerConfig.BOOTSTRAP_SERVERS_CONFIG, KAFKA.getBootstrapServers(),
                ProducerConfig.KEY_SERIALIZER_CLASS_CONFIG, StringSerializer.class,
                ProducerConfig.VALUE_SERIALIZER_CLASS_CONFIG, valueSerializer)));
    }

    private static List<ConsumerRecord<String, String>> deadLetters() {
        List<ConsumerRecord<String, String>> letters = new ArrayList<>();
        try (KafkaConsumer<String, String> consumer = new KafkaConsumer<>(Map.of(
                ConsumerConfig.BOOTSTRAP_SERVERS_CONFIG, KAFKA.getBootstrapServers(),
                ConsumerConfig.GROUP_ID_CONFIG, "dead-letters",
                ConsumerConfig.AUTO_OFFSET_RESET_CONFIG, "earliest",
                ConsumerConfig.KEY_DESERIALIZER_CLASS_CONFIG, StringDeserializer.class,
                ConsumerConfig.VALUE_DESERIALIZER_CLASS_CONFIG, StringDeserializer.class))) {
            consumer.subscribe(List.of(NotificationKafkaConsumerConfig.DLT_NOTIFICATION));
            long deadline = System.nanoTime() + Duration.ofSeconds(10).toNanos();
            while (System.nanoTime() < deadline) {
                consumer.poll(Duration.ofMillis(500)).forEach(letters::add);
            }
        }
        return letters;
    }
}
