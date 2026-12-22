package com.parkio.notification.presentation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.jayway.jsonpath.JsonPath;
import com.parkio.notification.application.port.NotificationRepository;
import com.parkio.notification.domain.Notification;
import com.parkio.notification.domain.NotificationChannel;
import com.parkio.notification.domain.NotificationStatus;
import com.parkio.notification.domain.NotificationType;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;

/**
 * The older pages of {@code GET /api/v1/notifications/me} (E2E-WC-19): {@code before} and {@code beforeId} name the
 * last notification the caller holds, {@code limit} the page's size. Without them the answer is the one installed
 * clients know: the 50 most recent. Full stack: real filters, controller, exception handler and H2.
 */
@SpringBootTest
@AutoConfigureMockMvc
class NotificationPagingHttpTest {

    /** Microseconds, as PostgreSQL stores them: a cursor that lost them would skip or repeat a notification. */
    private static final Instant NEWEST = Instant.parse("2026-11-30T09:00:00.123456Z");

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private NotificationRepository notifications;

    @Value("${parkio.gateway.internal-secret}")
    private String gatewaySecret;

    @Test
    void withoutParametersTheAnswerIsStillTheFiftyMostRecent() throws Exception {
        UUID caller = UUID.randomUUID();
        List<String> newestFirst = store(caller, 60, 1);

        assertThat(ids(list(caller, Map.of()))).isEqualTo(newestFirst.subList(0, 50));
    }

    @Test
    void theOlderPagesReachEveryNotificationOnceAlsoWhereManyShareOneInstant() throws Exception {
        UUID caller = UUID.randomUUID();
        // Eight at every instant and pages of five: every page ends between two notifications of one instant.
        List<String> stored = store(caller, 64, 8);
        store(UUID.randomUUID(), 20, 8);

        List<String> walked = new ArrayList<>();
        List<Map<String, String>> page = rows(list(caller, Map.of("limit", "5")));
        while (!page.isEmpty()) {
            assertThat(page.size()).isLessThanOrEqualTo(5);
            page.forEach(row -> walked.add(row.get("id")));
            assertThat(walked).doesNotHaveDuplicates();
            page = rows(list(caller, after(page.get(page.size() - 1), 5)));
        }

        assertThat(walked).containsExactlyInAnyOrderElementsOf(stored);
        assertThat(walked).hasSize(64);
    }

    @Test
    void aNotificationThatArrivesBetweenTwoPagesMovesNothing() throws Exception {
        UUID caller = UUID.randomUUID();
        List<String> stored = store(caller, 6, 1);
        List<Map<String, String>> first = rows(list(caller, Map.of("limit", "3")));

        store(caller, NEWEST.plusSeconds(60));

        assertThat(ids(list(caller, after(first.get(2), 3)))).isEqualTo(stored.subList(3, 6));
    }

    /** Retention removes notifications, so the one the cursor names may be gone when its next page is asked for. */
    @Test
    void theCursorIsAPositionNotARow() throws Exception {
        UUID caller = UUID.randomUUID();
        List<String> stored = store(caller, 4, 1);

        Map<String, String> gone = Map.of(
                "createdAt", NEWEST.minusSeconds(90).toString(), "id", UUID.randomUUID().toString());

        assertThat(ids(list(caller, after(gone, 10)))).isEqualTo(stored.subList(2, 4));
    }

    @Test
    void aCursorOfSomeoneElsesNotificationListsOnlyTheCallersOwn() throws Exception {
        UUID caller = UUID.randomUUID();
        UUID someoneElse = UUID.randomUUID();
        List<String> own = store(caller, 5, 1);
        store(someoneElse, 5, 1);
        Map<String, String> theirs = rows(list(someoneElse, Map.of("limit", "2"))).get(1);

        assertThat(ids(list(caller, after(theirs, 50)))).isSubsetOf(own).hasSizeBetween(3, 4);
    }

    @ParameterizedTest(name = "limit={0} answers {1}")
    @CsvSource({"0, 1", "-5, 1", "1, 1", "51, 51", "100, 100", "101, 100", "5000, 100"})
    void thePageSizeIsBounded(String limit, int expected) throws Exception {
        UUID caller = UUID.randomUUID();
        store(caller, 105, 1);

        assertThat(ids(list(caller, Map.of("limit", limit)))).hasSize(expected);
    }

    @Test
    void anOlderNotificationIsMarkedReadAndLeavesTheCount() throws Exception {
        UUID caller = UUID.randomUUID();
        List<String> newestFirst = store(caller, 60, 1);
        Map<String, String> fiftieth = rows(list(caller, Map.of())).get(49);
        String older = ids(list(caller, after(fiftieth, 50))).get(9);
        assertThat(older).isEqualTo(newestFirst.get(59));

        mockMvc.perform(signedIn(caller, patch("/api/v1/notifications/{id}/read", older)))
                .andExpect(status().isOk());

        assertThat(rows(list(caller, after(fiftieth, 50))).get(9)).containsEntry("status", "READ");
        mockMvc.perform(signedIn(caller, get("/api/v1/notifications/me/unread-count")))
                .andExpect(jsonPath("$.count").value(59));
    }

    /** Half a cursor would silently skip or repeat the notifications of its instant. */
    @ParameterizedTest
    @ValueSource(strings = {
            "before=2026-11-30T09:00:00Z",
            "beforeId=0b8f6c3a-0000-4000-8000-000000000001",
            "before=yesterday&beforeId=0b8f6c3a-0000-4000-8000-000000000001",
            "before=2026-11-30T09:00:00Z&beforeId=42",
            "limit=many"})
    void aCursorThatCannotBeReadIsRefused(String query) throws Exception {
        mockMvc.perform(signedIn(UUID.randomUUID(), get("/api/v1/notifications/me?" + query)))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("MALFORMED_REQUEST"));
    }

    /** Times no database column can hold are still positions: after everything, or before it. */
    @Test
    void aCursorFarOutsideAnyNotificationsTimeIsAnsweredLikeTheNearestOne() throws Exception {
        UUID caller = UUID.randomUUID();
        List<String> stored = store(caller, 3, 1);
        String anyId = UUID.randomUUID().toString();

        for (Instant future : List.of(Instant.MAX, Instant.parse("+999999-01-01T00:00:00Z"))) {
            assertThat(ids(list(caller, Map.of("before", future.toString(), "beforeId", anyId))))
                    .containsExactlyElementsOf(stored);
        }
        assertThat(ids(list(caller, Map.of("before", Instant.MIN.toString(), "beforeId", anyId)))).isEmpty();
    }

    @Test
    void withoutAValidCallerIdAnOlderPageIsRefused() throws Exception {
        mockMvc.perform(get("/api/v1/notifications/me")
                        .param("before", NEWEST.toString())
                        .param("beforeId", UUID.randomUUID().toString())
                        .header("X-Gateway-Auth", gatewaySecret))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("MISSING_USER_ID"));
    }

    private ResultActions list(UUID caller, Map<String, String> parameters) throws Exception {
        MockHttpServletRequestBuilder request = signedIn(caller, get("/api/v1/notifications/me"));
        parameters.forEach(request::param);
        return mockMvc.perform(request).andExpect(status().isOk());
    }

    private MockHttpServletRequestBuilder signedIn(UUID caller, MockHttpServletRequestBuilder request) {
        return request.header("X-Gateway-Auth", gatewaySecret).header("X-User-Id", caller.toString());
    }

    /** The parameters for the page after {@code last}, taken from the row as the answer gave it. */
    private static Map<String, String> after(Map<String, String> last, int limit) {
        return Map.of("before", last.get("createdAt"), "beforeId", last.get("id"), "limit", String.valueOf(limit));
    }

    private static List<Map<String, String>> rows(ResultActions answer) throws Exception {
        return JsonPath.read(answer.andReturn().getResponse().getContentAsString(), "$[*]['id','createdAt','status']");
    }

    private static List<String> ids(ResultActions answer) throws Exception {
        return rows(answer).stream().map(row -> row.get("id")).toList();
    }

    /** {@code count} unread notifications, {@code perInstant} of them at each instant, a minute apart. Newest first. */
    private List<String> store(UUID userId, int count, int perInstant) {
        List<Notification> stored = new ArrayList<>();
        for (int index = 0; index < count; index++) {
            stored.add(store(userId, NEWEST.minusSeconds(60L * (index / perInstant))));
        }
        return stored.stream()
                .sorted(Comparator.comparing(Notification::createdAt).reversed())
                .map(notification -> notification.id().toString())
                .toList();
    }

    private Notification store(UUID userId, Instant createdAt) {
        return notifications.save(new Notification(UUID.randomUUID(), userId, NotificationType.SYSTEM,
                NotificationChannel.IN_APP, "Parkio", "Parkio", NotificationStatus.SENT, createdAt, null, null));
    }
}
