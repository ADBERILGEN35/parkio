package com.parkio.gamification.infrastructure.messaging;

import com.parkio.platform.messaging.ConsumerFailureContract;
import org.springframework.kafka.config.ConcurrentKafkaListenerContainerFactory;
import org.springframework.kafka.core.KafkaTemplate;

/** The failure path of this service's consumers; the tests are in {@link ConsumerFailureContract}. */
class GamificationConsumerFailureTest extends ConsumerFailureContract {

    @Override
    protected ConcurrentKafkaListenerContainerFactory<String, String> containerFactory(
            KafkaTemplate<Object, Object> kafkaTemplate) {
        GamificationKafkaConsumerConfig config = new GamificationKafkaConsumerConfig("localhost:9092", false);
        return config.parkingEventsKafkaListenerContainerFactory(
                config.parkingEventsConsumerFactory(), kafkaTemplate, null);
    }

    @Override
    protected String deadLetterTopic() {
        return GamificationKafkaConsumerConfig.DLT_GAMIFICATION;
    }
}
