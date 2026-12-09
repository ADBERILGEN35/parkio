package com.parkio.media.infrastructure.config;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.time.Duration;
import org.junit.jupiter.api.Test;
import org.springframework.boot.context.properties.bind.Bindable;
import org.springframework.boot.context.properties.bind.Binder;
import org.springframework.boot.env.YamlPropertySourceLoader;
import org.springframework.core.env.StandardEnvironment;
import org.springframework.core.io.FileSystemResource;

/**
 * The shipped wait for an upload slot is long enough to ride out a short queue, and the wait plus
 * the slowest upload still ends inside the gateway's response timeout on the media route, so a
 * queued upload ends as an answer from media-service, not as a gateway timeout.
 */
class UploadWaitBudgetTest {

    /** The gateway's response timeout on {@code /api/v1/media/**} (gateway-service application.yml). */
    private static final Duration GATEWAY_MEDIA_RESPONSE_TIMEOUT = Duration.ofSeconds(120);

    @Test
    void theShippedWaitForASlotRidesOutAQueueAndEndsInsideTheGatewayTimeout() throws IOException {
        Binder shipped = shippedConfiguration();
        Duration maxWait = duration(shipped, "parkio.media.upload.max-wait");
        // Scan (connect and read), then the photo and its small copy, each one storage call.
        Duration slowestUpload = duration(shipped, "parkio.media.scanner.connect-timeout")
                .plus(duration(shipped, "parkio.media.scanner.read-timeout"))
                .plus(duration(shipped, "parkio.media.storage.call-timeout").multipliedBy(2));

        assertThat(maxWait).isBetween(Duration.ofSeconds(15), Duration.ofSeconds(20));
        assertThat(maxWait.plus(slowestUpload)).isLessThan(GATEWAY_MEDIA_RESPONSE_TIMEOUT);
        assertThat(new MediaProperties.Upload().getMaxWait()).isEqualTo(maxWait);
    }

    private static Duration duration(Binder binder, String name) {
        return binder.bind(name, Bindable.of(Duration.class))
                .orElseThrow(() -> new IllegalStateException(name + " is not set"));
    }

    private static Binder shippedConfiguration() throws IOException {
        StandardEnvironment environment = new StandardEnvironment();
        new YamlPropertySourceLoader()
                .load("main-application", new FileSystemResource("src/main/resources/application.yml"))
                .forEach(source -> environment.getPropertySources().addLast(source));
        return Binder.get(environment);
    }
}
