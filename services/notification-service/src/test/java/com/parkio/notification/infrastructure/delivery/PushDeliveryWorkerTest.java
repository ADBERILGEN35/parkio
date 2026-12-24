package com.parkio.notification.infrastructure.delivery;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.junit.jupiter.api.Assertions.assertTimeoutPreemptively;

import com.parkio.notification.application.NotificationCursor;
import com.parkio.notification.application.port.DeviceTokenRepository;
import com.parkio.notification.application.port.NotificationDeliveryAttemptRepository;
import com.parkio.notification.application.port.NotificationPreferenceRepository;
import com.parkio.notification.application.port.NotificationRepository;
import com.parkio.notification.application.port.PushMessage;
import com.parkio.notification.application.port.PushNotificationSender;
import com.parkio.notification.application.port.PushSendResult;
import com.parkio.notification.domain.DeliveryStatus;
import com.parkio.notification.domain.DevicePlatform;
import com.parkio.notification.domain.DeviceToken;
import com.parkio.notification.domain.Notification;
import com.parkio.notification.domain.NotificationChannel;
import com.parkio.notification.domain.NotificationDeliveryAttempt;
import com.parkio.notification.domain.NotificationPreference;
import com.parkio.notification.domain.NotificationStatus;
import com.parkio.notification.domain.NotificationType;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.context.annotation.AnnotationConfigApplicationContext;
import org.springframework.transaction.support.TransactionOperations;

/**
 * Unit tests for {@link PushDeliveryWorker} using in-memory fakes and stub senders —
 * no Spring, no DB, no scheduler. The fake attempt repository mirrors the claim
 * contract of the production adapter ({@code FOR UPDATE SKIP LOCKED}): a claimed row
 * is invisible to other claimers until it is saved.
 */
class PushDeliveryWorkerTest {

    private static final Instant NOW = Instant.parse("2026-06-07T12:00:00Z");
    private static final String SECRET_TOKEN = "super-secret-device-token-value";
    private static final long BASE_BACKOFF_MS = 30_000L;
    private static final Duration MAX_AGE = Duration.ofMinutes(60);
    private static final Duration MAX_RUN = Duration.ofMinutes(5);

    private FakeAttemptRepository attempts;
    private FakeDeviceTokenRepository deviceTokens;
    private FakeNotificationRepository notifications;
    private FakePreferenceRepository preferences;
    private SimpleMeterRegistry meterRegistry;
    private final Clock clock = Clock.fixed(NOW, ZoneOffset.UTC);

    @BeforeEach
    void setUp() {
        attempts = new FakeAttemptRepository();
        deviceTokens = new FakeDeviceTokenRepository();
        notifications = new FakeNotificationRepository();
        preferences = new FakePreferenceRepository();
        meterRegistry = new SimpleMeterRegistry();
    }

    /**
     * #666: a push queued before the user turned the notifications switch off is not sent. The
     * worker reads the switch from this service's own table before each send.
     */
    @Test
    void anAttemptQueuedBeforeTheSwitchWentOffIsSkippedNotSent() {
        NotificationDeliveryAttempt attempt = persistPendingAttempt();
        NotificationPreference preference = NotificationPreference.createDefault(attempt.userId(), NOW);
        preference.applyNotificationsSwitch(false, NOW, NOW);
        preferences.save(preference);
        AtomicInteger sends = new AtomicInteger();
        PushDeliveryWorker worker = worker(message -> {
            sends.incrementAndGet();
            return PushSendResult.sent("never");
        }, 5);

        assertThat(worker.processPendingBatch()).isEqualTo(1);

        assertThat(sends.get()).isZero();
        NotificationDeliveryAttempt saved = attempts.byId.get(attempt.id());
        assertThat(saved.status()).isEqualTo(DeliveryStatus.SKIPPED);
        assertThat(saved.failureReason()).isEqualTo(PushDeliveryWorker.REASON_NOTIFICATIONS_SWITCH_OFF);
        assertThat(saved.nextAttemptAt()).isNull();
        assertThat(worker.processPendingBatch()).isZero();
    }

    /**
     * A push queued while delivery was off or stalled is not sent hours late. The tick expires it in bulk before it
     * claims anything, so it takes no claim and no place in the batch.
     */
    @Test
    void anAttemptOlderThanTheMaximumAgeIsExpiredNotSent() {
        UUID user = UUID.randomUUID();
        DeviceToken token = persistToken(user);
        Notification notification = persistNotification(user);
        Instant queued = NOW.minus(MAX_AGE).minusSeconds(1);
        NotificationDeliveryAttempt old = attempts.save(NotificationDeliveryAttempt.pending(
                notification.id(), user, NotificationChannel.PUSH, token.id(), queued));
        NotificationDeliveryAttempt recent = persistPendingAttempt();
        AtomicInteger sends = new AtomicInteger();
        PushDeliveryWorker worker = worker(message -> {
            sends.incrementAndGet();
            return PushSendResult.sent("ticket");
        }, 5);

        assertThat(worker.processPendingBatch()).as("only the recent attempt is claimed").isEqualTo(1);

        assertThat(sends.get()).isEqualTo(1);
        assertThat(meterRegistry.counter("parkio.notification.delivery.worker.expired.count").count())
                .isEqualTo(1.0);
        assertThat(attempts.byId.get(old.id()).status()).isEqualTo(DeliveryStatus.SKIPPED);
        assertThat(attempts.byId.get(old.id()).failureReason()).isEqualTo(PushDeliveryWorker.REASON_EXPIRED);
        assertThat(attempts.byId.get(recent.id()).status()).isEqualTo(DeliveryStatus.SENT);
    }

    /**
     * The limit counts from what the notification tells, not only from the queueing: an event handled 40 minutes late
     * is queued, and is too old 25 minutes later although its attempt is not. Reading the notice can also move its
     * time back, when an older event of the same decision joins it.
     */
    @Test
    void anAttemptWhoseNotificationHasGrownTooOldIsExpiredNotSent() {
        UUID user = UUID.randomUUID();
        DeviceToken token = persistToken(user);
        Notification old = persistNotification(user, NOW.minus(MAX_AGE).minusSeconds(1));
        Notification atTheLimit = persistNotification(user, NOW.minus(MAX_AGE));
        Instant queued = NOW.minus(Duration.ofMinutes(25));
        NotificationDeliveryAttempt tooLate = attempts.save(NotificationDeliveryAttempt.pending(
                old.id(), user, NotificationChannel.PUSH, token.id(), queued));
        NotificationDeliveryAttempt inTime = attempts.save(NotificationDeliveryAttempt.pending(
                atTheLimit.id(), user, NotificationChannel.PUSH, token.id(), queued));
        AtomicInteger sends = new AtomicInteger();
        PushDeliveryWorker worker = worker(message -> {
            sends.incrementAndGet();
            return PushSendResult.sent("ticket");
        }, 5);

        assertThat(worker.processPendingBatch()).isEqualTo(2);

        assertThat(sends.get()).isEqualTo(1);
        assertThat(attempts.byId.get(inTime.id()).status()).isEqualTo(DeliveryStatus.SENT);
        NotificationDeliveryAttempt expired = attempts.byId.get(tooLate.id());
        assertThat(expired.status()).isEqualTo(DeliveryStatus.SKIPPED);
        assertThat(expired.failureReason()).isEqualTo(PushDeliveryWorker.REASON_EXPIRED);
        assertThat(expired.nextAttemptAt()).isNull();
        assertThat(meterRegistry.counter("parkio.notification.delivery.worker.expired.count").count())
                .isEqualTo(1.0);
        assertThat(worker.processPendingBatch()).as("never claimed again").isZero();
    }

    /**
     * DB-11: a tick goes on while its batches come back full. With a pause of 30 seconds after each hundred, most of an
     * evening's pushes would expire unsent.
     */
    @Test
    void oneTickSendsABacklogOfSeveralBatches() {
        for (int n = 0; n < 250; n++) {
            persistPendingAttempt();
        }
        AtomicInteger sends = new AtomicInteger();
        PushDeliveryWorker worker = worker(message -> {
            sends.incrementAndGet();
            return PushSendResult.sent("ticket");
        }, 5);

        worker.tick();

        assertThat(sends.get()).isEqualTo(250);
        assertThat(attempts.byId.values()).allMatch(attempt -> attempt.status() == DeliveryStatus.SENT);
        assertThat(attempts.batchesBegun).as("the batch that comes back short is the last").isEqualTo(3);
    }

    /** A queue that never gets short must not keep one tick going for ever. */
    @Test
    void aTickBeginsNoBatchAfterItsTimeBudgetAndTheNextTickGoesOn() {
        for (int n = 0; n < 450; n++) {
            persistPendingAttempt();
        }
        MutableClock time = new MutableClock(NOW);
        AtomicInteger sends = new AtomicInteger();
        PushDeliveryWorker worker = worker(message -> {
            sends.incrementAndGet();
            time.now = time.now.plusSeconds(1);
            return PushSendResult.sent("ticket");
        }, 5, true, time);

        worker.tick();
        assertThat(sends.get()).as("three batches of 100 seconds fill the 5 minutes").isEqualTo(300);

        worker.tick();
        assertThat(sends.get()).isEqualTo(450);
    }

    /** A provider that is down must not cost the whole queue its retries within minutes: one batch per tick, as before. */
    @Test
    void aFullBatchOfWhichTheProviderTookNothingEndsTheTick() {
        for (int n = 0; n < 250; n++) {
            persistPendingAttempt();
        }

        worker(message -> PushSendResult.failed("PROVIDER_UNAVAILABLE"), 5).tick();

        assertThat(attempts.byId.values()).filteredOn(attempt -> attempt.attemptCount() == 1).hasSize(100);
        assertThat(attempts.byId.values()).filteredOn(attempt -> attempt.attemptCount() == 0).hasSize(150);
    }

    /** A refused push among others is that push's matter: the tick goes on while the provider takes any. */
    @Test
    void aFullBatchWithSomeRefusedPushesDoesNotEndTheTick() {
        for (int n = 0; n < 150; n++) {
            persistPendingAttempt();
        }
        AtomicInteger sends = new AtomicInteger();

        worker(message -> sends.incrementAndGet() % 2 == 0
                ? PushSendResult.sent("ticket")
                : PushSendResult.failed(ExpoPushNotificationSender.FAILURE_PROVIDER_REJECTED), 5).tick();

        assertThat(sends.get()).isEqualTo(150);
    }

    /** Attempts that need no send say nothing about the provider: a full batch of them does not end the tick. */
    @Test
    void aFullBatchWithoutASendDoesNotEndTheTick() {
        for (int n = 0; n < 250; n++) {
            NotificationPreference off = NotificationPreference.createDefault(persistPendingAttempt().userId(), NOW);
            off.applyNotificationsSwitch(false, NOW, NOW);
            preferences.save(off);
        }

        worker(message -> PushSendResult.failed("must-not-be-asked"), 5).tick();

        assertThat(attempts.byId.values()).hasSize(250)
                .allMatch(attempt -> attempt.status() == DeliveryStatus.SKIPPED);
    }

    /** Shutdown waits for the running tick, 30 seconds at most, and then interrupts whatever it is sending. */
    @Test
    void noFurtherBatchBeginsOnceTheServiceIsStopping() {
        for (int n = 0; n < 250; n++) {
            persistPendingAttempt();
        }
        AtomicInteger sends = new AtomicInteger();
        try (AnnotationConfigApplicationContext service = new AnnotationConfigApplicationContext()) {
            service.registerBean(PushDeliveryWorker.class, () -> worker(message -> {
                sends.incrementAndGet();
                service.close();
                return PushSendResult.sent("ticket");
            }, 5));
            service.refresh();

            service.getBean(PushDeliveryWorker.class).tick();
        }

        assertThat(sends.get()).isEqualTo(100);
        assertThat(attempts.batchesBegun).isEqualTo(1);
    }

    @Test
    void noFurtherBatchBeginsOnAnInterruptedThread() {
        for (int n = 0; n < 250; n++) {
            persistPendingAttempt();
        }
        AtomicInteger sends = new AtomicInteger();
        PushDeliveryWorker worker = worker(message -> {
            if (sends.incrementAndGet() == 100) {
                Thread.currentThread().interrupt();
            }
            return PushSendResult.sent("ticket");
        }, 5);

        boolean interruptKept;
        try {
            worker.tick();
        } finally {
            // Clears the flag, so it cannot leak into the next test.
            interruptKept = Thread.interrupted();
        }

        assertThat(interruptKept).as("the interrupt stays set for the executor").isTrue();
        assertThat(sends.get()).isEqualTo(100);
        assertThat(attempts.batchesBegun).isEqualTo(1);
    }

    /** A batch of none is full with nothing in it: it must not keep the tick going for the whole time budget. */
    @Test
    void aBatchSizeOfZeroSendsNothingAndEndsTheTick() {
        NotificationDeliveryAttempt attempt = persistPendingAttempt();
        PushDeliveryWorker worker = new PushDeliveryWorker(attempts, deviceTokens, notifications, preferences,
                new NoopPushNotificationSender(), clock, meterRegistry, true, 0, 5, BASE_BACKOFF_MS, MAX_AGE, MAX_RUN,
                TransactionOperations.withoutTransaction());

        assertTimeoutPreemptively(Duration.ofSeconds(5), worker::tick);

        assertThat(attempts.byId.get(attempt.id()).status()).isEqualTo(DeliveryStatus.PENDING);
    }

    @Test
    void aTimeBudgetOfZeroOrLessIsRefused() {
        for (Duration maxRun : new Duration[] {Duration.ZERO, Duration.ofMinutes(-1), null}) {
            assertThatThrownBy(() -> new PushDeliveryWorker(attempts, deviceTokens, notifications, preferences,
                    new NoopPushNotificationSender(), clock, meterRegistry, true, 100, 5, BASE_BACKOFF_MS, MAX_AGE,
                    maxRun, TransactionOperations.withoutTransaction()))
                    .isInstanceOf(IllegalStateException.class)
                    .hasMessageContaining("PARKIO_PUSH_DELIVERY_MAX_RUN");
        }
    }

    /**
     * Each attempt commits on its own: when recording one attempt fails, the pushes already sent in the same tick
     * stay recorded as sent and are not sent again by the next tick.
     */
    @Test
    void aFailedCommitDoesNotResendTheAttemptsSentBeforeIt() {
        NotificationDeliveryAttempt first = persistPendingAttempt();
        NotificationDeliveryAttempt second = persistPendingAttempt();
        AtomicInteger sends = new AtomicInteger();
        AtomicInteger transactionsRun = new AtomicInteger();
        // Like a database transaction: a failed commit restores the attempts as they were before it.
        TransactionOperations secondCommitFails = new TransactionOperations() {
            @Override
            public <T> T execute(org.springframework.transaction.support.TransactionCallback<T> action) {
                Map<UUID, NotificationDeliveryAttempt> before = new HashMap<>();
                attempts.byId.forEach((id, a) -> before.put(id, copy(a)));
                T result = action.doInTransaction(null);
                // The first transaction expires the stale backlog, then one per attempt: the third is the second send.
                if (transactionsRun.incrementAndGet() == 3) {
                    attempts.byId.clear();
                    attempts.byId.putAll(before);
                    attempts.endTransaction();
                    throw new IllegalStateException("commit failed");
                }
                return result;
            }
        };
        PushNotificationSender sender = message -> {
            sends.incrementAndGet();
            return PushSendResult.sent("ticket-" + sends.get());
        };
        PushDeliveryWorker failingCommit = new PushDeliveryWorker(attempts, deviceTokens, notifications, preferences,
                sender, clock, meterRegistry, true, 100, 5, BASE_BACKOFF_MS, MAX_AGE, MAX_RUN, secondCommitFails);

        assertThat(failingCommit.processPendingBatch()).isEqualTo(1);
        worker(sender, 5).processPendingBatch();

        assertThat(sends.get()).as("the first push once, the one whose commit failed twice").isEqualTo(3);
        assertThat(List.of(first.id(), second.id()))
                .allMatch(id -> attempts.byId.get(id).status() == DeliveryStatus.SENT);
    }

    private static NotificationDeliveryAttempt copy(NotificationDeliveryAttempt a) {
        return new NotificationDeliveryAttempt(a.id(), a.notificationId(), a.userId(), a.channel(), a.deviceTokenId(),
                a.status(), a.providerMessageId(), a.failureReason(), a.attemptCount(), a.attemptedAt(),
                a.nextAttemptAt(), a.createdAt(), a.updatedAt(), a.version());
    }

    @Test
    void noopSenderMarksAttemptSent() {
        NotificationDeliveryAttempt attempt = persistPendingAttempt();
        PushDeliveryWorker worker = worker(new NoopPushNotificationSender(), 5);

        int processed = worker.processPendingBatch();

        assertThat(processed).isEqualTo(1);
        NotificationDeliveryAttempt saved = attempts.byId.get(attempt.id());
        assertThat(saved.status()).isEqualTo(DeliveryStatus.SENT);
        assertThat(saved.providerMessageId()).startsWith("noop-");
        assertThat(saved.nextAttemptAt()).isNull();
    }

    @Test
    void actualExpoTicketIsPersistedAndNeverRetried() {
        var builder = org.springframework.web.client.RestClient.builder().baseUrl("https://expo.invalid");
        var server = org.springframework.test.web.client.MockRestServiceServer.bindTo(builder).build();
        server.expect(org.springframework.test.web.client.match.MockRestRequestMatchers.requestTo("https://expo.invalid/push/send"))
                .andRespond(org.springframework.test.web.client.response.MockRestResponseCreators.withSuccess(
                        "{\"data\":{\"status\":\"ok\",\"id\":\"provider-ticket-123\"}}",
                        org.springframework.http.MediaType.APPLICATION_JSON));
        var sender = new ExpoPushNotificationSender(builder.build(),
                new com.parkio.notification.infrastructure.metrics.PushSenderMetrics(meterRegistry), "default", "quiet");
        var attempt = persistPendingAttempt();
        var worker = worker(sender, 5);
        assertThat(worker.processPendingBatch()).isEqualTo(1);
        assertThat(worker.processPendingBatch()).isZero();
        assertThat(attempts.byId.get(attempt.id()).providerMessageId()).isEqualTo("provider-ticket-123");
        assertThat(attempts.byId.get(attempt.id()).status()).isEqualTo(DeliveryStatus.SENT);
        assertThat(meterRegistry.counter("parkio.notification.delivery.retry.count").count()).isZero();
        server.verify();
    }

    @Test
    void actualRefusedConnectionKeepsBoundedRetryAndToken() throws Exception {
        int closedPort;
        try (var probe = new java.net.ServerSocket(0, 1, java.net.InetAddress.getLoopbackAddress())) {
            closedPort = probe.getLocalPort();
        }
        var factory = new org.springframework.http.client.SimpleClientHttpRequestFactory();
        // Windows reports a refused loopback connect only after SYN retries (about 2 s).
        factory.setConnectTimeout(Duration.ofSeconds(5));
        var sender = new ExpoPushNotificationSender(org.springframework.web.client.RestClient.builder()
                .baseUrl("http://127.0.0.1:" + closedPort).requestFactory(factory).build(),
                new com.parkio.notification.infrastructure.metrics.PushSenderMetrics(meterRegistry), "default", "quiet");
        var attempt = persistPendingAttempt();
        var worker = worker(sender, 3);

        worker.processPendingBatch();

        var saved = attempts.byId.get(attempt.id());
        assertThat(saved.status()).isEqualTo(DeliveryStatus.PENDING);
        assertThat(saved.failureReason()).isEqualTo("PROVIDER_UNAVAILABLE");
        assertThat(saved.attemptCount()).isEqualTo(1);
        assertThat(saved.nextAttemptAt()).isEqualTo(NOW.plusMillis(BASE_BACKOFF_MS));
        assertThat(deviceTokens.findById(saved.deviceTokenId()).orElseThrow().active()).isTrue();
        assertThat(meterRegistry.counter("parkio.notification.delivery.retry.count").count()).isEqualTo(1);
    }

    /** #595: a send whose response never completes ends at the read timeout, and the batch still releases it. */
    @Test
    void actualStalledResponseIsTerminalUnknownAndReleasesTheClaim() throws Exception {
        Duration readTimeout = Duration.ofMillis(800);
        try (var silentExpo = SilentPeer.start()) {
            var sender = new ExpoPushNotificationSender(org.springframework.web.client.RestClient.builder()
                    .baseUrl(silentExpo.baseUrl())
                    .requestFactory(com.parkio.notification.infrastructure.config.ExpoPushConfig.requestFactory(
                            org.springframework.boot.http.client.HttpClientSettings.defaults(),
                            Duration.ofMillis(300), readTimeout))
                    .build(),
                    new com.parkio.notification.infrastructure.metrics.PushSenderMetrics(meterRegistry), "default", "quiet");
            var attempt = persistPendingAttempt();
            var worker = worker(sender, 5);

            long started = System.nanoTime();
            int processed = org.junit.jupiter.api.Assertions.assertTimeoutPreemptively(
                    Duration.ofSeconds(10), worker::processPendingBatch);
            Duration elapsed = Duration.ofNanos(System.nanoTime() - started);

            assertThat(processed).isEqualTo(1);
            assertThat(silentExpo.awaitRequestHead(Duration.ofSeconds(1))).isTrue();
            assertThat(elapsed).isGreaterThanOrEqualTo(readTimeout);
            var saved = attempts.byId.get(attempt.id());
            assertThat(saved.status()).isEqualTo(DeliveryStatus.FAILED);
            assertThat(saved.failureReason()).isEqualTo("PROVIDER_OUTCOME_UNKNOWN");
            assertThat(saved.attemptCount()).isEqualTo(1);
            assertThat(saved.nextAttemptAt()).isNull();
            assertThat(attempts.claimed).isEmpty();
            assertThat(worker.processPendingBatch()).isZero();
            assertThat(silentExpo.connectionCount()).isEqualTo(1);
            assertThat(deviceTokens.findById(saved.deviceTokenId()).orElseThrow().active()).isTrue();
            assertThat(meterRegistry.counter("parkio.notification.delivery.retry.count").count()).isZero();
            assertThat(meterRegistry.counter("parkio.notification.push.outcome_unknown.count").count()).isEqualTo(1);
            assertThat(meterRegistry.counter("parkio.notification.push.provider_unavailable.count").count()).isZero();
        }
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.ValueSource(strings = {"PROVIDER_OUTCOME_UNKNOWN", "PROVIDER_CONFIGURATION_ERROR"})
    void unresolvedOrConfigurationFailureIsTerminalAndPreservesToken(String reason) {
        var attempt = persistPendingAttempt();
        var worker = worker(message -> PushSendResult.failed(reason), 5);
        worker.processPendingBatch();
        assertThat(worker.processPendingBatch()).isZero();
        var saved = attempts.byId.get(attempt.id());
        assertThat(saved.status()).isEqualTo(DeliveryStatus.FAILED);
        assertThat(saved.failureReason()).isEqualTo(reason);
        assertThat(saved.attemptCount()).isEqualTo(1);
        assertThat(saved.nextAttemptAt()).isNull();
        assertThat(deviceTokens.findById(saved.deviceTokenId()).orElseThrow().active()).isTrue();
        assertThat(meterRegistry.counter("parkio.notification.delivery.retry.count").count()).isZero();
    }

    @Test
    void disabledWorkerDoesNotClaimOrSyntheticallyDeliverPendingAttempt() {
        NotificationDeliveryAttempt attempt = persistPendingAttempt();
        AtomicInteger sends = new AtomicInteger();
        PushDeliveryWorker worker = worker(message -> {
            sends.incrementAndGet();
            return PushSendResult.sent("must-not-be-used");
        }, 5, false);

        worker.tick();
        int processed = worker.processPendingBatch();

        assertThat(processed).isZero();
        assertThat(sends).hasValue(0);
        NotificationDeliveryAttempt unchanged = attempts.byId.get(attempt.id());
        assertThat(unchanged.status()).isEqualTo(DeliveryStatus.PENDING);
        assertThat(unchanged.attemptCount()).isZero();
        assertThat(unchanged.providerMessageId()).isNull();
        assertThat(meterRegistry.counter("parkio.notification.delivery.worker.success.count").count())
                .isZero();
    }

    @Test
    void workerCountersTrackSuccessAndFailure() {
        persistPendingAttempt();
        worker(new NoopPushNotificationSender(), 5).processPendingBatch();

        persistPendingAttempt();
        worker(message -> PushSendResult.failed("PROVIDER_TIMEOUT"), 5).processPendingBatch();

        assertThat(meterRegistry.counter("parkio.notification.delivery.worker.success.count").count())
                .isEqualTo(1.0);
        assertThat(meterRegistry.counter("parkio.notification.delivery.worker.failure.count").count())
                .isEqualTo(1.0);
    }

    @Test
    void failureAtMaxAttemptsBecomesFailedWithoutLeakingSecret() {
        NotificationDeliveryAttempt attempt = persistPendingAttempt();
        PushDeliveryWorker worker = worker(message -> PushSendResult.failed("PROVIDER_TIMEOUT"), 1);

        worker.processPendingBatch();

        NotificationDeliveryAttempt saved = attempts.byId.get(attempt.id());
        assertThat(saved.status()).isEqualTo(DeliveryStatus.FAILED);
        assertThat(saved.failureReason()).isEqualTo("PROVIDER_TIMEOUT");
        assertThat(saved.failureReason()).doesNotContain(SECRET_TOKEN);
        assertThat(saved.providerMessageId()).isNull();
        assertThat(saved.nextAttemptAt()).isNull();
    }

    /**
     * NOTIF-12: a message Expo refused as too big is as big at every retry, so it fails at once; a rate limit
     * ({@code PROVIDER_REJECTED}, for example MessageRateExceeded) is still retried with backoff, as Expo asks.
     */
    @Test
    void aTooBigMessageFailsAtOnceWhileARejectionIsStillRetried() {
        var tooBig = persistPendingAttempt();
        worker(message -> PushSendResult.failed(ExpoPushNotificationSender.FAILURE_MESSAGE_TOO_BIG), 5)
                .processPendingBatch();
        var savedTooBig = attempts.byId.get(tooBig.id());
        assertThat(savedTooBig.status()).isEqualTo(DeliveryStatus.FAILED);
        assertThat(savedTooBig.attemptCount()).isEqualTo(1);
        assertThat(savedTooBig.nextAttemptAt()).isNull();
        assertThat(deviceTokens.findById(savedTooBig.deviceTokenId()).orElseThrow().active()).isTrue();

        var rateLimited = persistPendingAttempt();
        worker(message -> PushSendResult.failed(ExpoPushNotificationSender.FAILURE_PROVIDER_REJECTED), 5)
                .processPendingBatch();
        var savedRateLimited = attempts.byId.get(rateLimited.id());
        assertThat(savedRateLimited.status()).isEqualTo(DeliveryStatus.PENDING);
        assertThat(savedRateLimited.attemptCount()).isEqualTo(1);
        assertThat(savedRateLimited.nextAttemptAt()).isEqualTo(NOW.plusMillis(BASE_BACKOFF_MS));
    }

    @Test
    void failureBelowMaxAttemptsStaysPendingWithBackoff() {
        NotificationDeliveryAttempt attempt = persistPendingAttempt();
        PushDeliveryWorker worker = worker(message -> PushSendResult.failed("PROVIDER_TIMEOUT"), 3);

        worker.processPendingBatch();

        NotificationDeliveryAttempt saved = attempts.byId.get(attempt.id());
        assertThat(saved.status()).isEqualTo(DeliveryStatus.PENDING);
        assertThat(saved.attemptCount()).isEqualTo(1);
        assertThat(saved.nextAttemptAt()).isAfter(NOW);
        assertThat(saved.nextAttemptAt()).isEqualTo(NOW.plusMillis(BASE_BACKOFF_MS));
    }

    @Test
    void backoffGrowsExponentiallyAcrossFailures() {
        NotificationDeliveryAttempt attempt = persistPendingAttempt();
        PushDeliveryWorker worker = worker(message -> PushSendResult.failed("PROVIDER_TIMEOUT"), 5);

        // Second failure: re-arm the attempt as due (the fake clock never advances).
        worker.processPendingBatch();
        attempts.makeDue(attempt.id(), NOW);
        worker.processPendingBatch();

        NotificationDeliveryAttempt saved = attempts.byId.get(attempt.id());
        assertThat(saved.attemptCount()).isEqualTo(2);
        assertThat(saved.nextAttemptAt()).isEqualTo(NOW.plusMillis(2 * BASE_BACKOFF_MS));
    }

    @Test
    void pendingAttemptWithFutureNextAttemptAtIsSkipped() {
        NotificationDeliveryAttempt attempt = persistPendingAttempt();
        attempts.makeDue(attempt.id(), NOW.plus(Duration.ofMinutes(5)));
        PushDeliveryWorker worker = worker(new NoopPushNotificationSender(), 5);

        int processed = worker.processPendingBatch();

        assertThat(processed).isZero();
        assertThat(attempts.byId.get(attempt.id()).status()).isEqualTo(DeliveryStatus.PENDING);
        assertThat(attempts.byId.get(attempt.id()).attemptCount()).isZero();
    }

    /**
     * #651: shutdown interrupts a tick that is still sending ({@code shutdownNow()} once the lifecycle stop phase
     * ends). The send in flight keeps its conservative unknown outcome. Spring's JDK request sets the interrupt flag
     * again, so every later send of the batch would fail at once as well; the tick leaves the batch instead, and the
     * attempts it never tried stay due for the next tick.
     */
    @Test
    void interruptedTickLeavesTheAttemptsItNeverTriedForTheNextTick() {
        List<UUID> batch = List.of(
                persistPendingAttempt().id(), persistPendingAttempt().id(), persistPendingAttempt().id());
        AtomicInteger sends = new AtomicInteger();
        // Like the Expo sender when shutdownNow() interrupts its send: an unknown outcome, the interrupt flag set.
        PushDeliveryWorker interruptedWorker = worker(message -> {
            sends.incrementAndGet();
            Thread.currentThread().interrupt();
            return PushSendResult.failed(ExpoPushNotificationSender.FAILURE_OUTCOME_UNKNOWN);
        }, 5);

        int processed;
        boolean interruptKept;
        try {
            processed = interruptedWorker.processPendingBatch();
        } finally {
            // Clears the flag, so it cannot leak into the next test.
            interruptKept = Thread.interrupted();
        }
        attempts.endTransaction();

        assertThat(interruptKept).as("the interrupt stays set for the executor").isTrue();
        assertThat(sends).as("sends").hasValue(1);
        assertThat(processed).isEqualTo(1);
        List<NotificationDeliveryAttempt> afterTick = batch.stream().map(attempts.byId::get).toList();
        assertThat(afterTick).filteredOn(a -> a.status() == DeliveryStatus.FAILED).singleElement().satisfies(a -> {
            assertThat(a.failureReason()).isEqualTo(ExpoPushNotificationSender.FAILURE_OUTCOME_UNKNOWN);
            assertThat(a.attemptCount()).isEqualTo(1);
        });
        assertThat(afterTick).filteredOn(a -> a.status() == DeliveryStatus.PENDING).hasSize(2).allSatisfy(a -> {
            assertThat(a.attemptCount()).isZero();
            assertThat(a.failureReason()).isNull();
            assertThat(a.nextAttemptAt()).isEqualTo(NOW);
        });

        // The next tick takes the two attempts that the interrupted one never tried.
        assertThat(worker(new NoopPushNotificationSender(), 5).processPendingBatch()).isEqualTo(2);
        assertThat(batch.stream().map(attempts.byId::get).map(NotificationDeliveryAttempt::status))
                .containsExactlyInAnyOrder(DeliveryStatus.FAILED, DeliveryStatus.SENT, DeliveryStatus.SENT);
    }

    /**
     * #659: the interrupt can also land while the tick looks up an attempt's token and notification, after the
     * check before that attempt. Its send would then start on an interrupted thread and fail at once as a terminal
     * unknown outcome, although it never reached Expo. The tick leaves that attempt untouched instead.
     */
    @Test
    void interruptDuringTheLookupsLeavesThatAttemptUntouched() {
        NotificationDeliveryAttempt attempt = persistPendingAttempt();
        NotificationRepository interruptedLookup = new NotificationRepository() {
            @Override
            public Notification save(Notification notification) {
                return notifications.save(notification);
            }

            @Override
            public Optional<Notification> findById(UUID id) {
                // shutdownNow() lands during the lookup.
                Thread.currentThread().interrupt();
                return notifications.findById(id);
            }

            @Override
            public Optional<Notification> findByIdForUpdate(UUID id) {
                return notifications.findByIdForUpdate(id);
            }

            @Override
            public List<Notification> findRecentByUserId(UUID userId, int limit) {
                return notifications.findRecentByUserId(userId, limit);
            }

            @Override
            public List<Notification> findByUserIdBefore(UUID userId, NotificationCursor before, int limit) {
                return notifications.findByUserIdBefore(userId, before, limit);
            }

            @Override
            public long countUnreadByUserId(UUID userId) {
                return notifications.countUnreadByUserId(userId);
            }

            @Override
            public int markAllReadByUserId(UUID userId, Instant readAt) {
                return notifications.markAllReadByUserId(userId, readAt);
            }

            @Override
            public boolean rewriteContent(UUID id, UUID userId, NotificationType type, String title, String body,
                                          Map<String, String> metadata, Instant happenedAt) {
                return notifications.rewriteContent(id, userId, type, title, body, metadata, happenedAt);
            }

            @Override
            public Optional<Notification> findLastAccountStatusNoticeUntil(UUID userId, Instant at) {
                return notifications.findLastAccountStatusNoticeUntil(userId, at);
            }

            @Override
            public Optional<Notification> findFirstAccountStatusNoticeAfter(UUID userId, Instant at) {
                return notifications.findFirstAccountStatusNoticeAfter(userId, at);
            }
        };
        AtomicInteger sends = new AtomicInteger();
        // Like the Expo sender: a send started on an interrupted thread fails at once as an unknown outcome.
        PushNotificationSender sender = message -> {
            sends.incrementAndGet();
            return Thread.currentThread().isInterrupted()
                    ? PushSendResult.failed(ExpoPushNotificationSender.FAILURE_OUTCOME_UNKNOWN)
                    : PushSendResult.sent("synthetic-ticket");
        };
        PushDeliveryWorker interruptedWorker = new PushDeliveryWorker(attempts, deviceTokens, interruptedLookup,
                preferences, sender, clock, meterRegistry, true, 100, 5, BASE_BACKOFF_MS, MAX_AGE, MAX_RUN,
                TransactionOperations.withoutTransaction());

        int processed;
        boolean interruptKept;
        try {
            processed = interruptedWorker.processPendingBatch();
        } finally {
            // Clears the flag, so it cannot leak into the next test.
            interruptKept = Thread.interrupted();
        }
        attempts.endTransaction();

        assertThat(interruptKept).as("the interrupt stays set for the executor").isTrue();
        assertThat(sends).as("sends").hasValue(0);
        assertThat(processed).isZero();
        NotificationDeliveryAttempt untouched = attempts.byId.get(attempt.id());
        assertThat(untouched.status()).isEqualTo(DeliveryStatus.PENDING);
        assertThat(untouched.attemptCount()).isZero();
        assertThat(untouched.failureReason()).isNull();
        assertThat(untouched.nextAttemptAt()).isEqualTo(NOW);
        assertThat(meterRegistry.counter("parkio.notification.delivery.worker.failure.count").count()).isZero();

        // The next tick sends it.
        assertThat(worker(sender, 5).processPendingBatch()).isEqualTo(1);
        assertThat(attempts.byId.get(attempt.id()).status()).isEqualTo(DeliveryStatus.SENT);
    }

    @Test
    void senderExceptionRecordsSanitisedFailureWithoutAbortingBatch() {
        NotificationDeliveryAttempt first = persistPendingAttempt();
        NotificationDeliveryAttempt second = persistPendingAttempt();
        AtomicInteger calls = new AtomicInteger();
        PushDeliveryWorker worker = worker(message -> {
            if (calls.getAndIncrement() == 0) {
                throw new IllegalStateException("boom with " + SECRET_TOKEN);
            }
            return PushSendResult.sent("provider-ok");
        }, 5);

        int processed = worker.processPendingBatch();

        assertThat(processed).isEqualTo(2);
        // One attempt failed with a sanitised reason, the other was still delivered.
        List<NotificationDeliveryAttempt> all = List.of(
                attempts.byId.get(first.id()), attempts.byId.get(second.id()));
        assertThat(all).filteredOn(a -> a.status() == DeliveryStatus.PENDING)
                .singleElement()
                .satisfies(a -> {
                    assertThat(a.failureReason()).isEqualTo(PushDeliveryWorker.REASON_PROVIDER_ERROR);
                    assertThat(a.failureReason()).doesNotContain(SECRET_TOKEN);
                });
        assertThat(all).filteredOn(a -> a.status() == DeliveryStatus.SENT).hasSize(1);
    }

    @Test
    void invalidDeviceTokenDeactivatesToken() {
        UUID user = UUID.randomUUID();
        DeviceToken token = persistToken(user);
        Notification notification = notifications.save(Notification.create(
                user,
                NotificationType.LEVEL_UP,
                NotificationChannel.IN_APP,
                "Level up!",
                "You reached level 2.",
                Map.of("deeplink", "/gamification"),
                NOW));
        NotificationDeliveryAttempt attempt = attempts.save(NotificationDeliveryAttempt.pending(
                notification.id(), user, NotificationChannel.PUSH, token.id(), NOW));
        PushDeliveryWorker worker = worker(
                message -> PushSendResult.failed(ExpoPushNotificationSender.FAILURE_INVALID_DEVICE_TOKEN), 1);

        worker.processPendingBatch();

        assertThat(deviceTokens.findById(token.id())).get().satisfies(saved -> assertThat(saved.active()).isFalse());
        assertThat(attempts.byId.get(attempt.id()).failureReason())
                .isEqualTo(ExpoPushNotificationSender.FAILURE_INVALID_DEVICE_TOKEN);
    }

    @Test
    void inactiveTokenFailsAttempt() {
        UUID user = UUID.randomUUID();
        DeviceToken token = DeviceToken.register(user, SECRET_TOKEN, DevicePlatform.ANDROID, NOW);
        token.deactivate(NOW);
        deviceTokens.save(token);
        Notification notification = persistNotification(user);
        NotificationDeliveryAttempt attempt = attempts.save(NotificationDeliveryAttempt.pending(
                notification.id(), user, NotificationChannel.PUSH, token.id(), NOW));
        PushDeliveryWorker worker = worker(new NoopPushNotificationSender(), 1);

        worker.processPendingBatch();

        assertThat(attempts.byId.get(attempt.id()).failureReason()).isEqualTo("DEVICE_TOKEN_INACTIVE");
    }

    /** A notification or token that is gone cannot be sent later either: FAILED at once, not after five tries. */
    @Test
    void attemptsWhoseNotificationOrTokenIsGoneFailWithoutRetry() {
        UUID user = UUID.randomUUID();
        DeviceToken token = deviceTokens.save(DeviceToken.register(user, SECRET_TOKEN, DevicePlatform.ANDROID, NOW));
        NotificationDeliveryAttempt noNotification = attempts.save(NotificationDeliveryAttempt.pending(
                UUID.randomUUID(), user, NotificationChannel.PUSH, token.id(), NOW));
        NotificationDeliveryAttempt noToken = attempts.save(NotificationDeliveryAttempt.pending(
                persistNotification(user).id(), user, NotificationChannel.PUSH, null, NOW));
        PushDeliveryWorker worker = worker(new NoopPushNotificationSender(), 5);

        worker.processPendingBatch();

        assertThat(attempts.byId.get(noNotification.id())).satisfies(a -> {
            assertThat(a.status()).isEqualTo(DeliveryStatus.FAILED);
            assertThat(a.failureReason()).isEqualTo("NOTIFICATION_NOT_FOUND");
            assertThat(a.attemptCount()).isEqualTo(1);
        });
        assertThat(attempts.byId.get(noToken.id())).satisfies(a -> {
            assertThat(a.status()).isEqualTo(DeliveryStatus.FAILED);
            assertThat(a.failureReason()).isEqualTo("MISSING_DEVICE_TOKEN");
        });
    }

    /**
     * Simulates two replicas: while worker 1 holds the claim (blocked mid-send), worker 2
     * polls and must see nothing. The fake repository enforces the same exclusivity the
     * production adapter gets from {@code FOR UPDATE SKIP LOCKED}.
     */
    @Test
    void twoWorkersCannotProcessTheSamePendingAttempt() throws Exception {
        NotificationDeliveryAttempt attempt = persistPendingAttempt();
        CountDownLatch claimedByFirst = new CountDownLatch(1);
        CountDownLatch releaseFirst = new CountDownLatch(1);
        AtomicInteger sends = new AtomicInteger();
        PushNotificationSender blockingSender = message -> {
            sends.incrementAndGet();
            claimedByFirst.countDown();
            try {
                releaseFirst.await(5, TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            return PushSendResult.sent("provider-1");
        };
        PushNotificationSender countingSender = message -> {
            sends.incrementAndGet();
            return PushSendResult.sent("provider-2");
        };
        PushDeliveryWorker worker1 = worker(blockingSender, 5);
        PushDeliveryWorker worker2 = worker(countingSender, 5);

        Thread first = new Thread(worker1::processPendingBatch);
        first.start();
        assertThat(claimedByFirst.await(5, TimeUnit.SECONDS)).isTrue();

        int processedBySecond = worker2.processPendingBatch();

        releaseFirst.countDown();
        first.join(5_000);

        assertThat(processedBySecond).isZero();
        assertThat(sends.get()).isEqualTo(1);
        assertThat(attempts.byId.get(attempt.id()).status()).isEqualTo(DeliveryStatus.SENT);
    }

    private PushDeliveryWorker worker(PushNotificationSender sender, int maxAttempts) {
        return worker(sender, maxAttempts, true);
    }

    private PushDeliveryWorker worker(PushNotificationSender sender, int maxAttempts, boolean enabled) {
        return worker(sender, maxAttempts, enabled, clock);
    }

    private PushDeliveryWorker worker(PushNotificationSender sender, int maxAttempts, boolean enabled, Clock time) {
        return new PushDeliveryWorker(attempts, deviceTokens, notifications, preferences, sender, time,
                meterRegistry, enabled, 100, maxAttempts, BASE_BACKOFF_MS, MAX_AGE, MAX_RUN,
                TransactionOperations.withoutTransaction());
    }

    private NotificationDeliveryAttempt persistPendingAttempt() {
        UUID user = UUID.randomUUID();
        DeviceToken token = persistToken(user);
        Notification notification = persistNotification(user);
        return attempts.save(NotificationDeliveryAttempt.pending(
                notification.id(), user, NotificationChannel.PUSH, token.id(), NOW));
    }

    private DeviceToken persistToken(UUID user) {
        return deviceTokens.save(DeviceToken.register(user, SECRET_TOKEN, DevicePlatform.ANDROID, NOW));
    }

    private Notification persistNotification(UUID user) {
        return persistNotification(user, NOW);
    }

    private Notification persistNotification(UUID user, Instant createdAt) {
        return notifications.save(Notification.create(user, NotificationType.LEVEL_UP, NotificationChannel.IN_APP,
                "Level up!", "You reached level 2.", createdAt));
    }

    // --- Fakes -----------------------------------------------------------

    /** A clock that the sender moves on. */
    private static final class MutableClock extends Clock {
        private Instant now;

        MutableClock(Instant now) {
            this.now = now;
        }

        @Override
        public ZoneId getZone() {
            return ZoneOffset.UTC;
        }

        @Override
        public Clock withZone(ZoneId zone) {
            return this;
        }

        @Override
        public Instant instant() {
            return now;
        }
    }

    /**
     * In-memory repository whose {@code claimDue} mirrors the production adapter's
     * {@code FOR UPDATE SKIP LOCKED} contract: claimed rows are excluded from other
     * claimers until {@code save} releases them.
     */
    private static final class FakeAttemptRepository implements NotificationDeliveryAttemptRepository {
        private final Map<UUID, NotificationDeliveryAttempt> byId = new HashMap<>();
        private final Set<UUID> claimed = new HashSet<>();
        /** Counted by the statement that begins a batch. */
        private int batchesBegun;

        @Override
        public synchronized NotificationDeliveryAttempt save(NotificationDeliveryAttempt attempt) {
            byId.put(attempt.id(), attempt);
            claimed.remove(attempt.id());
            return attempt;
        }

        @Override
        public synchronized List<NotificationDeliveryAttempt> claimDue(Instant now, int limit) {
            List<NotificationDeliveryAttempt> due = byId.values().stream()
                    .filter(a -> a.status() == DeliveryStatus.PENDING)
                    .filter(a -> a.nextAttemptAt() != null && !a.nextAttemptAt().isAfter(now))
                    .filter(a -> !claimed.contains(a.id()))
                    .limit(limit)
                    .toList();
            due.forEach(a -> claimed.add(a.id()));
            return due;
        }

        @Override
        public synchronized int expirePendingCreatedBefore(Instant cutoff, String reason, Instant now) {
            batchesBegun++;
            List<NotificationDeliveryAttempt> stale = byId.values().stream()
                    .filter(a -> a.status() == DeliveryStatus.PENDING && a.createdAt().isBefore(cutoff))
                    .toList();
            stale.forEach(a -> a.markSkipped(reason, now));
            return stale.size();
        }

        @Override
        public synchronized boolean existsByNotificationIdAndChannel(UUID notificationId,
                                                                     NotificationChannel channel) {
            return byId.values().stream()
                    .anyMatch(a -> a.notificationId().equals(notificationId) && a.channel() == channel);
        }

        /**
         * Test helper: the end of the tick's transaction. In production its commit releases the
         * {@code FOR UPDATE SKIP LOCKED} claims of the rows the tick did not save.
         */
        synchronized void endTransaction() {
            claimed.clear();
        }

        /** Test helper: rewrites nextAttemptAt (e.g. to re-arm an attempt as due). */
        synchronized void makeDue(UUID attemptId, Instant nextAttemptAt) {
            NotificationDeliveryAttempt a = byId.get(attemptId);
            byId.put(attemptId, new NotificationDeliveryAttempt(a.id(), a.notificationId(), a.userId(),
                    a.channel(), a.deviceTokenId(), a.status(), a.providerMessageId(), a.failureReason(),
                    a.attemptCount(), a.attemptedAt(), nextAttemptAt, a.createdAt(), a.updatedAt(), a.version()));
        }
    }

    private static final class FakeDeviceTokenRepository implements DeviceTokenRepository {
        private final Map<UUID, DeviceToken> byId = new HashMap<>();

        @Override
        public DeviceToken save(DeviceToken deviceToken) {
            byId.put(deviceToken.id(), deviceToken);
            return deviceToken;
        }

        @Override
        public Optional<DeviceToken> findById(UUID id) {
            return Optional.ofNullable(byId.get(id));
        }

        @Override
        public Optional<DeviceToken> findByUserIdAndToken(UUID userId, String token) {
            return byId.values().stream()
                    .filter(t -> t.userId().equals(userId) && t.token().equals(token))
                    .findFirst();
        }

        @Override
        public List<DeviceToken> findActiveByUserId(UUID userId) {
            return byId.values().stream()
                    .filter(t -> t.userId().equals(userId) && t.active())
                    .toList();
        }
    }

    private static final class FakeNotificationRepository implements NotificationRepository {
        private final Map<UUID, Notification> byId = new HashMap<>();

        @Override
        public Notification save(Notification notification) {
            byId.put(notification.id(), notification);
            return notification;
        }

        @Override
        public Optional<Notification> findById(UUID id) {
            return Optional.ofNullable(byId.get(id));
        }

        @Override
        public Optional<Notification> findByIdForUpdate(UUID id) {
            return findById(id);
        }

        @Override
        public List<Notification> findRecentByUserId(UUID userId, int limit) {
            return byId.values().stream()
                    .filter(n -> n.userId().equals(userId))
                    .limit(limit)
                    .toList();
        }

        /** Paging is the database's order and its comparison of ids: {@code NotificationPagingHttpTest} covers it. */
        @Override
        public List<Notification> findByUserIdBefore(UUID userId, NotificationCursor before, int limit) {
            throw new UnsupportedOperationException();
        }

        @Override
        public long countUnreadByUserId(UUID userId) {
            return byId.values().stream()
                    .filter(n -> n.userId().equals(userId) && n.status() != NotificationStatus.READ)
                    .count();
        }

        @Override
        public int markAllReadByUserId(UUID userId, Instant readAt) {
            List<Notification> unread = byId.values().stream()
                    .filter(n -> n.userId().equals(userId) && n.status() != NotificationStatus.READ)
                    .toList();
            unread.forEach(n -> n.markRead(readAt));
            return unread.size();
        }

        @Override
        public boolean rewriteContent(UUID id, UUID userId, NotificationType type, String title, String body,
                                      Map<String, String> metadata, Instant happenedAt) {
            Notification existing = byId.get(id);
            if (existing == null || !existing.userId().equals(userId)) {
                return false;
            }
            Instant createdAt = happenedAt.isBefore(existing.createdAt()) ? happenedAt : existing.createdAt();
            byId.put(id, new Notification(id, userId, type, existing.channel(), title, body, metadata,
                    existing.status(), createdAt, existing.readAt(), existing.version()));
            return true;
        }

        /** The worker never asks; nothing here is about an account's status. */
        @Override
        public Optional<Notification> findLastAccountStatusNoticeUntil(UUID userId, Instant at) {
            return Optional.empty();
        }

        @Override
        public Optional<Notification> findFirstAccountStatusNoticeAfter(UUID userId, Instant at) {
            return Optional.empty();
        }
    }

    private static final class FakePreferenceRepository implements NotificationPreferenceRepository {
        private final Map<UUID, NotificationPreference> byUser = new HashMap<>();

        @Override
        public NotificationPreference save(NotificationPreference preference) {
            byUser.put(preference.userId(), preference);
            return preference;
        }

        @Override
        public Optional<NotificationPreference> findByUserId(UUID userId) {
            return Optional.ofNullable(byUser.get(userId));
        }
    }
}
