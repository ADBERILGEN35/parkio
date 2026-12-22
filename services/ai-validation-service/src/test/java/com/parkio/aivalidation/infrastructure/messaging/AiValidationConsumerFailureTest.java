package com.parkio.aivalidation.infrastructure.messaging;

import com.parkio.platform.messaging.ConsumerFailureContract;
import org.springframework.kafka.config.ConcurrentKafkaListenerContainerFactory;
import org.springframework.kafka.core.KafkaTemplate;

/** The failure path of this service's consumers; the tests are in {@link ConsumerFailureContract}. */
class AiValidationConsumerFailureTest extends ConsumerFailureContract {

    @Override
    protected ConcurrentKafkaListenerContainerFactory<String, String> containerFactory(
            KafkaTemplate<Object, Object> kafkaTemplate) {
        AiValidationKafkaConsumerConfig config = new AiValidationKafkaConsumerConfig("localhost:9092", false, 1, 180_000);
        return config.mediaEventsKafkaListenerContainerFactory(
                config.mediaEventsConsumerFactory(), kafkaTemplate, null);
    }

    @Override
    protected String deadLetterTopic() {
        return AiValidationKafkaConsumerConfig.DLT_AIVALIDATION;
    }
}
