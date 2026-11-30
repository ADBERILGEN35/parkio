package com.parkio.notification.infrastructure.client;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.header;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.method;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.requestTo;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withServerError;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withSuccess;

import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import org.springframework.test.web.client.MockRestServiceServer;
import org.springframework.web.client.RestClient;

/**
 * #666, consumer side of the notifications-switch contract: the JSON user-service answers on
 * {@code GET /internal/users/{id}/notification-settings} (pinned by user-service's
 * {@code NotificationSwitchContractTest}) decides whether notification-service pushes.
 */
class UserNotificationSwitchClientTest {

    private static final String BASE_URL = "http://user-service.test";
    private static final String GATEWAY_SECRET = "gateway-secret-for-tests";

    private MockRestServiceServer server;
    private UserNotificationSwitchClient client;

    @BeforeEach
    void setUp() {
        RestClient.Builder builder = RestClient.builder();
        server = MockRestServiceServer.bindTo(builder).build();
        client = new UserNotificationSwitchClient(builder, BASE_URL, GATEWAY_SECRET);
    }

    @Test
    void readsTheSwitchOffFromUserService() {
        UUID user = UUID.randomUUID();
        server.expect(requestTo(BASE_URL + "/internal/users/" + user + "/notification-settings"))
                .andExpect(method(HttpMethod.GET))
                .andExpect(header("X-Gateway-Auth", GATEWAY_SECRET))
                .andRespond(withSuccess("{\"notificationsEnabled\":false}", MediaType.APPLICATION_JSON));

        assertThat(client.notificationsEnabled(user)).isFalse();
        server.verify();
    }

    @Test
    void readsTheSwitchOnFromUserService() {
        UUID user = UUID.randomUUID();
        server.expect(requestTo(BASE_URL + "/internal/users/" + user + "/notification-settings"))
                .andRespond(withSuccess("{\"notificationsEnabled\":true}", MediaType.APPLICATION_JSON));

        assertThat(client.notificationsEnabled(user)).isTrue();
    }

    @Test
    void failsClosedWhenUserServiceCannotAnswer() {
        UUID user = UUID.randomUUID();
        server.expect(requestTo(BASE_URL + "/internal/users/" + user + "/notification-settings"))
                .andRespond(withServerError());

        assertThat(client.notificationsEnabled(user)).isFalse();
    }

    @Test
    void failsClosedOnAnAnswerWithoutTheSwitch() {
        UUID user = UUID.randomUUID();
        server.expect(requestTo(BASE_URL + "/internal/users/" + user + "/notification-settings"))
                .andRespond(withSuccess("{}", MediaType.APPLICATION_JSON));

        assertThat(client.notificationsEnabled(user)).isFalse();
    }
}
