package com.parkio.auth.infrastructure.messaging;

import com.parkio.platform.messaging.ConsumerFailureContract;
import org.springframework.kafka.config.ConcurrentKafkaListenerContainerFactory;
import org.springframework.kafka.core.KafkaTemplate;

/** The failure path of this service's consumers; the tests are in {@link ConsumerFailureContract}. */
class AuthConsumerFailureTest extends ConsumerFailureContract {

    @Override
    protected ConcurrentKafkaListenerContainerFactory<String, String> containerFactory(
            KafkaTemplate<Object, Object> kafkaTemplate) {
        AuthKafkaConsumerConfig config = new AuthKafkaConsumerConfig("localhost:9092", false);
        return config.authKafkaListenerContainerFactory(
                config.authConsumerFactory(), kafkaTemplate, null);
    }

    @Override
    protected String deadLetterTopic() {
        return AuthKafkaConsumerConfig.DLT_AUTH;
    }

    /** A record that is not JSON cannot become readable, so this service does not try again. */
    @Override
    protected int attemptsForAnUnreadableRecord() {
        return 1;
    }

    /** The events change an account, so any other failure is retried for about two minutes too. */
    @Override
    protected int attemptsForAnyOtherFailure() {
        return 9;
    }
}
