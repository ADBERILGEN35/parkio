package com.parkio.auth.application.port;

import java.util.UUID;
import com.parkio.auth.application.event.UserRestoredEvent;
import com.parkio.auth.application.event.UserSuspendedEvent;
import com.parkio.auth.domain.event.UserErasureRequestedEvent;
import com.parkio.auth.domain.event.UserErasureRestoreReplayRequestedEvent;
import com.parkio.auth.domain.event.UserRegisteredEvent;
import com.parkio.auth.domain.event.UserRegistrationRestartedEvent;
import com.parkio.auth.domain.event.UserSessionsRevokedEvent;

/**
 * Port for appending domain events to the transactional outbox. The
 * implementation must enlist in the caller's transaction so the event is
 * persisted atomically with the state change (ai-context/06).
 */
public interface OutboxEventAppender {

    void append(UserRegisteredEvent event);

    void append(UserRegistrationRestartedEvent event);

    void append(UserSuspendedEvent event);

    void append(UserRestoredEvent event);

    void append(UserErasureRequestedEvent event);

    void append(UserErasureRestoreReplayRequestedEvent event);

    void append(UserSessionsRevokedEvent event);

    /**
     * AUTHINF-11: when an account's erasure completes, the account's stored {@code UserRegistered} events keep
     * no address or name: {@code email} becomes {@code tombstoneEmail} and {@code displayName} null, in the
     * caller's transaction. Its stored {@code UserRegistrationRestarted} events lose their name the same way. Returns how many stored events were rewritten.
     */
    int forgetRegistrationDetails(UUID userId, String tombstoneEmail);
}
