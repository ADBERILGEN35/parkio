package com.parkio.notification.infrastructure.smartreturn;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.method;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.requestTo;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withSuccess;

import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import org.springframework.test.web.client.MockRestServiceServer;
import org.springframework.web.client.RestClient;

/**
 * #787: a return check's claim goes from user-service's candidate back to user-service with the check's
 * completion, as it was given, and is left out when the candidate has none.
 */
class SmartReturnUserClientTest {

    private static final String BASE_URL = "http://user-service.test";
    private static final UUID USER = UUID.fromString("00000000-0000-4000-8000-0000000787a1");
    private static final UUID OTHER_USER = UUID.fromString("00000000-0000-4000-8000-0000000787a2");

    private MockRestServiceServer server;
    private SmartReturnUserClient client;

    @BeforeEach
    void setUp() {
        RestClient.Builder builder = RestClient.builder();
        server = MockRestServiceServer.bindTo(builder).build();
        client = new SmartReturnUserClient(
                builder.baseUrl(BASE_URL).defaultHeader("X-Gateway-Auth", "gateway-test").build());
    }

    @Test
    void readsEachCandidatesClaimAndNoneFromAnOlderUserService() {
        server.expect(requestTo(BASE_URL
                        + "/internal/users/smart-return/due-return-checks?now=2026-12-03T15:15:00.123456789Z&limit=100"))
                .andExpect(method(HttpMethod.POST))
                .andRespond(withSuccess("""
                        [{"userId": "%s", "homeLatitude": 38.4237, "homeLongitude": 27.1428, "homeLabel": "Konak",
                          "radiusMeters": 1000, "expectedReturnAt": "2026-12-03T15:30:00Z", "claimRetried": false,
                          "claimedAt": "2026-12-03T15:15:00.123456Z"},
                         {"userId": "%s", "homeLatitude": 38.4237, "homeLongitude": 27.1428, "homeLabel": "Konak",
                          "radiusMeters": 1000, "expectedReturnAt": "2026-12-03T15:30:00Z", "claimRetried": false}]
                        """.formatted(USER, OTHER_USER), MediaType.APPLICATION_JSON));

        List<SmartReturnUserClient.ReturnCheckCandidate> due =
                client.claimDueReturnChecks(Instant.parse("2026-12-03T15:15:00.123456789Z"), 100);

        server.verify();
        assertThat(due).extracting(SmartReturnUserClient.ReturnCheckCandidate::userId)
                .containsExactly(USER, OTHER_USER);
        assertThat(due).extracting(SmartReturnUserClient.ReturnCheckCandidate::claimedAt)
                .containsExactly(Instant.parse("2026-12-03T15:15:00.123456Z"), null);
    }

    @Test
    void sendsTheClaimBackWithTheCompletion() {
        server.expect(requestTo(BASE_URL + "/internal/users/smart-return/" + USER + "/return-check-completed"
                        + "?claimedAt=2026-12-03T15:15:00.123456Z&notificationSent=true&completedAt=2026-12-03T15:16:30Z"))
                .andExpect(method(HttpMethod.POST))
                .andRespond(withSuccess());

        client.completeReturnCheck(USER, Instant.parse("2026-12-03T15:15:00.123456Z"), true,
                Instant.parse("2026-12-03T15:16:30Z"));

        server.verify();
    }

    @Test
    void sendsNoClaimWhenTheCandidateHasNone() {
        server.expect(requestTo(BASE_URL + "/internal/users/smart-return/" + USER + "/return-check-completed"
                        + "?notificationSent=false&completedAt=2026-12-03T15:16:30Z"))
                .andExpect(method(HttpMethod.POST))
                .andRespond(withSuccess());

        client.completeReturnCheck(USER, null, false, Instant.parse("2026-12-03T15:16:30Z"));

        server.verify();
    }
}
