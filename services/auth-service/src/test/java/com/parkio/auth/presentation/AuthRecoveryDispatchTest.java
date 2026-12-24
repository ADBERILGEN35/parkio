package com.parkio.auth.presentation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;

import com.parkio.auth.application.AuthApplicationService;
import com.parkio.auth.domain.exception.AuthErrorCode;
import com.parkio.auth.domain.exception.AuthException;
import com.parkio.auth.infrastructure.metrics.AuthMetrics;
import com.parkio.auth.infrastructure.notification.EmailDeliveryException;
import com.parkio.auth.infrastructure.web.ClientIdentityResolver;
import com.parkio.auth.presentation.dto.ForgotPasswordRequest;
import com.parkio.auth.presentation.dto.ResendVerificationRequest;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.Executor;
import org.junit.jupiter.api.Test;
import org.mockito.stubbing.Answer;
import org.springframework.http.ResponseEntity;
import org.springframework.mock.web.MockHttpServletRequest;

/**
 * CL-F14.2: the public recovery endpoints answer before the work runs that depends on the account, so
 * the response time does not depend on whether the account exists, and a delivery failure in that work
 * stays out of the response. What the service refuses before that is the same for every address and
 * reaches the caller.
 */
class AuthRecoveryDispatchTest {

    private final AuthApplicationService authService = mock(AuthApplicationService.class);
    private final List<Runnable> dispatched = new ArrayList<>();
    private final List<String> done = new ArrayList<>();
    private final AuthController controller = new AuthController(
            authService, new AuthMetrics(new SimpleMeterRegistry()), refreshCookieProperties(), dispatched::add,
            new ClientIdentityResolver());

    @Test
    void forgotPasswordAnswersBeforeTheWorkRuns() {
        doAnswer(handingOver(() -> done.add("reset mail"))).when(authService).forgotPassword(any(), any());

        ResponseEntity<Void> response = forgotPassword();

        assertThat(response.getStatusCode().value()).isEqualTo(200);
        assertThat(done).isEmpty();
        assertThat(dispatched).hasSize(1);

        dispatched.get(0).run();

        assertThat(done).containsExactly("reset mail");
    }

    @Test
    void resendVerificationAnswersBeforeTheWorkRuns() {
        doAnswer(handingOver(() -> done.add("new link"))).when(authService).resendVerification(any(), any());

        ResponseEntity<Void> response = resendVerification();

        assertThat(response.getStatusCode().value()).isEqualTo(202);
        assertThat(done).isEmpty();
        assertThat(dispatched).hasSize(1);

        dispatched.get(0).run();

        assertThat(done).containsExactly("new link");
    }

    @Test
    void aFailureInTheDispatchedWorkIsAbsorbed() {
        doAnswer(handingOver(() -> {
            throw new EmailDeliveryException("provider 503 (provider_5xx)", null);
        })).when(authService).forgotPassword(any(), any());
        doAnswer(handingOver(() -> {
            throw new IllegalStateException("database unavailable");
        })).when(authService).resendVerification(any(), any());
        forgotPassword();
        resendVerification();

        assertThat(dispatched).hasSize(2);
        assertThatCode(() -> dispatched.forEach(Runnable::run)).doesNotThrowAnyException();
    }

    /** Nothing was promised yet, and the refusal says nothing about the account: the caller hears it. */
    @Test
    void aRefusalBeforeTheWorkIsHandedOverReachesTheCaller() {
        AuthException refusal = new AuthException(AuthErrorCode.EMAIL_DELIVERY_UNAVAILABLE);
        doThrow(refusal).when(authService).forgotPassword(any(), any());
        doThrow(refusal).when(authService).resendVerification(any(), any());

        assertThatThrownBy(this::forgotPassword).isSameAs(refusal);
        assertThatThrownBy(this::resendVerification).isSameAs(refusal);

        assertThat(dispatched).isEmpty();
    }

    private ResponseEntity<Void> forgotPassword() {
        return controller.forgotPassword(new ForgotPasswordRequest("user@parkio.app", "en"), new MockHttpServletRequest());
    }

    private ResponseEntity<Void> resendVerification() {
        return controller.resendVerification(
                new ResendVerificationRequest("user@parkio.app", "tr"), new MockHttpServletRequest());
    }

    /** The service hands the work that depends on the account to the executor it is given. */
    private static Answer<Void> handingOver(Runnable work) {
        return call -> {
            call.getArgument(1, Executor.class).execute(work);
            return null;
        };
    }

    private static RefreshCookieProperties refreshCookieProperties() {
        RefreshCookieProperties properties = new RefreshCookieProperties();
        properties.setAllowedOrigins(List.of("http://localhost:5173"));
        return properties;
    }
}
