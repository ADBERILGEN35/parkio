package com.parkio.aivalidation.infrastructure.web;

import static org.assertj.core.api.Assertions.assertThat;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;

/**
 * The running service refuses a request that did not come through the gateway. It believes the user and the roles in
 * the headers of every other one, so {@link GatewayAuthFilter} has to stand before all of its endpoints.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class GatewayAuthHttpTest {

    private static final String PATH = "/api/v1/ai-validations/media/00000000-0000-4000-8000-000000000013";

    @LocalServerPort private int port;

    @Value("${parkio.gateway.internal-secret}")
    private String secret;

    @Test
    void refusesARequestWithoutTheSecretOfTheGateway() throws Exception {
        HttpResponse<String> answer = send(request());

        assertThat(answer.statusCode()).isEqualTo(401);
        assertThat(answer.body()).contains("GATEWAY_AUTH_REQUIRED");
    }

    @Test
    void refusesARequestWithAnotherSecret() throws Exception {
        HttpResponse<String> answer = send(request().header("X-Gateway-Auth", "wrong-secret"));

        assertThat(answer.statusCode()).isEqualTo(401);
        assertThat(answer.body()).contains("GATEWAY_AUTH_REQUIRED");
    }

    @Test
    void answersARequestOfTheGateway() throws Exception {
        HttpResponse<String> answer = send(request().header("X-Gateway-Auth", secret));

        assertThat(answer.statusCode()).isEqualTo(200);
    }

    private HttpRequest.Builder request() {
        return HttpRequest.newBuilder(URI.create("http://localhost:" + port + PATH))
                .header("X-User-Id", "00000000-0000-4000-8000-000000000012")
                .header("X-User-Roles", "ADMIN");
    }

    private static HttpResponse<String> send(HttpRequest.Builder request) throws Exception {
        try (HttpClient client = HttpClient.newHttpClient()) {
            return client.send(request.build(), HttpResponse.BodyHandlers.ofString());
        }
    }
}
