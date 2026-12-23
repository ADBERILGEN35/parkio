package com.parkio.parking.infrastructure.messaging;

import com.parkio.platform.messaging.ConsumerFailureContract;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.springframework.kafka.config.ConcurrentKafkaListenerContainerFactory;
import org.springframework.kafka.core.KafkaTemplate;

/** The failure path of this service's consumers; the tests are in {@link ConsumerFailureContract}. */
class ParkingConsumerFailureTest extends ConsumerFailureContract {

    @Override
    protected ConcurrentKafkaListenerContainerFactory<String, String> containerFactory(
            KafkaTemplate<Object, Object> kafkaTemplate) {
        ParkingKafkaConsumerConfig config = new ParkingKafkaConsumerConfig("localhost:9092", false);
        return config.parkingKafkaListenerContainerFactory(
                config.parkingConsumerFactory(), kafkaTemplate, null, new SimpleMeterRegistry());
    }

    @Override
    protected String deadLetterTopic() {
        return ParkingKafkaConsumerConfig.DLT_PARKING;
    }

    /** Ten seconds of attempts for every failure other than the database's (CL-N12). */
    @Override
    protected int attemptsForAnUnreadableRecord() {
        return 6;
    }

    @Override
    protected int attemptsForAnyOtherFailure() {
        return 6;
    }
}
