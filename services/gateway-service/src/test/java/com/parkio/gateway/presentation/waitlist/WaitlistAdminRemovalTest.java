package com.parkio.gateway.presentation.waitlist;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.parkio.gateway.application.waitlist.WaitlistEmailSender;
import com.parkio.gateway.application.waitlist.WaitlistRateLimiter;
import com.parkio.gateway.infrastructure.client.SessionEpochClient;
import com.parkio.gateway.infrastructure.client.UserStatusClient;
import com.parkio.gateway.infrastructure.client.UserStatusLookup;
import com.parkio.gateway.infrastructure.security.AuthenticatedUser;
import com.parkio.gateway.infrastructure.security.JwtTokenValidator;
import com.parkio.gateway.shared.GatewayHeaders;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.boot.webtestclient.autoconfigure.AutoConfigureWebTestClient;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.reactive.server.WebTestClient;
import reactor.core.publisher.Mono;

/**
 * An administrator finds an entry of the waiting list by its address and takes it off (PG-20), through the
 * real filter chain, controller, service and tables: the same effect as the person's own link, an audit row
 * that does not hold the address, and the address in no URL and no log line.
 */
@SpringBootTest
@AutoConfigureWebTestClient
@ActiveProfiles("test")
@ExtendWith(OutputCaptureExtension.class)
class WaitlistAdminRemovalTest {

    private static final String SEARCH = "/api/v1/waitlist/admin/search";
    private static final String ADDRESS = "removal.person@parkio.dev";
    private static final UUID ADMIN_ID = UUID.fromString("0a1b2c3d-1111-4222-8333-444455556666");

    @Autowired
    private WebTestClient webTestClient;

    @Autowired
    private JdbcTemplate jdbcTemplate;

    @MockitoBean
    private WaitlistRateLimiter rateLimiter;

    @MockitoBean
    private WaitlistEmailSender emailSender;

    @MockitoBean
    private JwtTokenValidator tokenValidator;

    @MockitoBean
    private SessionEpochClient sessionEpochClient;

    @MockitoBean
    private UserStatusClient userStatusClient;

    private final AtomicReference<String> lastWithdrawToken = new AtomicReference<>();

    @BeforeEach
    void setUp() {
        when(rateLimiter.check(anyString(), anyString())).thenReturn(Mono.empty());
        when(rateLimiter.checkTokenAttempt(anyString())).thenReturn(Mono.empty());
        when(sessionEpochClient.fetchCurrentEpoch(anyString())).thenReturn(Mono.just(0L));
        when(userStatusClient.fetchStatus(anyString())).thenReturn(Mono.just(UserStatusLookup.found("ACTIVE")));
        when(tokenValidator.validate("expired-token"))
                .thenReturn(Mono.error(new IllegalArgumentException("expired")));
        for (String role : List.of("USER", "MODERATOR", "ADMIN", "SUPER_ADMIN")) {
            when(tokenValidator.validate(role)).thenReturn(Mono.just(new AuthenticatedUser(
                    ADMIN_ID.toString(), "staff@parkio.test", List.of(role), "ACTIVE", 0L)));
        }
        doAnswer(invocation -> {
            lastWithdrawToken.set(invocation.getArgument(2));
            return null;
        }).when(emailSender).sendConfirmation(anyString(), anyString(), any(), anyString());
        lastWithdrawToken.set(null);
        jdbcTemplate.update("DELETE FROM waitlist_interest");
        jdbcTemplate.update("DELETE FROM waitlist_admin_actions");
    }

    @Test
    void anAdminFindsAnEntryByItsAddressWhateverItsLetterCase() {
        register(ADDRESS);

        for (String role : List.of("ADMIN", "SUPER_ADMIN")) {
            search(role, "Removal.Person@PARKIO.dev")
                    .expectStatus().isOk()
                    .expectHeader().valueEquals(HttpHeaders.CACHE_CONTROL, "no-store")
                    .expectBody()
                    .jsonPath("$.entry.id").isEqualTo(idOf(ADDRESS).toString())
                    .jsonPath("$.entry.email").isEqualTo(ADDRESS)
                    .jsonPath("$.entry.fullName").isEqualTo("Removal Person")
                    .jsonPath("$.entry.status").isEqualTo("PENDING")
                    .jsonPath("$.entry.emailHash").doesNotExist()
                    .jsonPath("$.entry.withdrawTokenHash").doesNotExist();
        }
    }

    @Test
    void anAddressThatIsNotOnTheListHasNoEntry() {
        register(ADDRESS);

        search("ADMIN", "someone.else@parkio.dev")
                .expectStatus().isOk()
                .expectBody()
                .jsonPath("$.entry").isEmpty();
    }

    @Test
    void takingAnEntryOffHasTheEffectOfThePersonsOwnLink() {
        register("own.link@parkio.dev");
        jdbcTemplate.update("UPDATE waitlist_interest SET status = 'CONFIRMED', confirmed_at = created_at");
        UUID byLink = idOf("own.link@parkio.dev");
        post("/api/v1/waitlist/withdraw", null, "{\"token\":\"" + lastWithdrawToken.get() + "\"}")
                .expectStatus().isAccepted();
        register(ADDRESS);
        jdbcTemplate.update("UPDATE waitlist_interest SET status = 'CONFIRMED', confirmed_at = created_at WHERE id = ?",
                idOf(ADDRESS));
        UUID byAdmin = idOf(ADDRESS);

        withdraw("ADMIN", byAdmin)
                .expectStatus().isOk()
                .expectHeader().valueEquals(HttpHeaders.CACHE_CONTROL, "no-store")
                .expectBody().jsonPath("$.status").isEqualTo("withdrawn");

        assertThat(comparable(byAdmin)).isEqualTo(comparable(byLink));
        assertThat(comparable(byAdmin))
                .containsEntry("status", "WITHDRAWN")
                .containsEntry("full_name", null)
                .containsEntry("email", "withdrawn-<id>@invalid.local")
                .containsEntry("email_hash", "withdrawn-<id>")
                .containsEntry("verification_token_hash", null);
        webTestClient.get().uri("/api/v1/waitlist/admin/summary")
                .header(HttpHeaders.AUTHORIZATION, "Bearer ADMIN")
                .exchange()
                .expectBody()
                .jsonPath("$.withdrawn").isEqualTo(2)
                .jsonPath("$.confirmed").isEqualTo(0);
        search("ADMIN", ADDRESS).expectBody().jsonPath("$.entry").isEmpty();
    }

    @Test
    void takingAnEntryOffLeavesAnAuditRowWithoutTheAddress() {
        register(ADDRESS);
        UUID id = idOf(ADDRESS);
        Instant before = Instant.now().minusSeconds(1);

        webTestClient.post().uri("/api/v1/waitlist/admin/" + id + "/withdraw")
                .header(HttpHeaders.AUTHORIZATION, "Bearer SUPER_ADMIN")
                .header(GatewayHeaders.CORRELATION_ID, "corr-removal")
                // Whoever a client says it is, the row names the signed-in administrator.
                .header(GatewayHeaders.USER_ID, UUID.randomUUID().toString())
                .exchange()
                .expectStatus().isOk();

        List<Map<String, Object>> rows = auditRows();
        assertThat(rows).hasSize(1);
        Map<String, Object> row = rows.getFirst();
        assertThat(row.get("action")).isEqualTo("ENTRY_WITHDRAWN");
        assertThat(row.get("actor_user_id")).isEqualTo(ADMIN_ID);
        assertThat(row.get("interest_id")).isEqualTo(id);
        assertThat(row.get("correlation_id")).isEqualTo("corr-removal");
        assertThat(jdbcTemplate.queryForObject("SELECT occurred_at FROM waitlist_admin_actions", Instant.class))
                .isAfter(before);
        assertThat(row.values().toString()).doesNotContainIgnoringCase("removal.person");
    }

    @Test
    void takingItOffASecondTimeSaysSoAndLeavesNoSecondRow() {
        register(ADDRESS);
        UUID id = idOf(ADDRESS);
        withdraw("ADMIN", id).expectStatus().isOk();
        Object withdrawnAt = row(id).get("withdrawn_at");

        withdraw("SUPER_ADMIN", id)
                .expectStatus().isEqualTo(409)
                .expectBody()
                .jsonPath("$.code").isEqualTo("WAITLIST_ENTRY_ALREADY_WITHDRAWN")
                .jsonPath("$.traceId").isNotEmpty();

        assertThat(auditRows()).hasSize(1);
        assertThat(row(id).get("withdrawn_at")).isEqualTo(withdrawnAt);
    }

    @Test
    void anUnknownEntryIsNotFoundAndLeavesNoRow() {
        withdraw("ADMIN", UUID.randomUUID())
                .expectStatus().isNotFound()
                .expectBody().jsonPath("$.code").isEqualTo("WAITLIST_ENTRY_NOT_FOUND");
        post("/api/v1/waitlist/admin/not-an-id/withdraw", "ADMIN", "{}")
                .expectStatus().isBadRequest()
                .expectBody().jsonPath("$.code").isEqualTo("BAD_REQUEST");

        assertThat(auditRows()).isEmpty();
    }

    @Test
    void onlyAdministratorsMayLookUpOrTakeOffAnEntry() {
        register(ADDRESS);
        UUID id = idOf(ADDRESS);
        Map<String, Object> before = row(id);

        for (String role : List.of("USER", "MODERATOR")) {
            search(role, ADDRESS).expectStatus().isForbidden()
                    .expectBody().jsonPath("$.entry").doesNotExist();
            withdraw(role, id).expectStatus().isForbidden();
        }
        for (String token : new String[] {null, "expired-token"}) {
            search(token, ADDRESS).expectStatus().isUnauthorized();
            withdraw(token, id).expectStatus().isUnauthorized();
        }
        webTestClient.post().uri("/api/v1/waitlist/admin/" + id + "/withdraw")
                .header(GatewayHeaders.USER_ID, ADMIN_ID.toString())
                .header(GatewayHeaders.USER_ROLES, "SUPER_ADMIN")
                .exchange()
                .expectStatus().isUnauthorized();

        assertThat(row(id)).isEqualTo(before);
        assertThat(auditRows()).isEmpty();
    }

    @Test
    void theEntryStaysWhenTheAuditRowCannotBeWritten() {
        register(ADDRESS);
        UUID id = idOf(ADDRESS);
        Map<String, Object> before = row(id);
        jdbcTemplate.execute("ALTER TABLE waitlist_admin_actions RENAME TO waitlist_admin_actions_away");
        try {
            withdraw("ADMIN", id).expectStatus().is5xxServerError();
        } finally {
            jdbcTemplate.execute("ALTER TABLE waitlist_admin_actions_away RENAME TO waitlist_admin_actions");
        }

        assertThat(row(id)).isEqualTo(before);
        withdraw("ADMIN", id).expectStatus().isOk();
        assertThat(auditRows()).hasSize(1);
    }

    @Test
    void noMailGoesOutAndThePersonsOwnLinkAndANewRegistrationStillWork() {
        register(ADDRESS);
        String ownLink = lastWithdrawToken.get();
        clearInvocations(emailSender);

        withdraw("ADMIN", idOf(ADDRESS)).expectStatus().isOk();
        post("/api/v1/waitlist/withdraw", null, "{\"token\":\"" + ownLink + "\"}")
                .expectStatus().isAccepted()
                .expectBody().jsonPath("$.status").isEqualTo("withdrawn");

        verifyNoInteractions(emailSender);
        register(ADDRESS);
        assertThat(row(idOf(ADDRESS)).get("status")).isEqualTo("PENDING");
    }

    @Test
    void theAddressIsInNoLogLineWhateverTheAnswer(CapturedOutput output) {
        register(ADDRESS);
        UUID id = idOf(ADDRESS);
        int from = output.getAll().length();

        search("ADMIN", ADDRESS).expectStatus().isOk();
        search("ADMIN", "missing.removal.person@parkio.dev").expectStatus().isOk();
        search("ADMIN", "removal.person@@parkio.dev").expectStatus().isBadRequest()
                .expectBody().jsonPath("$.code").isEqualTo("VALIDATION_ERROR");
        post(SEARCH, "ADMIN", "{\"email\":\"removal.person@parkio.dev\"")
                .expectStatus().isBadRequest()
                .expectBody().jsonPath("$.code").isEqualTo("BAD_REQUEST");
        post(SEARCH, "ADMIN", "{\"email\":{\"removal.person@parkio.dev\":1}}").expectStatus().isBadRequest();
        search("MODERATOR", ADDRESS).expectStatus().isForbidden();
        withdraw("ADMIN", id).expectStatus().isOk();
        withdraw("ADMIN", id).expectStatus().isEqualTo(409);

        String written = output.getAll().substring(from);
        assertThat(written).doesNotContainIgnoringCase("removal.person").doesNotContainIgnoringCase("Removal Person");
        // Who looked and what came of it: one line for each lookup, one for the removal.
        assertThat(written.lines().filter(line -> line.contains("Waitlist lookup by address")).toList())
                .hasSize(2)
                .allSatisfy(line -> assertThat(line).contains("actorUserId=" + ADMIN_ID))
                .satisfiesExactly(
                        line -> assertThat(line).contains("rows=1"),
                        line -> assertThat(line).contains("rows=0"));
        assertThat(written.lines().filter(line -> line.contains("Waitlist entry taken off the list")).toList())
                .singleElement()
                .satisfies(line -> assertThat(line).contains("actorUserId=" + ADMIN_ID).contains("entryId=" + id));
    }

    /** What the row holds, with the parts that differ between any two rows replaced by their name. */
    private Map<String, Object> comparable(UUID id) {
        Map<String, Object> row = new TreeMap<>(row(id));
        String bareId = id.toString().replace("-", "");
        row.replaceAll((column, value) -> value instanceof String text ? text.replace(bareId, "<id>") : value);
        for (String perRow : List.of("id", "withdraw_token_hash", "consent_timestamp", "client_consent_timestamp",
                "verification_sent_at", "verification_claimed_at", "created_at", "confirmed_at", "withdrawn_at")) {
            assertThat(row).containsKey(perRow);
            row.computeIfPresent(perRow, (column, value) -> "<" + column + ">");
        }
        return row;
    }

    private Map<String, Object> row(UUID id) {
        return jdbcTemplate.queryForMap("SELECT * FROM waitlist_interest WHERE id = ?", id);
    }

    private List<Map<String, Object>> auditRows() {
        return jdbcTemplate.queryForList("SELECT * FROM waitlist_admin_actions");
    }

    private UUID idOf(String email) {
        return jdbcTemplate.queryForObject("SELECT id FROM waitlist_interest WHERE email = ?", UUID.class, email);
    }

    private void register(String email) {
        post("/api/v1/waitlist", null, """
                {
                  "email": "%s",
                  "fullName": "Removal Person",
                  "consentTimestamp": "%s",
                  "consent": true,
                  "consentTextVersion": "waitlist-consent-v1",
                  "source": "parkio.dev-landing",
                  "locale": "en"
                }
                """.formatted(email, Instant.now().minusSeconds(5)))
                .expectStatus().isAccepted();
    }

    private WebTestClient.ResponseSpec search(String token, String email) {
        return post(SEARCH, token, "{\"email\":\"" + email + "\"}");
    }

    private WebTestClient.ResponseSpec withdraw(String token, UUID id) {
        WebTestClient.RequestBodySpec request =
                webTestClient.post().uri("/api/v1/waitlist/admin/" + id + "/withdraw");
        if (token != null) {
            request.header(HttpHeaders.AUTHORIZATION, "Bearer " + token);
        }
        return request.exchange();
    }

    private WebTestClient.ResponseSpec post(String path, String token, String body) {
        WebTestClient.RequestBodySpec request = webTestClient.post().uri(path);
        if (token != null) {
            request.header(HttpHeaders.AUTHORIZATION, "Bearer " + token);
        }
        return request.contentType(MediaType.APPLICATION_JSON).bodyValue(body).exchange();
    }
}
