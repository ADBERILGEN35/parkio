package com.parkio.analytics.infrastructure.messaging;

import com.parkio.platform.messaging.ConsumerFailureContract;
import org.springframework.kafka.config.ConcurrentKafkaListenerContainerFactory;
import org.springframework.kafka.core.KafkaTemplate;

/** The failure path of this service's consumers; the tests are in {@link ConsumerFailureContract}. */
class AnalyticsConsumerFailureTest extends ConsumerFailureContract {

    @Override
    protected ConcurrentKafkaListenerContainerFactory<String, String> containerFactory(
            KafkaTemplate<Object, Object> kafkaTemplate) {
        AnalyticsKafkaConsumerConfig config = new AnalyticsKafkaConsumerConfig("localhost:9092", false);
        return config.gamificationScoreKafkaListenerContainerFactory(
                config.gamificationScoreConsumerFactory(), kafkaTemplate, null);
    }

    @Override
    protected String deadLetterTopic() {
        return AnalyticsKafkaConsumerConfig.DLT_ANALYTICS;
    }
}
