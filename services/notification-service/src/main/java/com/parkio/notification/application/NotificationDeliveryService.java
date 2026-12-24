package com.parkio.notification.application;

import com.parkio.notification.application.port.DeviceTokenRepository;
import com.parkio.notification.application.port.NotificationDeliveryAttemptRepository;
import com.parkio.notification.application.port.NotificationPreferenceRepository;
import com.parkio.notification.domain.DeviceToken;
import com.parkio.notification.domain.Notification;
import com.parkio.notification.domain.NotificationChannel;
import com.parkio.notification.domain.NotificationDeliveryAttempt;
import com.parkio.notification.domain.NotificationPreference;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Delivery foundation: turns a created in-app {@link Notification} into push delivery
 * attempts (when the user allows PUSH and has active device tokens). The actual send
 * is performed asynchronously by the delivery worker; this use case only enqueues.
 *
 * <p>Behaviour (documented for ai-context/02 tunable semantics):
 * <ul>
 *   <li>The PUSH preference follows the user's notifications switch, which user-service publishes
 *       ({@code NotificationsSwitchChanged}, #666), so it is read from this service's own table and
 *       delivery never waits on user-service. Switch off → no attempt is created for any type.</li>
 *   <li>Explicit PUSH preference disabled → no attempt is created.</li>
 *   <li>PUSH allowed + active device tokens → one {@code PENDING} attempt per token, or a single
 *       {@code SKIPPED} attempt (reason {@code PUSH_DELIVERY_DISABLED}) while the delivery worker is off.</li>
 *   <li>Explicit PUSH preference enabled + no active token → a single {@code SKIPPED}
 *       attempt is recorded (reason {@code NO_ACTIVE_DEVICE_TOKEN}) for auditability.</li>
 *   <li><b>No preference row (privacy-safe default):</b> push is allowed only if the
 *       user has at least one active device token — registering a token is the explicit
 *       opt-in signal (it requires OS-level push permission). No preference and no
 *       token → nothing is recorded.</li>
 *   <li>What the notification tells happened longer ago than the push worker's {@code max-age} (this
 *       service was away, or an operator redrives dead letters) → no attempt is created for any type:
 *       a push hours late misleads, and the notification stands in the list at its own time.</li>
 * </ul>
 * EMAIL delivery is intentionally out of scope (backlog).
 */
@Service
@Transactional
public class NotificationDeliveryService {

    private static final Logger log = LoggerFactory.getLogger(NotificationDeliveryService.class);

    static final String REASON_NO_ACTIVE_DEVICE_TOKEN = "NO_ACTIVE_DEVICE_TOKEN";
    /** Recorded instead of pending attempts while the delivery worker is off, so no backlog builds up. */
    static final String REASON_PUSH_DELIVERY_DISABLED = "PUSH_DELIVERY_DISABLED";

    private final NotificationPreferenceRepository preferences;
    private final DeviceTokenRepository deviceTokens;
    private final NotificationDeliveryAttemptRepository attempts;
    private final Clock clock;
    private final boolean pushDeliveryEnabled;
    private final Duration maxAge;

    public NotificationDeliveryService(NotificationPreferenceRepository preferences,
                                       DeviceTokenRepository deviceTokens,
                                       NotificationDeliveryAttemptRepository attempts,
                                       Clock clock,
                                       @Value("${parkio.notification.delivery.push.enabled:true}")
                                               boolean pushDeliveryEnabled,
                                       @Value("${parkio.notification.delivery.push.max-age:60m}")
                                               Duration maxAge) {
        this.preferences = preferences;
        this.deviceTokens = deviceTokens;
        this.attempts = attempts;
        this.clock = clock;
        this.pushDeliveryEnabled = pushDeliveryEnabled;
        this.maxAge = maxAge;
    }

    /**
     * Enqueues push delivery attempts for a freshly created notification. Idempotent:
     * if attempts already exist for this notification's PUSH channel, nothing is created.
     */
    public List<NotificationDeliveryAttempt> enqueuePushDelivery(Notification notification) {
        UUID userId = notification.userId();
        Instant now = clock.instant();
        if (notification.isOlderThan(maxAge, now)) {
            log.debug("Notification {} is not pushed: it tells of {}, longer ago than {}", notification.id(),
                    notification.createdAt(), maxAge);
            return List.of();
        }
        if (attempts.existsByNotificationIdAndChannel(notification.id(), NotificationChannel.PUSH)) {
            return List.of();
        }
        List<DeviceToken> activeTokens = deviceTokens.findActiveByUserId(userId);
        // Privacy-safe default: without an explicit preference, push is allowed only
        // when the user has registered an active device token (the opt-in signal).
        boolean pushEnabled = preferences.findByUserId(userId)
                .map(NotificationPreference::pushEnabled)
                .orElse(!activeTokens.isEmpty());
        if (!pushEnabled) {
            return List.of();
        }
        if (activeTokens.isEmpty()) {
            return List.of(attempts.save(NotificationDeliveryAttempt.skipped(
                    notification.id(), userId, NotificationChannel.PUSH, REASON_NO_ACTIVE_DEVICE_TOKEN, now)));
        }
        if (!pushDeliveryEnabled) {
            // Nothing would send them; queued, they would all go out at once, however old, when delivery is turned on.
            return List.of(attempts.save(NotificationDeliveryAttempt.skipped(
                    notification.id(), userId, NotificationChannel.PUSH, REASON_PUSH_DELIVERY_DISABLED, now)));
        }
        List<NotificationDeliveryAttempt> created = new ArrayList<>(activeTokens.size());
        for (DeviceToken token : activeTokens) {
            created.add(attempts.save(NotificationDeliveryAttempt.pending(
                    notification.id(), userId, NotificationChannel.PUSH, token.id(), now)));
        }
        return created;
    }
}
