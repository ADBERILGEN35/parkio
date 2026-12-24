package com.parkio.notification.infrastructure.smartreturn;

import static org.mockito.Mockito.mock;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.requestTo;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withSuccess;

import com.parkio.notification.application.NotificationApplicationService;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.stream.Collectors;
import java.util.stream.IntStream;
import org.junit.jupiter.api.Test;
import org.springframework.http.MediaType;
import org.springframework.test.web.client.MockRestServiceServer;
import org.springframework.web.client.RestClient;

/**
 * What the claims of the morning prompt ask user-service for (DB-14): within a run each goes on behind the last user of
 * the one before, so that the database does not pass over everyone claimed already. A run begins at the front, where
 * users who became due since the last run can stand.
 */
class SmartReturnPromptCursorTest {

    private static final String BASE_URL = "http://user-service.test";
    private static final String CLAIM =
            BASE_URL + "/internal/users/smart-return/due-prompts?promptDate=2026-06-06&limit=2";

    private final RestClient.Builder builder = RestClient.builder();
    private final MockRestServiceServer server = MockRestServiceServer.bindTo(builder).build();
    private final SmartReturnScheduler scheduler = new SmartReturnScheduler(
            new SmartReturnUserClient(builder.baseUrl(BASE_URL).build()), mock(SmartReturnParkingClient.class),
            mock(NotificationApplicationService.class),
            Clock.fixed(Instant.parse("2026-06-06T08:00:00Z"), ZoneOffset.UTC), new SimpleMeterRegistry(),
            true, true, "UTC", 2, 10, Duration.ofSeconds(60), "0 */5 8-10 * * *", Duration.ofMinutes(60));

    @Test
    void eachClaimOfARunGoesOnBehindTheLastUserOfTheOneBefore() {
        expect(CLAIM, 11, 12);
        expect(CLAIM + "&after=" + user(12), 13, 14);
        expect(CLAIM + "&after=" + user(14), 15);
        expect(CLAIM);

        scheduler.sendMorningPrompts();
        scheduler.sendMorningPrompts();

        server.verify();
    }

    private void expect(String request, int... answer) {
        server.expect(requestTo(request)).andRespond(withSuccess(IntStream.of(answer)
                .mapToObj(n -> "{\"userId\": \"" + user(n) + "\"}")
                .collect(Collectors.joining(",", "[", "]")), MediaType.APPLICATION_JSON));
    }

    private static String user(int n) {
        return "00000000-0000-4000-8000-0000000000" + n;
    }
}
