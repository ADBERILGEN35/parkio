package com.parkio.moderation.infrastructure.messaging;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.moderation.domain.event.ModerationDecisionReversedEvent;
import com.parkio.moderation.infrastructure.config.KafkaTopicsConfig;
import org.junit.jupiter.api.Test;

/** The reversal of an appealed decision goes out with the other outward moderator actions. */
class ModerationOutboxRelayRoutingTest {

    @Test
    void aReversedDecisionIsPublishedOnTheActionTopic() {
        assertThat(ModerationOutboxRelay.topicFor(ModerationDecisionReversedEvent.TYPE))
                .isEqualTo(KafkaTopicsConfig.MODERATION_ACTION);
    }
}
