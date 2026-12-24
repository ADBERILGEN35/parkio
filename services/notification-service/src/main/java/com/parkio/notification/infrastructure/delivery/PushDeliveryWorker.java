package com.parkio.notification.infrastructure.delivery;

import com.parkio.notification.application.port.DeviceTokenRepository;
import com.parkio.notification.application.port.NotificationDeliveryAttemptRepository;
import com.parkio.notification.application.port.NotificationPreferenceRepository;
import com.parkio.notification.application.port.NotificationRepository;
import com.parkio.notification.application.port.PushMessage;
import com.parkio.notification.application.port.PushNotificationSender;
import com.parkio.notification.application.port.PushSendResult;
import com.parkio.notification.domain.DeliveryStatus;
import com.parkio.notification.domain.DeviceToken;
import com.parkio.notification.domain.Notification;
import com.parkio.notification.domain.NotificationDeliveryAttempt;
import com.parkio.notification.domain.NotificationPreference;
import com.parkio.notification.infrastructure.config.PushDeliverySchedulingConfig;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.HashSet;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.event.ContextClosedEvent;
import org.springframework.context.event.EventListener;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionOperations;

/**
 * Scheduled worker that drains due PENDING push delivery attempts and sends them
 * through the configured {@link PushNotificationSender} (no-op locally; FCM placeholder
 * when explicitly selected).
 *
 * <p><b>Cluster safety:</b> each attempt is claimed with {@code SELECT ... FOR UPDATE SKIP LOCKED},
 * sent and recorded in a transaction of its own, so multiple notification-service replicas can run
 * the worker concurrently without sending the same attempt twice. The row stays locked while it is
 * sent, and its outcome commits before the next attempt is claimed: a failed commit can only make
 * that one attempt due again, never the pushes already sent before it in the tick.
 *
 * <p><b>Retry/backoff:</b> only attempts with {@code nextAttemptAt <= now} are fetched.
 * On failure the attempt stays PENDING with {@code nextAttemptAt} pushed out by
 * exponential backoff ({@code base-backoff * 2^(attemptCount-1)}) until
 * {@code max-attempts} is reached, then it is marked FAILED (terminal). A failing
 * attempt never throws, so one bad attempt cannot roll back the rest of the batch.
 *
 * <p><b>Backlog:</b> a tick goes on with the next batch while the last one was full, for at most {@code max-run}
 * (DB-11): with a pause after every batch, most pushes of a busy evening would grow older than {@code max-age} in the
 * queue. It pauses after a full batch of which the provider took nothing. Going on would use up the retries of the
 * whole queue on a provider that is down.
 *
 * <p><b>Scheduler:</b> the tick runs on its own scheduler ({@link PushDeliverySchedulingConfig}), not on Spring
 * Boot's single shared thread. While Expo does not answer, a tick waits out the read timeout once per attempt, and
 * the outbox relay, retention and Smart Return jobs must not wait with it (#641).
 *
 * <p><b>Notifications switch:</b> before each send the worker reads the user's push preference, which
 * follows the notifications switch (#666), from this service's own table. An attempt queued before the
 * user turned the switch off ends {@code SKIPPED} ({@value #REASON_NOTIFICATIONS_SWITCH_OFF}) instead of
 * being sent.
 *
 * <p>Disabled by default in tests via {@code parkio.notification.delivery.push.enabled}.
 * Never logs device tokens or other secrets (ai-context/07).
 */
@Component
public class PushDeliveryWorker {

    private static final Logger log = LoggerFactory.getLogger(PushDeliveryWorker.class);

    /** Sanitised reason recorded when the sender throws; never the raw exception message. */
    static final String REASON_PROVIDER_ERROR = "PROVIDER_ERROR";
    /** Recorded when the user turned the notifications switch off after the attempt was queued (#666). */
    static final String REASON_NOTIFICATIONS_SWITCH_OFF = "NOTIFICATIONS_SWITCH_OFF";
    /**
     * Recorded for an attempt that waited longer than {@code max-age}, or whose notification tells of something
     * longer ago than that: a late push is worse than none.
     */
    static final String REASON_EXPIRED = "EXPIRED";
    static final String REASON_MISSING_DEVICE_TOKEN = "MISSING_DEVICE_TOKEN";
    static final String REASON_NOTIFICATION_NOT_FOUND = "NOTIFICATION_NOT_FOUND";

    private final NotificationDeliveryAttemptRepository attempts;
    private final DeviceTokenRepository deviceTokens;
    private final NotificationRepository notifications;
    private final NotificationPreferenceRepository preferences;
    private final PushNotificationSender sender;
    private final Clock clock;
    private final boolean enabled;
    private final int batchSize;
    private final int maxAttempts;
    private final Duration baseBackoff;
    private final Duration maxAge;
    private final Duration maxRun;
    private final TransactionOperations transactions;
    private final Counter workerSuccess;
    private final Counter workerFailure;
    private final Counter deliveryRetry;
    private final Counter deliveryExpired;
    private volatile boolean stopping;

    public PushDeliveryWorker(
            NotificationDeliveryAttemptRepository attempts,
            DeviceTokenRepository deviceTokens,
            NotificationRepository notifications,
            NotificationPreferenceRepository preferences,
            PushNotificationSender sender,
            Clock clock,
            MeterRegistry meterRegistry,
            @Value("${parkio.notification.delivery.push.enabled:true}") boolean enabled,
            @Value("${parkio.notification.delivery.push.batch-size:100}") int batchSize,
            @Value("${parkio.notification.delivery.push.max-attempts:5}") int maxAttempts,
            @Value("${parkio.notification.delivery.push.base-backoff-ms:30000}") long baseBackoffMs,
            @Value("${parkio.notification.delivery.push.max-age:60m}") Duration maxAge,
            @Value("${parkio.notification.delivery.push.max-run:5m}") Duration maxRun,
            TransactionOperations transactions) {
        if (maxAge == null || maxAge.isNegative() || maxAge.isZero()) {
            throw new IllegalStateException(
                    "parkio.notification.delivery.push.max-age (PARKIO_PUSH_DELIVERY_MAX_AGE) must be greater than 0");
        }
        if (maxRun == null || maxRun.isNegative() || maxRun.isZero()) {
            throw new IllegalStateException(
                    "parkio.notification.delivery.push.max-run (PARKIO_PUSH_DELIVERY_MAX_RUN) must be greater than 0");
        }
        this.attempts = attempts;
        this.deviceTokens = deviceTokens;
        this.notifications = notifications;
        this.preferences = preferences;
        this.sender = sender;
        this.clock = clock;
        this.enabled = enabled;
        this.batchSize = batchSize;
        this.maxAttempts = maxAttempts;
        this.baseBackoff = Duration.ofMillis(baseBackoffMs);
        this.maxAge = maxAge;
        this.maxRun = maxRun;
        this.transactions = transactions;
        this.workerSuccess = Counter.builder("parkio.notification.delivery.worker.success.count")
                .description("Push delivery attempts handed off to the provider by this worker")
                .register(meterRegistry);
        this.workerFailure = Counter.builder("parkio.notification.delivery.worker.failure.count")
                .description("Push delivery attempts that failed a send (retried or terminal)")
                .register(meterRegistry);
        this.deliveryRetry = Counter.builder("parkio.notification.delivery.retry.count")
                .description("Push delivery attempts scheduled for retry after a transient failure")
                .register(meterRegistry);
        this.deliveryExpired = Counter.builder("parkio.notification.delivery.worker.expired.count")
                .description("Push delivery attempts skipped unsent because they were older than max-age")
                .register(meterRegistry);
    }

    @Scheduled(fixedDelayString = "${parkio.notification.delivery.push.fixed-delay-ms:30000}",
            scheduler = PushDeliverySchedulingConfig.PUSH_DELIVERY_SCHEDULER)
    public void tick() {
        if (!enabled) {
            return;
        }
        Instant end = clock.instant().plus(maxRun);
        int processed = 0;
        boolean goOn = true;
        while (goOn) {
            Batch batch = sendBatch();
            processed += batch.handled();
            goOn = batch.handled() > 0 && batch.handled() == batchSize && !batch.providerTookNothing()
                    && !stopping && !Thread.currentThread().isInterrupted();
            if (goOn && !clock.instant().isBefore(end)) {
                log.info("Push delivery tick used up its {} after {} attempt(s); the next tick goes on", maxRun,
                        processed);
                goOn = false;
            }
        }
        if (processed > 0) {
            log.debug("Push delivery worker processed {} attempt(s)", processed);
        }
    }

    /** The stop phase waits for a running tick and interrupts its send in the end, so no further batch begins. */
    @EventListener(ContextClosedEvent.class)
    void stopAfterThisBatch() {
        stopping = true;
    }

    /**
     * Processes up to {@code batch-size} due PENDING attempts, each claimed, sent and recorded
     * in its own transaction. Returns how many were handled. Send failures are recorded as
     * attempt state, never thrown. A failed commit stops the tick; it rolls back only the
     * attempt it belongs to.
     *
     * <p>An interrupted tick (shutdown calls {@code shutdownNow()} once the lifecycle stop
     * phase ends) keeps the interrupt flag and sends nothing more (#651, #659). It stops
     * before its next claim, or before the send of an attempt whose lookups the interrupt
     * caught. Every later send would fail at once and be recorded as a terminal unknown
     * outcome. The attempts it has not sent stay untouched for the next tick.
     */
    public int processPendingBatch() {
        return enabled ? sendBatch().handled() : 0;
    }

    private Batch sendBatch() {
        expireStaleBacklog();
        Set<UUID> seen = new HashSet<>();
        int handled = 0;
        int taken = 0;
        int refused = 0;
        while (handled < batchSize) {
            if (Thread.currentThread().isInterrupted()) {
                log.warn("Push delivery tick interrupted after {} attempt(s); the rest wait for the next tick", handled);
                break;
            }
            Outcome outcome;
            try {
                outcome = transactions.execute(status -> {
                    List<NotificationDeliveryAttempt> claimed = attempts.claimDue(clock.instant(), 1);
                    // An attempt due again at once (no backoff) waits for the next batch.
                    if (claimed.isEmpty() || !seen.add(claimed.get(0).id())) {
                        return null;
                    }
                    return deliver(claimed.get(0));
                });
            } catch (RuntimeException ex) {
                log.warn("Push delivery tick stopped: recording an attempt failed", ex);
                break;
            }
            if (outcome == null) {
                break;
            }
            if (outcome == Outcome.INTERRUPTED) {
                log.warn("Push delivery tick interrupted after {} attempt(s); the rest wait for the next tick", handled);
                break;
            }
            handled++;
            if (outcome == Outcome.TAKEN) {
                taken++;
            } else if (outcome == Outcome.REFUSED) {
                refused++;
            }
        }
        return new Batch(handled, taken, refused);
    }

    private record Batch(int handled, int taken, int refused) {

        /** It was asked, and refused every push or did not answer: it is down, or it does not accept this service. */
        boolean providerTookNothing() {
            return refused > 0 && taken == 0;
        }
    }

    /** What became of one claimed attempt. */
    private enum Outcome {
        /** The provider took the push. */
        TAKEN,
        /** The provider refused it or did not answer. */
        REFUSED,
        /** It ended without a send: too old, switched off, or its token or notification is gone. */
        NOT_SENT,
        /** The interrupt came before the send, and the attempt is untouched. */
        INTERRUPTED
    }

    /**
     * Expires the whole stale backlog in one statement before a batch claims anything. Claimed one at a time,
     * oldest first, a large backlog (delivery switched on after a long pause) would fill every batch, and the fresh
     * pushes queued behind it would grow stale themselves before their turn.
     */
    private void expireStaleBacklog() {
        try {
            Integer expired = transactions.execute(status -> attempts.expirePendingCreatedBefore(
                    clock.instant().minus(maxAge), REASON_EXPIRED, clock.instant()));
            if (expired != null && expired > 0) {
                deliveryExpired.increment(expired);
                log.info("Push delivery expired {} attempt(s) older than {}", expired, maxAge);
            }
        } catch (RuntimeException ex) {
            // The per-attempt age check still holds; the next tick tries the bulk expiry again.
            log.warn("Push delivery could not expire the stale backlog", ex);
        }
    }

    /** Delivers one claimed attempt and records its outcome. */
    private Outcome deliver(NotificationDeliveryAttempt attempt) {
        if (attempt.createdAt() != null && attempt.createdAt().plus(maxAge).isBefore(clock.instant())) {
            // Queued while delivery was off or stalled: a session reminder or "spots near home" hours late misleads.
            expire(attempt);
            return Outcome.NOT_SENT;
        }
        if (!pushAllowed(attempt)) {
            // The user turned the notifications switch off after this push was queued (#666).
            attempt.markSkipped(REASON_NOTIFICATIONS_SWITCH_OFF, clock.instant());
            attempts.save(attempt);
            log.debug("Push attempt {} skipped: notifications switch off", attempt.id());
            return Outcome.NOT_SENT;
        }
        if (attempt.deviceTokenId() == null) {
            fail(attempt, REASON_MISSING_DEVICE_TOKEN);
            return Outcome.NOT_SENT;
        }
        Optional<DeviceToken> token = deviceTokens.findById(attempt.deviceTokenId());
        if (token.isEmpty() || !token.get().active()) {
            fail(attempt, "DEVICE_TOKEN_INACTIVE");
            return Outcome.NOT_SENT;
        }
        Optional<Notification> notification = notifications.findById(attempt.notificationId());
        if (notification.isEmpty()) {
            fail(attempt, REASON_NOTIFICATION_NOT_FOUND);
            return Outcome.NOT_SENT;
        }
        if (notification.get().isOlderThan(maxAge, clock.instant())) {
            // Queued in time, but the limit counts from what the notification tells. An event of the same decision
            // that came later can also have moved it back.
            expire(attempt);
            return Outcome.NOT_SENT;
        }
        if (Thread.currentThread().isInterrupted()) {
            // The interrupt landed during the lookups (#659): a send now would fail at once.
            return Outcome.INTERRUPTED;
        }
        DeviceToken target = token.get();
        Notification n = notification.get();
        PushSendResult result;
        try {
            result = sender.send(new PushMessage(
                    target.token(),
                    target.platform(),
                    n.title(),
                    n.body(),
                    NotificationPushPayloadBuilder.build(n)));
        } catch (RuntimeException ex) {
            log.warn("Push sender threw for attempt {}", attempt.id(), ex);
            fail(attempt, REASON_PROVIDER_ERROR, null);
            return Outcome.REFUSED;
        }
        if (result.delivered()) {
            attempt.markSent(result.providerMessageId(), clock.instant());
            attempts.save(attempt);
            workerSuccess.increment();
            log.debug("Push attempt {} delivered (providerMessageId={})", attempt.id(), result.providerMessageId());
            return Outcome.TAKEN;
        }
        fail(attempt, result.failureReason(), target);
        return Outcome.REFUSED;
    }

    private void expire(NotificationDeliveryAttempt attempt) {
        attempt.markSkipped(REASON_EXPIRED, clock.instant());
        attempts.save(attempt);
        deliveryExpired.increment();
        log.debug("Push attempt {} skipped: older than {}", attempt.id(), maxAge);
    }

    /** The push preference as the attempt is sent; no row means the switch was never turned off. */
    private boolean pushAllowed(NotificationDeliveryAttempt attempt) {
        return preferences.findByUserId(attempt.userId()).map(NotificationPreference::pushEnabled).orElse(true);
    }

    private void fail(NotificationDeliveryAttempt attempt, String reason, DeviceToken deviceToken) {
        if (ExpoPushNotificationSender.FAILURE_INVALID_DEVICE_TOKEN.equals(reason) && deviceToken != null) {
            deviceToken.deactivate(clock.instant());
            deviceTokens.save(deviceToken);
            log.info("Deactivated invalid device token id={}", deviceToken.id());
        }
        // Unknown acceptance must not create another delivery. FAILED + this reason
        // means unresolved outcome, not proof that the provider rejected the message.
        // A token or notification that is gone does not come back, and a message too big is as big at every retry,
        // so retrying those only delays the FAILED state. PROVIDER_REJECTED stays retried: it is mostly
        // MessageRateExceeded, which Expo asks senders to retry with backoff.
        boolean terminal = ExpoPushNotificationSender.FAILURE_OUTCOME_UNKNOWN.equals(reason)
                || REASON_MISSING_DEVICE_TOKEN.equals(reason)
                || REASON_NOTIFICATION_NOT_FOUND.equals(reason)
                || ExpoPushNotificationSender.FAILURE_CONFIGURATION.equals(reason)
                || ExpoPushNotificationSender.FAILURE_MESSAGE_TOO_BIG.equals(reason)
                || ExpoPushNotificationSender.FAILURE_INVALID_DEVICE_TOKEN.equals(reason);
        boolean willRetry = !terminal && attempt.attemptCount() + 1 < maxAttempts;
        attempt.recordFailure(reason, terminal ? 1 : maxAttempts, baseBackoff, clock.instant());
        attempts.save(attempt);
        workerFailure.increment();
        if (willRetry && attempt.status() == DeliveryStatus.PENDING) {
            deliveryRetry.increment();
        }
        log.debug("Push attempt {} failed (reason={}, attemptCount={}, status={}, nextAttemptAt={})",
                attempt.id(), reason, attempt.attemptCount(), attempt.status(), attempt.nextAttemptAt());
    }

    private void fail(NotificationDeliveryAttempt attempt, String reason) {
        fail(attempt, reason, null);
    }
}
