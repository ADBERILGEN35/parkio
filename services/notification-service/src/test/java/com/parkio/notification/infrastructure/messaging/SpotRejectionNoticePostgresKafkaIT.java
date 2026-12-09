package com.parkio.notification.infrastructure.messaging;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.parkio.notification.application.AccountErasureHandler;
import com.parkio.notification.application.event.UserErasureRequestedEvent;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.BooleanSupplier;
import org.apache.kafka.clients.admin.AdminClient;
import org.apache.kafka.clients.admin.AdminClientConfig;
import org.apache.kafka.clients.admin.NewTopic;
import org.apache.kafka.clients.producer.KafkaProducer;
import org.apache.kafka.clients.producer.ProducerConfig;
import org.apache.kafka.clients.producer.ProducerRecord;
import org.apache.kafka.common.serialization.StringSerializer;
import org.junit.jupiter.api.AfterAll;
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
 * The owner's notice of a rejected spot, through the real listeners, broker and database: parking-service's
 * {@code ParkingSpotRejectionApplied} on {@code parkio.parking.spot} and moderation-service's
 * {@code ParkingSpotRejectedByModerator} on {@code parkio.moderation.action}. Each test waits for the inbox row of
 * the last record it sent, so everything before it on that partition has been handled. user-service is
 * unreachable, so notices use the default locale.
 */
@Tag("integration")
@SpringBootTest(properties = {
        "spring.kafka.listener.auto-startup=true",
        "parkio.notification.user-service.base-url=http://127.0.0.1:9"})
@Testcontainers(disabledWithoutDocker = true)
class SpotRejectionNoticePostgresKafkaIT {

    private static final String SPOT_TOPIC = "parkio.parking.spot";
    private static final String MODERATION_ACTION_TOPIC = "parkio.moderation.action";
    private static final Duration WAIT = Duration.ofSeconds(60);

    @Container
    static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>(DockerImageName.parse("postgres:16-alpine"));

    @Container
    static final KafkaContainer KAFKA = new KafkaContainer(DockerImageName.parse("confluentinc/cp-kafka:7.7.1"));

    private static KafkaProducer<String, String> producer;

    @DynamicPropertySource
    static void properties(DynamicPropertyRegistry registry) throws Exception {
        registry.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        registry.add("spring.datasource.username", POSTGRES::getUsername);
        registry.add("spring.datasource.password", POSTGRES::getPassword);
        registry.add("spring.datasource.driver-class-name", POSTGRES::getDriverClassName);
        registry.add("spring.jpa.hibernate.ddl-auto", () -> "validate");
        registry.add("spring.flyway.enabled", () -> "true");
        registry.add("spring.kafka.bootstrap-servers", KAFKA::getBootstrapServers);
        // The upstream topics belong to other services; created here before the listeners subscribe.
        try (AdminClient admin = AdminClient.create(
                Map.of(AdminClientConfig.BOOTSTRAP_SERVERS_CONFIG, KAFKA.getBootstrapServers()))) {
            admin.createTopics(List.of(new NewTopic(SPOT_TOPIC, 1, (short) 1),
                    new NewTopic(MODERATION_ACTION_TOPIC, 1, (short) 1),
                    new NewTopic(NotificationKafkaConsumerConfig.DLT_NOTIFICATION, 1, (short) 1))).all().get();
        }
    }

    @BeforeAll
    static void startProducer() {
        producer = new KafkaProducer<>(Map.of(
                ProducerConfig.BOOTSTRAP_SERVERS_CONFIG, KAFKA.getBootstrapServers(),
                ProducerConfig.KEY_SERIALIZER_CLASS_CONFIG, StringSerializer.class,
                ProducerConfig.VALUE_SERIALIZER_CLASS_CONFIG, StringSerializer.class,
                ProducerConfig.ACKS_CONFIG, "all"));
    }

    @AfterAll
    static void stopProducer() {
        producer.close();
    }

    @Autowired private JdbcTemplate jdbc;
    @Autowired private ObjectMapper objectMapper;
    @Autowired private AccountErasureHandler erasure;

    @Test
    void oneRejectionGivesOneNoticeAndARedeliveryNone() throws Exception {
        UUID owner = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();
        UUID eventId = UUID.randomUUID();

        sendRejectionApplied(eventId, spotId, owner, "AI", "IMAGE_TOO_BLURRY");
        awaitClaimed(eventId);
        assertThat(notices(owner)).singleElement().satisfies(row -> {
            assertThat(row.get("type")).isEqualTo("SYSTEM");
            assertThat((String) row.get("metadata")).contains("\"messageKey\":\"spotRejected\"")
                    .contains("\"reasonCode\":\"IMAGE_TOO_BLURRY\"")
                    .contains("\"deeplink\":\"/my-spots\"");
        });

        sendRejectionApplied(eventId, spotId, owner, "AI", "IMAGE_TOO_BLURRY");
        awaitClaimed(sendSpotCreated(spotId, owner));
        assertThat(notices(owner)).hasSize(1);
    }

    @Test
    void anOwnerErasedAfterTheEventWasWrittenGetsNothing() throws Exception {
        UUID owner = UUID.randomUUID();
        erasure.handle(new UserErasureRequestedEvent(UUID.randomUUID(), UUID.randomUUID(), owner, Instant.now()));
        UUID eventId = UUID.randomUUID();

        sendRejectionApplied(eventId, UUID.randomUUID(), owner, "MODERATOR", "MANUAL_MODERATOR_REJECTION");
        awaitClaimed(eventId);

        assertThat(notices(owner)).isEmpty();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM notification_delivery_attempts WHERE user_id = ?",
                Long.class, owner)).isZero();
    }

    @Test
    void anUnknownReasonCodeIsShownAsOther() throws Exception {
        UUID owner = UUID.randomUUID();
        UUID eventId = UUID.randomUUID();

        sendRejectionApplied(eventId, UUID.randomUUID(), owner, "AI", "A_CODE_ADDED_LATER");
        awaitClaimed(eventId);

        assertThat(notices(owner)).singleElement()
                .satisfies(row -> assertThat((String) row.get("metadata")).contains("\"reasonCode\":\"OTHER\""));
    }

    /** The causal order of a case rejection: the moderator's notice is rewritten in place, read state kept. */
    @Test
    void moderatorDecisionFirstThenAppliedRejectionRewritesTheNotice() throws Exception {
        UUID owner = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();

        awaitClaimed(sendModeratorRejection(spotId, owner));
        jdbc.update("UPDATE notifications SET status = 'READ', read_at = now() WHERE user_id = ?", owner);
        Map<String, Object> before = jdbc.queryForMap(
                "SELECT id, created_at, read_at FROM notifications WHERE user_id = ?", owner);
        long attemptsBefore = attempts(owner);
        UUID applied = UUID.randomUUID();
        sendRejectionApplied(applied, spotId, owner, "MODERATOR", "MANUAL_MODERATOR_REJECTION");
        awaitClaimed(applied);

        assertThat(jdbc.queryForList("SELECT id, type, status, created_at, read_at, metadata FROM notifications"
                + " WHERE user_id = ?", owner)).singleElement().satisfies(row -> {
            assertThat(row.get("id")).isEqualTo(before.get("id"));
            assertThat(row.get("type")).isEqualTo("SYSTEM");
            assertThat(row.get("status")).isEqualTo("READ");
            assertThat(row.get("created_at")).isEqualTo(before.get("created_at"));
            assertThat(row.get("read_at")).isEqualTo(before.get("read_at"));
            assertThat((String) row.get("metadata")).contains("\"messageKey\":\"spotRejected\"")
                    .contains("\"source\":\"MODERATOR\"").contains("\"deeplink\":\"/my-spots\"");
        });
        assertThat(attempts(owner)).isEqualTo(attemptsBefore);
    }

    private long attempts(UUID owner) {
        return jdbc.queryForObject("SELECT COUNT(*) FROM notification_delivery_attempts WHERE user_id = ?",
                Long.class, owner);
    }

    @Test
    void appliedRejectionFirstThenModeratorDecisionGivesOneNotice() throws Exception {
        UUID owner = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();
        UUID applied = UUID.randomUUID();

        sendRejectionApplied(applied, spotId, owner, "MODERATOR", "MANUAL_MODERATOR_REJECTION");
        awaitClaimed(applied);
        awaitClaimed(sendModeratorRejection(spotId, owner));

        assertThat(notices(owner)).singleElement().satisfies(row ->
                assertThat((String) row.get("metadata")).contains("\"messageKey\":\"spotRejected\""));
    }

    /** A record that breaks the contract is dead-lettered and does not hold up the next one on its partition. */
    @Test
    void anUnknownSourceIsDeadLetteredWithoutBlockingThePartition() throws Exception {
        UUID owner = UUID.randomUUID();
        UUID poison = UUID.randomUUID();
        UUID next = UUID.randomUUID();

        sendRejectionApplied(poison, UUID.randomUUID(), owner, "SOMEONE", "OTHER");
        sendRejectionApplied(next, UUID.randomUUID(), owner, "AI", "OTHER");
        awaitClaimed(next);

        assertThat(claimed(poison)).isFalse();
        assertThat(notices(owner)).hasSize(1);
    }

    private void sendRejectionApplied(UUID eventId, UUID spotId, UUID owner, String source, String reasonCode)
            throws Exception {
        ObjectNode payload = objectMapper.createObjectNode();
        payload.put("eventId", eventId.toString());
        payload.put("parkingSpotId", spotId.toString());
        payload.put("ownerUserId", owner.toString());
        payload.put("source", source);
        payload.put("reasonCode", reasonCode);
        payload.put("occurredAt", "2026-12-09T14:29:41.123456Z");
        send(SPOT_TOPIC, "ParkingSpotRejectionApplied", eventId, spotId, payload);
    }

    private UUID sendSpotCreated(UUID spotId, UUID owner) throws Exception {
        UUID eventId = UUID.randomUUID();
        ObjectNode payload = objectMapper.createObjectNode();
        payload.put("eventId", eventId.toString());
        payload.put("parkingSpotId", spotId.toString());
        payload.put("ownerUserId", owner.toString());
        payload.put("occurredAt", "2026-12-09T10:00:00Z");
        send(SPOT_TOPIC, "ParkingSpotCreated", eventId, spotId, payload);
        return eventId;
    }

    private UUID sendModeratorRejection(UUID spotId, UUID owner) throws Exception {
        UUID eventId = UUID.randomUUID();
        ObjectNode payload = objectMapper.createObjectNode();
        payload.put("eventId", eventId.toString());
        payload.put("parkingSpotId", spotId.toString());
        payload.put("ownerUserId", owner.toString());
        payload.put("moderatorUserId", UUID.randomUUID().toString());
        payload.put("moderationCaseId", UUID.randomUUID().toString());
        payload.put("reason", "ILLEGAL_OR_RISKY");
        payload.put("occurredAt", "2026-12-09T10:00:00Z");
        send(MODERATION_ACTION_TOPIC, "ParkingSpotRejectedByModerator", eventId, spotId, payload);
        return eventId;
    }

    private void send(String topic, String eventType, UUID eventId, UUID spotId, ObjectNode payload)
            throws Exception {
        ObjectNode envelope = objectMapper.createObjectNode();
        envelope.put("eventId", eventId.toString());
        envelope.put("eventType", eventType);
        envelope.put("aggregateType", "ParkingSpot");
        envelope.put("aggregateId", spotId.toString());
        envelope.put("occurredAt", "2026-12-09T10:00:00Z");
        envelope.put("version", 1);
        envelope.set("payload", payload);
        producer.send(new ProducerRecord<>(topic, spotId.toString(), objectMapper.writeValueAsString(envelope)))
                .get();
    }

    private boolean claimed(UUID eventId) {
        return jdbc.queryForObject("SELECT COUNT(*) FROM inbox_events WHERE id = ?", Long.class, eventId) > 0;
    }

    private void awaitClaimed(UUID eventId) throws InterruptedException {
        await(() -> claimed(eventId));
    }

    private static void await(BooleanSupplier condition) throws InterruptedException {
        Instant deadline = Instant.now().plus(WAIT);
        while (!condition.getAsBoolean()) {
            if (Instant.now().isAfter(deadline)) {
                throw new AssertionError("not consumed within " + WAIT);
            }
            Thread.sleep(200);
        }
    }

    private List<Map<String, Object>> notices(UUID owner) {
        return jdbc.queryForList("SELECT type, CAST(metadata AS TEXT) AS metadata FROM notifications WHERE user_id = ?",
                owner);
    }
}
