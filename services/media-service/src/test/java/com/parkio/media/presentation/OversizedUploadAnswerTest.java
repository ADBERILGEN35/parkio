package com.parkio.media.presentation;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.media.application.port.MediaStoragePort;
import java.io.ByteArrayOutputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.test.context.bean.override.mockito.MockitoBean;

/**
 * An upload above the container's multipart limit, but within what the edge lets through, gets the
 * 413 FILE_TOO_LARGE answer over a real connection, not a reset. The limits are the production ones
 * (the test application.yml replaces the main file, so they are set here and checked against it).
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, properties = {
        "spring.servlet.multipart.max-file-size=12MB",
        "spring.servlet.multipart.max-request-size=15MB",
        "server.tomcat.max-swallow-size=32MB"})
class OversizedUploadAnswerTest {

    private static final String GATEWAY_SECRET = "test-only-parkio-gateway-internal-secret-0123456789";

    @LocalServerPort
    private int port;

    @MockitoBean
    private MediaStoragePort storage;

    @Test
    void theProductionLimitsAreTheOnesTestedHere() throws Exception {
        String yaml = Files.readString(Path.of("src/main/resources/application.yml"), StandardCharsets.UTF_8);

        assertThat(yaml).contains("max-file-size: 12MB", "max-request-size: 15MB", "max-swallow-size: 32MB");
    }

    @Test
    void aTwentyMegabyteUploadIsAnsweredWith413() throws Exception {
        byte[] content = new byte[20 * 1024 * 1024];
        Arrays.fill(content, (byte) 'a');
        String boundary = "parkio-test-boundary";
        ByteArrayOutputStream body = new ByteArrayOutputStream();
        body.write(("--" + boundary + "\r\nContent-Disposition: form-data; name=\"file\"; filename=\"spot.jpg\"\r\n"
                + "Content-Type: image/jpeg\r\n\r\n").getBytes(StandardCharsets.US_ASCII));
        body.write(content);
        body.write(("\r\n--" + boundary + "--\r\n").getBytes(StandardCharsets.US_ASCII));

        HttpRequest request = HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + "/api/v1/media/upload"))
                .header("Content-Type", "multipart/form-data; boundary=" + boundary)
                .header("X-Gateway-Auth", GATEWAY_SECRET)
                .header("X-User-Id", UUID.randomUUID().toString())
                .header("Idempotency-Key", UUID.randomUUID().toString())
                .POST(HttpRequest.BodyPublishers.ofByteArray(body.toByteArray()))
                .build();

        HttpResponse<String> response = HttpClient.newHttpClient().send(request, HttpResponse.BodyHandlers.ofString());

        assertThat(response.statusCode()).isEqualTo(413);
        assertThat(response.body()).contains("FILE_TOO_LARGE");
    }
}
