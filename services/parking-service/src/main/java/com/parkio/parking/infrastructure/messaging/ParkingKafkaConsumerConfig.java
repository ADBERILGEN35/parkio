package com.parkio.parking.infrastructure.messaging;

import com.parkio.platform.messaging.ConsumerErrorHandling;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import java.util.HashMap;
import java.util.Map;
import org.apache.kafka.clients.consumer.Consumer;
import org.apache.kafka.clients.consumer.ConsumerConfig;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.apache.kafka.common.TopicPartition;
import org.apache.kafka.common.serialization.StringDeserializer;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.kafka.config.ConcurrentKafkaListenerContainerFactory;
import org.springframework.kafka.core.ConsumerFactory;
import org.springframework.kafka.core.DefaultKafkaConsumerFactory;
import org.springframework.kafka.core.KafkaTemplate;
import org.springframework.kafka.listener.ContainerProperties.AckMode;
import org.springframework.kafka.listener.DeadLetterPublishingRecoverer;
import org.springframework.util.backoff.FixedBackOff;

/** Kafka listener wiring for authoritative moderation actions consumed by parking. */
@Configuration
public class ParkingKafkaConsumerConfig {

    public static final String DLT_PARKING = "parkio.dlt.parking";

    private static final Logger log = LoggerFactory.getLogger(ParkingKafkaConsumerConfig.class);

    private final String bootstrapServers;
    private final boolean autoStartup;

    public ParkingKafkaConsumerConfig(
            @Value("${spring.kafka.bootstrap-servers:localhost:29092}") String bootstrapServers,
            @Value("${spring.kafka.listener.auto-startup:true}") boolean autoStartup) {
        this.bootstrapServers = bootstrapServers;
        this.autoStartup = autoStartup;
    }

    @Bean
    ConsumerFactory<String, String> parkingConsumerFactory() {
        Map<String, Object> props = new HashMap<>();
        props.put(ConsumerConfig.BOOTSTRAP_SERVERS_CONFIG, bootstrapServers);
        props.put(ConsumerConfig.AUTO_OFFSET_RESET_CONFIG, "earliest");
        props.put(ConsumerConfig.REQUEST_TIMEOUT_MS_CONFIG, 10000);
        props.put(ConsumerConfig.DEFAULT_API_TIMEOUT_MS_CONFIG, 10000);
        props.put(ConsumerConfig.MAX_POLL_RECORDS_CONFIG, 100);
        props.put(ConsumerConfig.MAX_POLL_INTERVAL_MS_CONFIG, 300000);
        props.put(ConsumerConfig.SESSION_TIMEOUT_MS_CONFIG, 10000);
        props.put(ConsumerConfig.HEARTBEAT_INTERVAL_MS_CONFIG, 3000);
        props.put(ConsumerConfig.ENABLE_AUTO_COMMIT_CONFIG, false);
        props.put(ConsumerConfig.KEY_DESERIALIZER_CLASS_CONFIG, StringDeserializer.class);
        props.put(ConsumerConfig.VALUE_DESERIALIZER_CLASS_CONFIG, StringDeserializer.class);
        return new DefaultKafkaConsumerFactory<>(props);
    }

    @Bean
    ConcurrentKafkaListenerContainerFactory<String, String> parkingKafkaListenerContainerFactory(
            ConsumerFactory<String, String> parkingConsumerFactory,
            KafkaTemplate<Object, Object> kafkaTemplate,
            KafkaTraceRecordInterceptor traceInterceptor,
            MeterRegistry meterRegistry) {
        ConcurrentKafkaListenerContainerFactory<String, String> factory =
                new ConcurrentKafkaListenerContainerFactory<>();
        factory.setConsumerFactory(parkingConsumerFactory);
        factory.setAutoStartup(autoStartup);
        factory.setRecordInterceptor(traceInterceptor);
        factory.getContainerProperties().setAckMode(AckMode.MANUAL);
        factory.getContainerProperties().setObservationEnabled(true);
        // Count every dead-lettered record before it is published. A moderation verdict that
        // reaches the DLT is a spot left pending, so this counter is the direct signal that
        // the moderation timeout job will shortly have work to do.
        Counter dlqCounter = Counter.builder("parkio.parking.consumer.dlq.count")
                .description("Records dead-lettered from the parking consumers to " + DLT_PARKING)
                .register(meterRegistry);
        DeadLetterPublishingRecoverer recoverer = new DeadLetterPublishingRecoverer(
                kafkaTemplate, (record, ex) -> new TopicPartition(DLT_PARKING, -1)) {
            @Override
            public void accept(ConsumerRecord<?, ?> record, Consumer<?, ?> consumer, Exception exception) {
                dlqCounter.increment();
                log.error("Dead-lettering record from topic={} partition={} offset={} to {}: {}",
                        record.topic(), record.partition(), record.offset(), DLT_PARKING,
                        exception.getMessage());
                super.accept(record, consumer, exception);
            }
        };
        factory.setCommonErrorHandler(
                // CL-N12: longer backoff/retries for transient erasure/handler blips; poison still DLT-bounded.
                ConsumerErrorHandling.errorHandler(recoverer, new FixedBackOff(2000L, 5L)));
        return factory;
    }
}
