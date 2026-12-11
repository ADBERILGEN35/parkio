package com.parkio.parking.infrastructure.messaging;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.parking.testsupport.PostgisTestImages;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import java.util.function.BooleanSupplier;
import org.apache.kafka.clients.admin.Admin;
import org.apache.kafka.clients.admin.AdminClientConfig;
import org.apache.kafka.clients.admin.NewTopic;
import org.apache.kafka.clients.consumer.OffsetAndMetadata;
import org.apache.kafka.clients.producer.KafkaProducer;
import org.apache.kafka.clients.producer.ProducerConfig;
import org.apache.kafka.clients.producer.ProducerRecord;
import org.apache.kafka.common.TopicPartition;
import org.apache.kafka.common.serialization.StringSerializer;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.testcontainers.containers.KafkaContainer;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/**
 * A moderation action whose database transaction fails at commit must not have its offset committed
 * while the container retries it: a stop or a rebalance in that window would otherwise skip the
 * record, neither applied nor dead-lettered. Real PostgreSQL and a real broker; the commit failure is a
 * deferred constraint trigger on the inbox row, so the listener body succeeds and only the commit fails.
 */
@Tag("integration")
@SpringBootTest
@Testcontainers(disabledWithoutDocker = true)
class AckAfterCommitKafkaIT {

    private static final String TOPIC = ModerationActionsKafkaConsumer.TOPIC;
    private static final String GROUP = ModerationActionsKafkaConsumer.GROUP;
    private static final Duration WAIT = Duration.ofSeconds(60);

    @Container
    static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>(PostgisTestImages.dockerImageName());

    @Container
    static final KafkaContainer KAFKA = new KafkaContainer(DockerImageName.parse("confluentinc/cp-kafka:7.7.1"));

    @BeforeAll
    static void createTopics() throws Exception {
        try (Admin admin = admin()) {
            Set<String> existing = admin.listTopics().names().get(60, TimeUnit.SECONDS);
            List<NewTopic> missing = List.of(TOPIC, ParkingKafkaConsumerConfig.DLT_PARKING).stream()
                    .filter(topic -> !existing.contains(topic))
                    .map(topic -> new NewTopic(topic, 1, (short) 1))
                    .toList();
            admin.createTopics(missing).all().get(60, TimeUnit.SECONDS);
        }
    }

    @DynamicPropertySource
    static void properties(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        registry.add("spring.datasource.username", POSTGRES::getUsername);
        registry.add("spring.datasource.password", POSTGRES::getPassword);
        registry.add("spring.datasource.driver-class-name", POSTGRES::getDriverClassName);
        registry.add("spring.jpa.hibernate.ddl-auto", () -> "validate");
        registry.add("spring.flyway.enabled", () -> "true");
        registry.add("spring.kafka.bootstrap-servers", KAFKA::getBootstrapServers);
        registry.add("parkio.kafka.provision-topics", () -> "false");
        registry.add("parkio.kafka.relay.enabled", () -> "false");
        registry.add("parkio.kafka.moderation-consumer.enabled", () -> "true");
        registry.add("parkio.kafka.ai-validation-consumer.enabled", () -> "false");
        registry.add("parkio.kafka.erasure-consumer.enabled", () -> "false");
    }

    @Autowired
    private JdbcTemplate jdbc;

    @Test
    void anOffsetIsCommittedOnlyAfterTheListenersTransactionCommits() throws Exception {
        UUID eventId = UUID.randomUUID();
        installCommitFailure();
        try {
            send(eventId);

            awaitTrue(() -> commitAttempts() >= 2, "the listener ran and its commit failed twice");
            // A poll loop of the container runs between the two attempts; an acknowledgment queued
            // inside the failed transaction would have been committed there.
            Thread.sleep(1_000);
            assertThat(committedOffset())
                    .as("committed offset while the record is retried after a failed commit")
                    .isNull();
            assertThat(inboxRows(eventId)).isZero();
        } finally {
            dropCommitFailure();
        }

        awaitTrue(() -> inboxRows(eventId) == 1, "a retry after the failure was removed committed");
        awaitTrue(() -> Long.valueOf(1L).equals(committedOffset()), "the offset was committed after the commit");
    }

    private void installCommitFailure() {
        jdbc.execute("CREATE SEQUENCE IF NOT EXISTS ack_it_commit_attempts");
        // nextval is not rolled back with the failed transaction, so it counts the commit attempts.
        jdbc.execute("""
                CREATE OR REPLACE FUNCTION ack_it_fail_commit() RETURNS trigger AS $$
                BEGIN PERFORM nextval('ack_it_commit_attempts'); RAISE EXCEPTION 'injected commit failure'; END
                $$ LANGUAGE plpgsql
                """);
        jdbc.execute("""
                CREATE CONSTRAINT TRIGGER ack_it_fail_commit AFTER INSERT ON inbox_events
                DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ack_it_fail_commit()
                """);
    }

    private void dropCommitFailure() {
        jdbc.execute("DROP TRIGGER IF EXISTS ack_it_fail_commit ON inbox_events");
    }

    private long commitAttempts() {
        Long value = jdbc.queryForObject(
                "SELECT CASE WHEN is_called THEN last_value ELSE 0 END FROM ack_it_commit_attempts", Long.class);
        return value == null ? 0 : value;
    }

    private long inboxRows(UUID eventId) {
        Long value = jdbc.queryForObject("SELECT count(*) FROM inbox_events WHERE id = ?", Long.class, eventId);
        return value == null ? 0 : value;
    }

    private static Long committedOffset() {
        try (Admin admin = admin()) {
            Map<TopicPartition, OffsetAndMetadata> offsets = admin.listConsumerGroupOffsets(GROUP)
                    .partitionsToOffsetAndMetadata().get(30, TimeUnit.SECONDS);
            OffsetAndMetadata offset = offsets.get(new TopicPartition(TOPIC, 0));
            return offset == null ? null : offset.offset();
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    /** A suspension of a user without spots: the listener only records the event in the inbox. */
    private static void send(UUID eventId) throws Exception {
        UUID userId = UUID.randomUUID();
        String value = """
                {"eventId":"%s","eventType":"UserSuspended","aggregateType":"User","aggregateId":"%s",
                 "occurredAt":"2026-12-11T00:00:00Z","version":1,
                 "payload":{"eventId":"%s","userId":"%s","occurredAt":"2026-12-11T00:00:00Z"}}
                """.formatted(eventId, userId, eventId, userId);
        Map<String, Object> props = Map.of(
                ProducerConfig.BOOTSTRAP_SERVERS_CONFIG, KAFKA.getBootstrapServers(),
                ProducerConfig.KEY_SERIALIZER_CLASS_CONFIG, StringSerializer.class,
                ProducerConfig.VALUE_SERIALIZER_CLASS_CONFIG, StringSerializer.class);
        try (KafkaProducer<String, String> producer = new KafkaProducer<>(props)) {
            ProducerRecord<String, String> record = new ProducerRecord<>(TOPIC, userId.toString(), value);
            record.headers().add("eventType", "UserSuspended".getBytes(StandardCharsets.UTF_8));
            producer.send(record).get(30, TimeUnit.SECONDS);
        }
    }

    private static Admin admin() {
        return Admin.create(Map.<String, Object>of(AdminClientConfig.BOOTSTRAP_SERVERS_CONFIG, KAFKA.getBootstrapServers()));
    }

    private static void awaitTrue(BooleanSupplier condition, String what) throws InterruptedException {
        long deadline = System.nanoTime() + WAIT.toNanos();
        while (System.nanoTime() < deadline) {
            if (condition.getAsBoolean()) {
                return;
            }
            Thread.sleep(100);
        }
        throw new AssertionError("timed out waiting until " + what);
    }
}
