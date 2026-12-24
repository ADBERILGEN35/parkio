package com.parkio.notification.infrastructure.messaging;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.parkio.notification.application.AccountErasureHandler;
import com.parkio.notification.application.NotificationApplicationService;
import com.parkio.notification.application.command.RegisterDeviceTokenCommand;
import com.parkio.notification.application.event.UserErasureRequestedEvent;
import com.parkio.notification.domain.DevicePlatform;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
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
 * The owner's notice of a published spot, through the real listeners, broker and database: parking-service's
 * {@code ParkingSpotActivated} on {@code parkio.parking.spot} and the upload reward gamification-service pays for
 * it, {@code PointsEarned} on {@code parkio.gamification.score}, which names the activation as its related event.
 * Each test waits for the inbox row of the last record it sent on a topic, so everything before it on that
 * partition has been handled. user-service is unreachable, so notices use the default locale.
 */
@Tag("integration")
@SpringBootTest(properties = {
        "spring.kafka.listener.auto-startup=true",
        "parkio.notification.user-service.base-url=http://127.0.0.1:9"})
@Testcontainers(disabledWithoutDocker = true)
class SpotPublishedNoticePostgresKafkaIT {

    private static final String SPOT_TOPIC = "parkio.parking.spot";
    private static final String SCORE_TOPIC = "parkio.gamification.score";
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
                    new NewTopic(SCORE_TOPIC, 1, (short) 1),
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
    @Autowired private NotificationApplicationService notifications;

    /** A moment ago: an event older than the push worker's maximum age is told without a push. */
    private final Instant published = Instant.now().minusSeconds(5).truncatedTo(ChronoUnit.MICROS);

    /** The order the services produce: the spot is published, then gamification-service pays the upload reward. */
    @Test
    void aPublishedShareEndsInOneNoticeThatSaysItIsLiveAndWhatItEarned() throws Exception {
        UUID owner = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();
        UUID activation = UUID.randomUUID();
        // A device, so the notice has a push to count.
        notifications.registerDeviceToken(
                new RegisterDeviceTokenCommand(owner, "ExponentPushToken[published-it]", DevicePlatform.ANDROID));

        sendActivated(activation, spotId, owner);
        awaitClaimed(activation);
        assertThat(notices(owner)).singleElement().satisfies(row -> {
            assertThat(row.get("type")).isEqualTo("SYSTEM");
            assertThat(row.get("title")).isEqualTo("Paylaşımınız yayında");
            assertThat(row.get("body")).isEqualTo("Paylaştığınız park yeri yayınlandı.");
            assertThat((String) row.get("metadata")).contains("\"messageKey\":\"spotPublished\"")
                    .contains("\"parkingSpotId\":\"" + spotId + "\"")
                    .contains("\"deeplink\":\"/spots/" + spotId + "\"");
        });
        jdbc.update("UPDATE notifications SET status = 'READ', read_at = now() WHERE user_id = ?", owner);
        Map<String, Object> before = jdbc.queryForMap(
                "SELECT id, created_at, read_at FROM notifications WHERE user_id = ?", owner);
        long attemptsBefore = attempts(owner);
        assertThat(attemptsBefore).as("the publication's own push").isEqualTo(1);

        awaitClaimed(sendPointsEarned(owner, 5, 5, "PARKING_UPLOAD", activation));

        assertThat(jdbc.queryForList("SELECT id, type, title, body, status, created_at, read_at,"
                + " CAST(metadata AS TEXT) AS metadata FROM notifications WHERE user_id = ?", owner))
                .singleElement().satisfies(row -> {
                    assertThat(row.get("id")).isEqualTo(before.get("id"));
                    assertThat(row.get("type")).isEqualTo("SYSTEM");
                    assertThat(row.get("title")).isEqualTo("Paylaşımınız yayında");
                    assertThat(row.get("body"))
                            .isEqualTo("Paylaştığınız park yeri yayınlandı ve 5 puan kazandınız.");
                    assertThat(row.get("status")).isEqualTo("READ");
                    assertThat(row.get("created_at")).isEqualTo(before.get("created_at"));
                    assertThat(row.get("read_at")).isEqualTo(before.get("read_at"));
                    assertThat((String) row.get("metadata")).contains("\"messageKey\":\"spotPublished\"")
                            .contains("\"points\":\"5\"")
                            .contains("\"totalPoints\":\"5\"")
                            .contains("\"deeplink\":\"/spots/" + spotId + "\"");
                });
        assertThat(attempts(owner)).as("no second push").isEqualTo(attemptsBefore);
    }

    /** The reward can overtake the publication: the two topics have listeners of their own. */
    @Test
    void theRewardFirstThenThePublicationStillGivesOneNotice() throws Exception {
        UUID owner = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();
        UUID activation = UUID.randomUUID();

        awaitClaimed(sendPointsEarned(owner, 5, 40, "PARKING_UPLOAD", activation));
        assertThat(notices(owner)).singleElement().satisfies(row -> {
            assertThat(row.get("type")).isEqualTo("POINT_EARNED");
            assertThat((String) row.get("metadata")).contains("\"messageKey\":\"pointEarned\"");
        });

        sendActivated(activation, spotId, owner);
        awaitClaimed(activation);

        assertThat(notices(owner)).singleElement().satisfies(row -> {
            assertThat(row.get("type")).isEqualTo("SYSTEM");
            assertThat(row.get("body")).isEqualTo("Paylaştığınız park yeri yayınlandı ve 5 puan kazandınız.");
            assertThat((String) row.get("metadata")).contains("\"messageKey\":\"spotPublished\"")
                    .contains("\"points\":\"5\"")
                    .contains("\"totalPoints\":\"40\"")
                    .contains("\"deeplink\":\"/spots/" + spotId + "\"");
        });
    }

    /** Both records are on the broker before either is handled, so the two listeners race for the notice. */
    @Test
    void thePublicationAndItsRewardHandledAtTheSameTimeGiveOneNotice() throws Exception {
        for (int round = 0; round < 15; round++) {
            UUID owner = UUID.randomUUID();
            UUID spotId = UUID.randomUUID();
            UUID activation = UUID.randomUUID();

            UUID reward = UUID.randomUUID();
            var rewardSent = producer.send(record(SCORE_TOPIC, "PointsEarned", reward, owner,
                    pointsEarned(reward, owner, 5, 15, "PARKING_UPLOAD", activation)));
            var activationSent = producer.send(record(SPOT_TOPIC, "ParkingSpotActivated", activation, spotId,
                    activated(activation, spotId, owner)));
            rewardSent.get();
            activationSent.get();
            awaitClaimed(reward);
            awaitClaimed(activation);

            assertThat(notices(owner)).as("round %d", round).singleElement().satisfies(row -> {
                assertThat(row.get("type")).isEqualTo("SYSTEM");
                assertThat((String) row.get("metadata")).contains("\"messageKey\":\"spotPublished\"")
                        .contains("\"points\":\"5\"")
                        .contains("\"deeplink\":\"/spots/" + spotId + "\"");
            });
        }
    }

    @Test
    void aRedeliveredPublicationAddsNothing() throws Exception {
        UUID owner = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();
        UUID activation = UUID.randomUUID();

        sendActivated(activation, spotId, owner);
        awaitClaimed(activation);
        sendActivated(activation, spotId, owner);
        awaitClaimed(sendSpotCreated(spotId, owner));

        assertThat(notices(owner)).hasSize(1);
    }

    /**
     * Inbox rows are deleted after the retention period and notifications are kept, so a publication and its
     * reward replayed after that (a dead-letter replay, an offset reset) meet the notice they wrote. Both are
     * handled like any other record: the notice stays as it is, nothing is added, and the records are claimed
     * again instead of being dead-lettered.
     */
    @Test
    void aPublicationAndItsRewardReplayedAfterInboxRetentionKeepTheOneNotice() throws Exception {
        UUID owner = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();
        UUID activation = UUID.randomUUID();
        UUID reward = UUID.randomUUID();
        sendActivated(activation, spotId, owner);
        awaitClaimed(activation);
        sendPointsEarned(reward, owner, 5, 5, "PARKING_UPLOAD", activation);
        awaitClaimed(reward);
        List<Map<String, Object>> before = notices(owner);
        // What the retention job does to rows older than the retention period.
        jdbc.update("DELETE FROM inbox_events");

        sendActivated(activation, spotId, owner);
        awaitClaimed(activation);
        sendPointsEarned(reward, owner, 5, 5, "PARKING_UPLOAD", activation);
        awaitClaimed(reward);

        assertThat(notices(owner)).isEqualTo(before).singleElement().satisfies(row ->
                assertThat((String) row.get("metadata")).contains("\"messageKey\":\"spotPublished\"")
                        .contains("\"points\":\"5\""));
    }

    /** A reward for anything but a publication keeps its own notice, as before. */
    @Test
    void otherRewardsKeepTheirOwnNotice() throws Exception {
        UUID owner = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();
        UUID activation = UUID.randomUUID();

        sendActivated(activation, spotId, owner);
        awaitClaimed(activation);
        awaitClaimed(sendPointsEarned(owner, 10, 10, "PARKING_VERIFIED", UUID.randomUUID()));

        assertThat(notices(owner)).hasSize(2).extracting(row -> row.get("type"))
                .containsExactlyInAnyOrder("SYSTEM", "POINT_EARNED");
    }

    @Test
    void anOwnerErasedAfterTheEventWasWrittenGetsNothing() throws Exception {
        UUID owner = UUID.randomUUID();
        erasure.handle(new UserErasureRequestedEvent(UUID.randomUUID(), UUID.randomUUID(), owner, Instant.now()));
        UUID activation = UUID.randomUUID();

        sendActivated(activation, UUID.randomUUID(), owner);
        awaitClaimed(activation);
        awaitClaimed(sendPointsEarned(owner, 5, 5, "PARKING_UPLOAD", activation));

        assertThat(notices(owner)).isEmpty();
        assertThat(attempts(owner)).isZero();
    }

    /** A record that breaks the contract is dead-lettered and does not hold up the next one on its partition. */
    @Test
    void aPublicationWithoutAnOwnerIsDeadLetteredWithoutBlockingThePartition() throws Exception {
        UUID owner = UUID.randomUUID();
        UUID poison = UUID.randomUUID();
        UUID next = UUID.randomUUID();
        UUID poisonSpot = UUID.randomUUID();
        ObjectNode noOwner = activated(poison, poisonSpot, owner);
        noOwner.remove("ownerUserId");

        producer.send(record(SPOT_TOPIC, "ParkingSpotActivated", poison, poisonSpot, noOwner)).get();
        sendActivated(next, UUID.randomUUID(), owner);
        awaitClaimed(next);

        assertThat(claimed(poison)).isFalse();
        assertThat(notices(owner)).hasSize(1);
    }

    private void sendActivated(UUID eventId, UUID spotId, UUID owner) throws Exception {
        producer.send(record(SPOT_TOPIC, "ParkingSpotActivated", eventId, spotId, activated(eventId, spotId, owner)))
                .get();
    }

    /** The payload parking-service writes, with the fields this service does not read. */
    private ObjectNode activated(UUID eventId, UUID spotId, UUID owner) {
        ObjectNode payload = objectMapper.createObjectNode();
        payload.put("eventId", eventId.toString());
        payload.put("parkingSpotId", spotId.toString());
        payload.put("ownerUserId", owner.toString());
        payload.put("mediaId", UUID.randomUUID().toString());
        payload.put("status", "ACTIVE");
        payload.put("occurredAt", published.toString());
        return payload;
    }

    private UUID sendPointsEarned(UUID user, long points, long totalPoints, String sourceType, UUID relatedEventId)
            throws Exception {
        UUID eventId = UUID.randomUUID();
        sendPointsEarned(eventId, user, points, totalPoints, sourceType, relatedEventId);
        return eventId;
    }

    /** A reward under a given event id, so the same event can be sent again. */
    private void sendPointsEarned(UUID eventId, UUID user, long points, long totalPoints, String sourceType,
                                  UUID relatedEventId) throws Exception {
        producer.send(record(SCORE_TOPIC, "PointsEarned", eventId, user,
                pointsEarned(eventId, user, points, totalPoints, sourceType, relatedEventId))).get();
    }

    /** The payload gamification-service writes, {@code aggregateVersion} included. */
    private ObjectNode pointsEarned(UUID eventId, UUID user, long points, long totalPoints, String sourceType,
                                    UUID relatedEventId) {
        ObjectNode payload = objectMapper.createObjectNode();
        payload.put("eventId", eventId.toString());
        payload.put("userId", user.toString());
        payload.put("points", points);
        payload.put("sourceType", sourceType);
        payload.put("totalPoints", totalPoints);
        payload.put("relatedEventId", relatedEventId.toString());
        payload.put("occurredAt", published.plusSeconds(1).toString());
        payload.put("aggregateVersion", 3);
        return payload;
    }

    private UUID sendSpotCreated(UUID spotId, UUID owner) throws Exception {
        UUID eventId = UUID.randomUUID();
        ObjectNode payload = objectMapper.createObjectNode();
        payload.put("eventId", eventId.toString());
        payload.put("parkingSpotId", spotId.toString());
        payload.put("ownerUserId", owner.toString());
        payload.put("occurredAt", published.minusSeconds(900).toString());
        producer.send(record(SPOT_TOPIC, "ParkingSpotCreated", eventId, spotId, payload)).get();
        return eventId;
    }

    private ProducerRecord<String, String> record(String topic, String eventType, UUID eventId, UUID aggregateId,
                                                  ObjectNode payload) throws Exception {
        ObjectNode envelope = objectMapper.createObjectNode();
        envelope.put("eventId", eventId.toString());
        envelope.put("eventType", eventType);
        envelope.put("aggregateType", SPOT_TOPIC.equals(topic) ? "ParkingSpot" : "GamificationUser");
        envelope.put("aggregateId", aggregateId.toString());
        envelope.put("occurredAt", published.toString());
        envelope.put("version", 1);
        envelope.set("payload", payload);
        return new ProducerRecord<>(topic, aggregateId.toString(), objectMapper.writeValueAsString(envelope));
    }

    private long attempts(UUID owner) {
        return jdbc.queryForObject("SELECT COUNT(*) FROM notification_delivery_attempts WHERE user_id = ?",
                Long.class, owner);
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
        return jdbc.queryForList("SELECT type, title, body, CAST(metadata AS TEXT) AS metadata FROM notifications"
                + " WHERE user_id = ?", owner);
    }
}
