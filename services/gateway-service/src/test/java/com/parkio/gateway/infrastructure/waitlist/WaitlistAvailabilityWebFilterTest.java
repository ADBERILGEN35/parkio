package com.parkio.gateway.infrastructure.waitlist;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.gateway.infrastructure.web.GatewayErrorResponseWriter;
import java.sql.SQLException;
import java.time.Clock;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.CannotGetJdbcConnectionException;
import org.springframework.mock.http.server.reactive.MockServerHttpRequest;
import org.springframework.mock.web.server.MockServerWebExchange;
import org.springframework.transaction.CannotCreateTransactionException;
import org.springframework.transaction.TransactionSystemException;
import org.springframework.web.server.WebFilterChain;
import reactor.core.publisher.Mono;
import reactor.test.StepVerifier;

class WaitlistAvailabilityWebFilterTest {

    private static final WebFilterChain CREATED = exchange -> {
        exchange.getResponse().setStatusCode(HttpStatus.CREATED);
        return Mono.empty();
    };

    private final WaitlistAvailability waitlist = mock();
    private final WaitlistAvailabilityWebFilter filter = new WaitlistAvailabilityWebFilter(waitlist,
            new GatewayErrorResponseWriter(new ObjectMapper().findAndRegisterModules(), Clock.systemUTC()));

    @BeforeEach
    void theWaitlistIsOpen() {
        when(waitlist.isAvailable()).thenReturn(true);
    }

    @ParameterizedTest
    @ValueSource(strings = {
        "/api/v1/waitlist", "/api/v1/waitlist/confirm", "/api/v1/waitlist/export", "/api/v1/waitlist/admin/summary"})
    void everyAddressOfTheWaitlistIsClosedWithIt(String path) {
        when(waitlist.isAvailable()).thenReturn(false);

        assertThat(answer(path, CREATED)).isEqualTo(HttpStatus.SERVICE_UNAVAILABLE);
        when(waitlist.isAvailable()).thenReturn(true);
        assertThat(answer(path, CREATED)).isEqualTo(HttpStatus.CREATED);
    }

    @ParameterizedTest
    @ValueSource(strings = {"/api/v1/waitlisted", "/api/v1/auth/login", "/actuator/health/readiness"})
    void noOtherAddressIsClosedWithIt(String path) {
        when(waitlist.isAvailable()).thenReturn(false);

        assertThat(answer(path, CREATED)).isEqualTo(HttpStatus.CREATED);
    }

    @Test
    void aDatabaseThatGoesAwayLaterIsA503Too() {
        for (RuntimeException away : new RuntimeException[] {
            new CannotGetJdbcConnectionException("away", new SQLException("refused")),
            new DataAccessResourceFailureException("connection reset"),
            new CannotCreateTransactionException("away"),
            new TransactionSystemException("could not roll back")}) {
            assertThat(answer("/api/v1/waitlist", exchange -> Mono.error(away))).as(away.toString())
                    .isEqualTo(HttpStatus.SERVICE_UNAVAILABLE);
        }
    }

    @Test
    void anotherFailureIsLeftToTheOthers() {
        StepVerifier.create(filter.filter(exchange("/api/v1/waitlist"), exchange ->
                Mono.error(new DuplicateKeyException("twice")))).verifyError(DuplicateKeyException.class);
    }

    /** An export that has begun can only be broken off; a second answer in it would look like its last line. */
    @Test
    void anAnswerThatHasBegunIsNotChanged() {
        StepVerifier.create(filter.filter(exchange("/api/v1/waitlist/export"), exchange ->
                        exchange.getResponse().setComplete()
                                .then(Mono.error(new DataAccessResourceFailureException("connection reset")))))
                .verifyError(DataAccessResourceFailureException.class);
    }

    private HttpStatus answer(String path, WebFilterChain chain) {
        MockServerWebExchange exchange = exchange(path);
        filter.filter(exchange, chain).block();
        return (HttpStatus) exchange.getResponse().getStatusCode();
    }

    private static MockServerWebExchange exchange(String path) {
        return MockServerWebExchange.from(MockServerHttpRequest.post(path));
    }
}
