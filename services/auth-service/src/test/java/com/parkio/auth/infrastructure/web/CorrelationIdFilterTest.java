package com.parkio.auth.infrastructure.web;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.concurrent.atomic.AtomicReference;
import java.util.stream.Stream;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;
import org.slf4j.MDC;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;

/**
 * #726 review: auth-service applies the gateway's correlation-id rule (CorrelationIdWebFilter):
 * 1 to 64 characters of {@code A-Z a-z 0-9 . _ : -}, trimmed. Anything else is replaced with a
 * generated id, so a caller that bypasses the gateway cannot overflow the {@code VARCHAR(64)}
 * audit columns ({@code admin_audit_events.correlation_id} and {@code trace_id}).
 */
class CorrelationIdFilterTest {

    private static final String UUID_PATTERN = "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";

    private final CorrelationIdFilter filter = new CorrelationIdFilter();

    static Stream<Arguments> keptIds() {
        return Stream.of(
                Arguments.of("a UUID", "0f8fad5b-d9cb-469f-a165-70867728950e", "0f8fad5b-d9cb-469f-a165-70867728950e"),
                Arguments.of("every accepted character class", "Az09._:-", "Az09._:-"),
                Arguments.of("exactly 64 characters", "a".repeat(64), "a".repeat(64)),
                Arguments.of("surrounding whitespace, trimmed", "  trace-42\t", "trace-42"));
    }

    @ParameterizedTest(name = "keeps {0}")
    @MethodSource("keptIds")
    void keepsAnIdTheGatewayWouldForward(String description, String supplied, String expected) throws Exception {
        Outcome outcome = run(supplied);

        assertThat(outcome.inRequest()).isEqualTo(expected);
        assertThat(outcome.echoed()).isEqualTo(expected);
    }

    static Stream<Arguments> replacedIds() {
        return Stream.of(
                Arguments.of("65 characters", "a".repeat(65)),
                Arguments.of("the gateway's former 128-character maximum", "a".repeat(128)),
                Arguments.of("CR/LF", "abc\r\nX-Injected: 1"),
                Arguments.of("an inner space", "abc def"),
                Arguments.of("non-ASCII letters", "korelasyon-çıktı"),
                Arguments.of("whitespace only", " \t "),
                Arguments.of("no header at all", null));
    }

    @ParameterizedTest(name = "replaces {0} with a generated id")
    @MethodSource("replacedIds")
    void replacesAnyOtherIdWithAGeneratedOne(String description, String supplied) throws Exception {
        Outcome outcome = run(supplied);

        assertThat(outcome.inRequest()).matches(UUID_PATTERN);
        assertThat(outcome.echoed()).isEqualTo(outcome.inRequest());
    }

    private Outcome run(String supplied) throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest("POST", "/api/v1/admin/users/u/revoke-sessions");
        if (supplied != null) {
            request.addHeader(CorrelationIdFilter.HEADER, supplied);
        }
        MockHttpServletResponse response = new MockHttpServletResponse();
        AtomicReference<String> inRequest = new AtomicReference<>();

        filter.doFilter(request, response, (req, res) -> inRequest.set(MDC.get(CorrelationIdFilter.MDC_KEY)));

        return new Outcome(inRequest.get(), response.getHeader(CorrelationIdFilter.HEADER));
    }

    private record Outcome(String inRequest, String echoed) {
    }
}
