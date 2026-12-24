package com.parkio.auth.presentation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.parkio.auth.application.AuthApplicationService;
import com.parkio.auth.application.command.ForgotPasswordCommand;
import com.parkio.auth.application.command.LoginCommand;
import com.parkio.auth.application.result.AuthResult;
import com.parkio.auth.domain.AuthUser;
import com.parkio.auth.domain.EmailLocale;
import com.parkio.auth.domain.Role;
import com.parkio.auth.domain.RoleName;
import com.parkio.auth.domain.exception.AuthErrorCode;
import com.parkio.auth.domain.exception.AuthException;
import com.parkio.auth.domain.exception.LoginLockedException;
import com.parkio.auth.domain.exception.RefreshRaceLostException;
import com.parkio.auth.infrastructure.metrics.AuthMetrics;
import com.parkio.auth.infrastructure.notification.EmailDeliveryException;
import com.parkio.auth.infrastructure.web.ClientIdentityResolver;
import com.parkio.auth.presentation.dto.ForgotPasswordRequest;
import com.parkio.auth.presentation.dto.LoginRequest;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import jakarta.servlet.http.Cookie;
import java.time.Instant;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.Executor;
import org.junit.jupiter.api.Test;
import org.mockito.stubbing.Answer;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;

/**
 * Verifies login outcome counters increment on the login path — counters only,
 * no PII tags.
 */
class AuthLoginMetricsTest {

    private static final Instant NOW = Instant.parse("2026-06-09T12:00:00Z");

    private final AuthApplicationService authService = mock(AuthApplicationService.class);
    private final SimpleMeterRegistry registry = new SimpleMeterRegistry();
    private final AuthController controller = new AuthController(
            authService, new AuthMetrics(registry), refreshCookieProperties(), Runnable::run, new ClientIdentityResolver());

    @Test
    void successfulLoginIncrementsSuccessCounter() {
        AuthUser user = new AuthUser(
                UUID.randomUUID(),
                "user@parkio.app",
                "hash",
                com.parkio.auth.domain.AuthUserStatus.ACTIVE,
                null,
                Set.of(new Role(UUID.randomUUID(), RoleName.USER)),
                NOW,
                null);
        when(authService.login(any(LoginCommand.class))).thenReturn(
                new AuthResult(user, "access", NOW.plusSeconds(900), "refresh", NOW.plusSeconds(86400)));

        controller.login(new LoginRequest("user@parkio.app", "secret-password"), new MockHttpServletRequest(),
                new MockHttpServletResponse());

        assertThat(registry.counter("login_success").count()).isEqualTo(1.0);
        assertThat(registry.counter("login_failures").count()).isZero();
        assertThat(registry.counter("login_lockouts").count()).isZero();
    }

    /** CL-F15: the gateway-resolved client IP reaches the service only on a gateway-authenticated request. */
    @Test
    void loginPassesTheGatewayResolvedClientKeyToTheService() {
        org.mockito.ArgumentCaptor<LoginCommand> command = org.mockito.ArgumentCaptor.forClass(LoginCommand.class);
        when(authService.login(command.capture())).thenThrow(new AuthException(AuthErrorCode.INVALID_CREDENTIALS));

        MockHttpServletRequest viaGateway = new MockHttpServletRequest();
        viaGateway.setAttribute(com.parkio.auth.infrastructure.web.GatewayAuthFilter.GATEWAY_AUTHENTICATED_ATTRIBUTE, Boolean.TRUE);
        viaGateway.addHeader("X-Parkio-Client-Ip", "198.51.100.7");
        assertThatThrownBy(() -> controller.login(new LoginRequest("user@parkio.app", "wrong"), viaGateway,
                new MockHttpServletResponse()))
                .isInstanceOf(AuthException.class);
        assertThat(command.getValue().clientKey()).isEqualTo("198.51.100.7");

        MockHttpServletRequest direct = new MockHttpServletRequest();
        direct.addHeader("X-Parkio-Client-Ip", "203.0.113.99");
        assertThatThrownBy(() -> controller.login(new LoginRequest("user@parkio.app", "wrong"), direct,
                new MockHttpServletResponse()))
                .isInstanceOf(AuthException.class);
        assertThat(command.getValue().clientKey()).isEqualTo(com.parkio.auth.application.LoginFailureTracker.UNKNOWN_CLIENT);
    }

    @Test
    void failedLoginIncrementsFailureCounterAndRethrows() {
        when(authService.login(any(LoginCommand.class)))
                .thenThrow(new AuthException(AuthErrorCode.INVALID_CREDENTIALS));

        assertThatThrownBy(() -> controller.login(
                        new LoginRequest("user@parkio.app", "wrong"), new MockHttpServletRequest(),
                        new MockHttpServletResponse()))
                .isInstanceOf(AuthException.class);

        assertThat(registry.counter("login_failures").count()).isEqualTo(1.0);
        assertThat(registry.counter("login_success").count()).isZero();
        assertThat(registry.counter("login_lockouts").count()).isZero();
    }

    @Test
    void lockedLoginIncrementsFailureAndLockoutCounters() {
        when(authService.login(any(LoginCommand.class))).thenThrow(new LoginLockedException());

        assertThatThrownBy(() -> controller.login(
                        new LoginRequest("user@parkio.app", "wrong"), new MockHttpServletRequest(),
                        new MockHttpServletResponse()))
                .isInstanceOf(AuthException.class)
                .hasMessage(AuthErrorCode.INVALID_CREDENTIALS.defaultMessage());

        assertThat(registry.counter("login_failures").count()).isEqualTo(1.0);
        assertThat(registry.counter("login_lockouts").count()).isEqualTo(1.0);
        assertThat(registry.counter("login_success").count()).isZero();
    }

    /** Guesses at the appeal session's password were in no metric, although they use the login's throttle budget. */
    @Test
    void anAppealSessionIsCountedAsALogin() {
        LoginRequest wrong = new LoginRequest("user@parkio.app", "wrong");
        when(authService.appealSession(any(LoginCommand.class)))
                .thenThrow(new AuthException(AuthErrorCode.INVALID_CREDENTIALS))
                .thenThrow(new LoginLockedException());

        for (int attempt = 0; attempt < 2; attempt++) {
            assertThatThrownBy(() -> controller.appealSession(wrong, new MockHttpServletRequest()))
                    .isInstanceOf(AuthException.class);
        }

        assertThat(registry.counter("login_failures").count()).isEqualTo(2.0);
        assertThat(registry.counter("login_lockouts").count()).isEqualTo(1.0);
        assertThat(registry.counter("login_success").count()).isZero();
    }

    @Test
    void forgotPasswordReturnsOkAndDelegatesWithoutLeakingAccountState() {
        var response = controller.forgotPassword(
                new ForgotPasswordRequest("User@Example.com", null), new MockHttpServletRequest());

        assertThat(response.getStatusCode().value()).isEqualTo(200);
        verify(authService).forgotPassword(
                eq(new ForgotPasswordCommand("User@Example.com", EmailLocale.TR)), any(Executor.class));
    }

    @Test
    void publicResendVerificationReturnsAcceptedWhenDeliveryFails() {
        doAnswer(failingAfterwards("provider 429")).when(authService).resendVerification(any(), any());

        var response = controller.resendVerification(
                new com.parkio.auth.presentation.dto.ResendVerificationRequest("user@example.com", "en"),
                new MockHttpServletRequest());

        assertThat(response.getStatusCode().value()).isEqualTo(202);
    }

    @Test
    void publicForgotPasswordReturnsOkWhenDeliveryFails() {
        doAnswer(failingAfterwards("provider 500")).when(authService).forgotPassword(any(), any());

        var response = controller.forgotPassword(
                new ForgotPasswordRequest("user@example.com", "en"), new MockHttpServletRequest());

        assertThat(response.getStatusCode().value()).isEqualTo(200);
    }

    /** The service hands the delivery to the executor it is given, and the provider fails there. */
    private static Answer<Void> failingAfterwards(String reason) {
        return call -> {
            call.getArgument(1, Executor.class).execute(() -> {
                throw new EmailDeliveryException(reason, null);
            });
            return null;
        };
    }

    /** Of two rotations of one token only one wins. The loser's cookie is by then the winner's, so it stays. */
    @Test
    void aRefreshThatLosesTheRotationRaceKeepsItsCookie() {
        when(authService.refresh(any())).thenThrow(new RefreshRaceLostException());
        MockHttpServletRequest request = new MockHttpServletRequest();
        request.addHeader("Origin", "http://localhost:5173");
        request.setCookies(new Cookie(refreshCookieProperties().getName(), "synthetic-value"));
        MockHttpServletResponse response = new MockHttpServletResponse();

        assertThatThrownBy(() -> controller.refresh(request, response, null))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.INVALID_REFRESH_TOKEN);

        assertThat(response.getHeaders("Set-Cookie")).isEmpty();
    }

    private static RefreshCookieProperties refreshCookieProperties() {
        RefreshCookieProperties properties = new RefreshCookieProperties();
        properties.setAllowedOrigins(java.util.List.of("http://localhost:5173"));
        return properties;
    }
}
