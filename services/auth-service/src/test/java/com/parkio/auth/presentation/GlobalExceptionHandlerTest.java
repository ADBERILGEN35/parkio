package com.parkio.auth.presentation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.parkio.auth.domain.exception.RateLimitedException;
import com.parkio.platform.api.ApiError;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpStatusCode;
import org.springframework.http.ResponseEntity;
import org.springframework.orm.ObjectOptimisticLockingFailureException;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.bind.annotation.CookieValue;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

class GlobalExceptionHandlerTest {

    private final GlobalExceptionHandler handler =
            new GlobalExceptionHandler(Clock.fixed(Instant.parse("2026-11-30T12:00:00Z"), ZoneOffset.UTC));

    private final MockMvc probe = MockMvcBuilders.standaloneSetup(new Probe()).setControllerAdvice(handler).build();

    /**
     * #722: a {@link ResponseStatusException} keeps its own status, and its code comes from that
     * status, as parking-service's {@code codeForStatus} does. Every such error used to get the code
     * FORBIDDEN, so a 429 or a 5xx would have read as "no permission" in both apps.
     */
    @ParameterizedTest(name = "{0} keeps its status and gets the code {1}")
    @CsvSource({
            "400, BAD_REQUEST",
            "401, UNAUTHORIZED",
            "403, FORBIDDEN",
            "404, NOT_FOUND",
            "405, METHOD_NOT_ALLOWED",
            "409, CONFLICT",
            "418, REQUEST_REJECTED",
            "429, RATE_LIMITED",
            "500, INTERNAL_ERROR",
            "503, INTERNAL_ERROR",
    })
    void aResponseStatusErrorKeepsItsStatusAndGetsItsOwnCode(int status, String code) {
        ResponseEntity<ApiError> response =
                handler.handleResponseStatus(new ResponseStatusException(HttpStatusCode.valueOf(status)));

        assertThat(response.getStatusCode().value()).isEqualTo(status);
        assertThat(response.getBody()).isNotNull();
        assertThat(response.getBody().code()).isEqualTo(code);
        assertThat(response.getBody().message()).isNotBlank();
    }

    /** Whole seconds, rounded up, so a client that waits exactly that long is not refused again. */
    @Test
    void anActionOnCooldownIsAnswered429WithTheWait() {
        ResponseEntity<ApiError> response = handler.handleRateLimited(
                new RateLimitedException("Verification resend is on cooldown.", Duration.ofMillis(41_200)));

        assertThat(response.getStatusCode().value()).isEqualTo(429);
        assertThat(response.getHeaders().getFirst("Retry-After")).isEqualTo("42");
        assertThat(response.getBody()).isNotNull();
        assertThat(response.getBody().code()).isEqualTo("RATE_LIMITED");
        assertThat(response.getBody().message()).isEqualTo("Verification resend is on cooldown.");
    }

    @Test
    void theCookieOriginChecksStayForbiddenWithTheirReason() {
        ResponseEntity<ApiError> response = handler.handleResponseStatus(new ResponseStatusException(
                HttpStatusCode.valueOf(403), "Origin is not allowed for cookie-backed auth requests."));

        assertThat(response.getStatusCode().value()).isEqualTo(403);
        assertThat(response.getBody()).isNotNull();
        assertThat(response.getBody().code()).isEqualTo("FORBIDDEN");
        assertThat(response.getBody().message()).isEqualTo("Origin is not allowed for cookie-backed auth requests.");
    }

    /**
     * No endpoint requires a header or a cookie today. One that does answers their absence as the caller's
     * mistake, like a missing parameter, and not as a server fault.
     */
    @ParameterizedTest(name = "{0} without its required value is a malformed request")
    @ValueSource(strings = {"/probe/header", "/probe/cookie"})
    void aRequiredHeaderOrCookieThatWasNotSentIsAMalformedRequest(String path) throws Exception {
        probe.perform(get(path))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("MALFORMED_REQUEST"));
    }

    /**
     * Another request changed the same record first (a verification link opened twice, two admins on one
     * account): a conflict, not "your session has expired". The refresh endpoint answers its own lost race.
     */
    @Test
    void aLostConcurrentUpdateIsAConflict() {
        ResponseEntity<ApiError> response = handler.handleOptimisticLock(
                new ObjectOptimisticLockingFailureException(Object.class, "synthetic-id"));

        assertThat(response.getStatusCode().value()).isEqualTo(409);
        assertThat(response.getBody()).isNotNull();
        assertThat(response.getBody().code()).isEqualTo("CONFLICT");
    }

    /** The database's message quotes the duplicate value; the log names only the constraint and the state. */
    @Test
    @ExtendWith(OutputCaptureExtension.class)
    void aDataIntegrityViolationIsLoggedWithoutTheValuesItQuotes(CapturedOutput output) {
        String quoted = "Key (token_hash)=(aaaabbbbccccdddd) already exists.";
        java.sql.SQLException sql = new java.sql.SQLException("ERROR: duplicate key value. Detail: " + quoted, "23505");
        DataIntegrityViolationException ex = new DataIntegrityViolationException("could not execute statement",
                new org.hibernate.exception.ConstraintViolationException(
                        "could not execute statement", sql, "uq_refresh_tokens_token_hash"));

        ResponseEntity<ApiError> response = handler.handleDataIntegrity(ex);

        assertThat(response.getStatusCode().value()).isEqualTo(409);
        assertThat(output.getAll()).contains("uq_refresh_tokens_token_hash", "23505")
                .doesNotContain("aaaabbbbccccdddd").doesNotContain("Detail");
    }

    @RestController
    static class Probe {

        @GetMapping("/probe/header")
        String header(@RequestHeader("X-Probe") String value) {
            return value;
        }

        @GetMapping("/probe/cookie")
        String cookie(@CookieValue("probe") String value) {
            return value;
        }
    }
}
