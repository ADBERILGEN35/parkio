package com.parkio.user.infrastructure.messaging;

import com.parkio.platform.messaging.ConsumerFailureContract;
import org.springframework.kafka.config.ConcurrentKafkaListenerContainerFactory;
import org.springframework.kafka.core.KafkaTemplate;

/** The failure path of this service's consumers; the tests are in {@link ConsumerFailureContract}. */
class UserConsumerFailureTest extends ConsumerFailureContract {

    @Override
    protected ConcurrentKafkaListenerContainerFactory<String, String> containerFactory(
            KafkaTemplate<Object, Object> kafkaTemplate) {
        UserKafkaConsumerConfig config = new UserKafkaConsumerConfig("localhost:9092", false);
        return config.authUserKafkaListenerContainerFactory(
                config.authUserConsumerFactory(), kafkaTemplate, null);
    }

    @Override
    protected String deadLetterTopic() {
        return UserKafkaConsumerConfig.DLT_USER;
    }
}
