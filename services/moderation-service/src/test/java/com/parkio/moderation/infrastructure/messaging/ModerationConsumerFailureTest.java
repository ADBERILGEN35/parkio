package com.parkio.moderation.infrastructure.messaging;

import com.parkio.platform.messaging.ConsumerFailureContract;
import org.springframework.kafka.config.ConcurrentKafkaListenerContainerFactory;
import org.springframework.kafka.core.KafkaTemplate;

/** The failure path of this service's consumers; the tests are in {@link ConsumerFailureContract}. */
class ModerationConsumerFailureTest extends ConsumerFailureContract {

    @Override
    protected ConcurrentKafkaListenerContainerFactory<String, String> containerFactory(
            KafkaTemplate<Object, Object> kafkaTemplate) {
        ModerationKafkaConsumerConfig config = new ModerationKafkaConsumerConfig("localhost:9092", false);
        return config.moderationKafkaListenerContainerFactory(
                config.moderationConsumerFactory(), kafkaTemplate, null);
    }

    @Override
    protected String deadLetterTopic() {
        return ModerationKafkaConsumerConfig.DLT_MODERATION;
    }
}
