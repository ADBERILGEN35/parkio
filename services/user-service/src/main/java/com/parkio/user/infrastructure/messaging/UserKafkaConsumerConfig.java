package com.parkio.user.infrastructure.messaging;

import com.fasterxml.jackson.core.JsonProcessingException;
import java.util.HashMap;
import java.util.Map;
import org.apache.kafka.clients.consumer.ConsumerConfig;
import org.apache.kafka.common.TopicPartition;
import org.apache.kafka.common.serialization.StringDeserializer;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.kafka.config.ConcurrentKafkaListenerContainerFactory;
import org.springframework.kafka.core.ConsumerFactory;
import org.springframework.kafka.core.DefaultKafkaConsumerFactory;
import org.springframework.kafka.core.KafkaTemplate;
import org.springframework.kafka.listener.ConsumerRecordRecoverer;
import org.springframework.kafka.listener.ContainerProperties.AckMode;
import org.springframework.kafka.listener.DeadLetterPublishingRecoverer;
import org.springframework.kafka.listener.DefaultErrorHandler;
import org.springframework.util.backoff.BackOff;
import org.springframework.util.backoff.ExponentialBackOff;

/**
 * Kafka consumer wiring for the events user-service subscribes to. The envelope is read
 * as a raw JSON string (deserialized by the listener), so a {@code StringDeserializer}
 * is used here. Manual ack: the offset is committed only after a successful transaction.
 *
 * <p>Error handling (kafka-transport.md): transient failures are retried with a backoff of
 * about a minute in total; exhausted/poison records are published to {@code parkio.dlt.user}
 * so a single bad message never blocks the partition (see {@link #errorHandler}).
 */
@Configuration
public class UserKafkaConsumerConfig {

    public static final String DLT_USER = "parkio.dlt.user";

    private final String bootstrapServers;
    private final boolean autoStartup;

    public UserKafkaConsumerConfig(
            @Value("${spring.kafka.bootstrap-servers:localhost:29092}") String bootstrapServers,
            @Value("${spring.kafka.listener.auto-startup:true}") boolean autoStartup) {
        this.bootstrapServers = bootstrapServers;
        this.autoStartup = autoStartup;
    }

    @Bean
    ConsumerFactory<String, String> authUserConsumerFactory() {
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
    ConcurrentKafkaListenerContainerFactory<String, String> authUserKafkaListenerContainerFactory(
            ConsumerFactory<String, String> authUserConsumerFactory,
            KafkaTemplate<Object, Object> kafkaTemplate,
            KafkaTraceRecordInterceptor traceInterceptor) {
        ConcurrentKafkaListenerContainerFactory<String, String> factory =
                new ConcurrentKafkaListenerContainerFactory<>();
        factory.setConsumerFactory(authUserConsumerFactory);
        factory.setAutoStartup(autoStartup);
        factory.setRecordInterceptor(traceInterceptor);
        factory.getContainerProperties().setAckMode(AckMode.MANUAL);
        factory.getContainerProperties().setObservationEnabled(true);

        // Partition -1 lets the broker choose.
        DeadLetterPublishingRecoverer recoverer = new DeadLetterPublishingRecoverer(
                kafkaTemplate, (record, ex) -> new TopicPartition(DLT_USER, -1));
        factory.setCommonErrorHandler(errorHandler(recoverer));
        return factory;
    }

    /**
     * A failure that can pass (the database restarting or failing over, the erasure fence busy) is retried
     * for about a minute before the record is dead-lettered, so a short outage does not leave a new account
     * without a profile or a suspension unapplied until someone redrives the topic. A record that can never
     * be processed (unreadable JSON, an invalid value) goes to the dead-letter topic on its first failure.
     */
    static DefaultErrorHandler errorHandler(ConsumerRecordRecoverer recoverer) {
        DefaultErrorHandler handler = new DefaultErrorHandler(recoverer, retryBackOff());
        handler.addNotRetryableExceptions(JsonProcessingException.class, IllegalArgumentException.class);
        return handler;
    }

    /** 1 s, 2 s, 4 s, 8 s, then 15 s apart, until the waits add up to a minute. */
    static BackOff retryBackOff() {
        ExponentialBackOff backOff = new ExponentialBackOff(1_000L, 2.0);
        backOff.setMaxInterval(15_000L);
        backOff.setMaxElapsedTime(60_000L);
        return backOff;
    }
}
