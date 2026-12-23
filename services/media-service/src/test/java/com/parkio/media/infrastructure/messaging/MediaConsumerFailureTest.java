package com.parkio.media.infrastructure.messaging;

import com.parkio.platform.messaging.ConsumerFailureContract;
import org.springframework.kafka.config.ConcurrentKafkaListenerContainerFactory;
import org.springframework.kafka.core.KafkaTemplate;

/** The failure path of this service's consumers; the tests are in {@link ConsumerFailureContract}. */
class MediaConsumerFailureTest extends ConsumerFailureContract {

    @Override
    protected ConcurrentKafkaListenerContainerFactory<String, String> containerFactory(
            KafkaTemplate<Object, Object> kafkaTemplate) {
        MediaKafkaConsumerConfig config = new MediaKafkaConsumerConfig("localhost:9092", false);
        return config.mediaKafkaListenerContainerFactory(
                config.mediaConsumerFactory(), kafkaTemplate, null);
    }

    @Override
    protected String deadLetterTopic() {
        return MediaKafkaConsumerConfig.DLT_MEDIA;
    }
}
