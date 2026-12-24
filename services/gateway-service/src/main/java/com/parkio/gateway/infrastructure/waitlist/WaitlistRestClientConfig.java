package com.parkio.gateway.infrastructure.waitlist;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.Duration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.client.ReactorClientHttpRequestFactory;
import org.springframework.http.converter.json.MappingJackson2HttpMessageConverter;
import org.springframework.web.client.RestClient;

@Configuration
public class WaitlistRestClientConfig {

    /** The limits of auth-service's mail client. Without them a provider that never answers holds its caller. */
    private static final Duration CONNECT_TIMEOUT = Duration.ofSeconds(2);
    private static final Duration READ_TIMEOUT = Duration.ofSeconds(5);

    /**
     * JSON goes through the application's Jackson 2 mapper, like every other HTTP path of the gateway
     * (spring.http.codecs.preferred-json-mapper=jackson2). Spring Framework 7's plain RestClient.builder()
     * would pick Jackson 3 whenever it is on the classpath. As in Spring Boot's own builder, the defaults are
     * registered first (without registerDefaults() the client would lose the String, byte[] and Resource
     * converters) and only the JSON converter is replaced.
     */
    @Bean
    @SuppressWarnings("removal")
    RestClient.Builder waitlistRestClientBuilder(ObjectMapper objectMapper) {
        ReactorClientHttpRequestFactory requestFactory = new ReactorClientHttpRequestFactory();
        requestFactory.setConnectTimeout(CONNECT_TIMEOUT);
        requestFactory.setReadTimeout(READ_TIMEOUT);
        return RestClient.builder()
                .requestFactory(requestFactory)
                .configureMessageConverters(converters -> converters.registerDefaults()
                        .withJsonConverter(new MappingJackson2HttpMessageConverter(objectMapper)));
    }
}
