package com.parkio.auth.infrastructure.messaging;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.auth.domain.event.UserRegisteredEvent;
import com.parkio.auth.domain.event.UserSessionsRevokedEvent;
import com.parkio.auth.infrastructure.config.KafkaTopicsConfig;
import org.junit.jupiter.api.Test;

/** Ended sessions travel on the account topic, next to registrations, keyed by the account. */
class AuthOutboxRelaySessionsRevokedRoutingTest {

    @Test
    void endedSessionsGoToTheAuthUserTopic() {
        assertThat(AuthOutboxRelay.topicFor(UserSessionsRevokedEvent.TYPE))
                .isEqualTo(KafkaTopicsConfig.AUTH_USER)
                .isEqualTo(AuthOutboxRelay.topicFor(UserRegisteredEvent.TYPE));
    }
}
