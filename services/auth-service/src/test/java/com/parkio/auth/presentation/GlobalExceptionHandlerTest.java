package com.parkio.auth.presentation;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.platform.api.ApiError;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.http.HttpStatusCode;
import org.springframework.http.ResponseEntity;
import org.springframework.web.server.ResponseStatusException;

/**
 * #722: a {@link ResponseStatusException} keeps its own status, and its code comes from that
 * status, as parking-service's {@code codeForStatus} does. Every such error used to get the code
 * FORBIDDEN, so a 429 or a 5xx would have read as "no permission" in both apps.
 */
class GlobalExceptionHandlerTest {

    private final GlobalExceptionHandler handler =
            new GlobalExceptionHandler(Clock.fixed(Instant.parse("2026-11-30T12:00:00Z"), ZoneOffset.UTC));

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

    @Test
    void theCookieOriginChecksStayForbiddenWithTheirReason() {
        ResponseEntity<ApiError> response = handler.handleResponseStatus(new ResponseStatusException(
                HttpStatusCode.valueOf(403), "Origin is not allowed for cookie-backed auth requests."));

        assertThat(response.getStatusCode().value()).isEqualTo(403);
        assertThat(response.getBody()).isNotNull();
        assertThat(response.getBody().code()).isEqualTo("FORBIDDEN");
        assertThat(response.getBody().message()).isEqualTo("Origin is not allowed for cookie-backed auth requests.");
    }
}
