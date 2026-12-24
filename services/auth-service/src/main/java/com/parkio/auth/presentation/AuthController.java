package com.parkio.auth.presentation;

import com.parkio.auth.application.AuthApplicationService;
import com.parkio.auth.application.command.ChangePasswordCommand;
import com.parkio.auth.application.command.ForgotPasswordCommand;
import com.parkio.auth.application.command.LoginCommand;
import com.parkio.auth.application.command.LogoutCommand;
import com.parkio.auth.application.command.RefreshTokenCommand;
import com.parkio.auth.application.command.ResendVerificationCommand;
import com.parkio.auth.application.command.ResetPasswordCommand;
import com.parkio.auth.application.command.RegisterCommand;
import com.parkio.auth.application.command.VerifyEmailCommand;
import com.parkio.auth.application.result.AuthResult;
import com.parkio.auth.application.result.RegisterResult;
import com.parkio.auth.domain.AuthUser;
import com.parkio.auth.domain.EmailLocale;
import com.parkio.auth.domain.exception.AuthErrorCode;
import com.parkio.auth.domain.exception.AuthException;
import com.parkio.auth.domain.exception.LoginLockedException;
import com.parkio.auth.domain.exception.MailBudgetSpentException;
import com.parkio.auth.domain.exception.RefreshRaceLostException;
import com.parkio.auth.infrastructure.config.AuthRecoveryDispatchConfig;
import com.parkio.auth.infrastructure.metrics.AuthMetrics;
import com.parkio.auth.infrastructure.notification.EmailDeliveryException;
import com.parkio.auth.infrastructure.security.CookieTransportCsrf;
import com.parkio.auth.presentation.dto.AuthResponse;
import com.parkio.auth.presentation.dto.ChangePasswordRequest;
import com.parkio.auth.presentation.dto.ForgotPasswordRequest;
import com.parkio.auth.presentation.dto.LoginRequest;
import com.parkio.auth.presentation.dto.LogoutRequest;
import com.parkio.auth.presentation.dto.MobileTokenRequest;
import com.parkio.auth.presentation.dto.RegisterRequest;
import com.parkio.auth.presentation.dto.ResendVerificationRequest;
import com.parkio.auth.presentation.dto.ResetPasswordCheckRequest;
import com.parkio.auth.presentation.dto.ResetPasswordRequest;
import com.parkio.auth.presentation.dto.UserResponse;
import com.parkio.auth.presentation.dto.VerifyEmailRequest;
import org.springframework.security.web.csrf.CsrfToken;
import com.parkio.auth.presentation.openapi.StandardApiResponses;
import com.parkio.auth.shared.AuthPrincipal;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.security.SecurityRequirement;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.servlet.http.Cookie;
import com.parkio.auth.infrastructure.web.ClientIdentityResolver;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.validation.Valid;
import java.net.URI;
import java.time.Duration;
import java.util.Map;
import java.util.Arrays;
import java.util.Locale;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.Executor;
import java.util.function.Supplier;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.HttpStatusCode;
import org.springframework.http.ResponseCookie;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * Authentication API. Translates HTTP requests into application commands and
 * application results into response DTOs — JPA entities and domain objects
 * never cross this boundary.
 */
@Tag(name = "Authentication", description = "Register, login, refresh and session endpoints")
@StandardApiResponses
@RestController
@RequestMapping("/api/v1/auth")
public class AuthController {

    private static final Logger log = LoggerFactory.getLogger(AuthController.class);

    private final AuthApplicationService authService;
    private final AuthMetrics authMetrics;
    private final RefreshCookieProperties refreshCookie;
    private final Executor recoveryDispatch;
    private final ClientIdentityResolver clientIdentity;

    public AuthController(AuthApplicationService authService,
                          AuthMetrics authMetrics,
                          RefreshCookieProperties refreshCookie,
                          @Qualifier(AuthRecoveryDispatchConfig.EXECUTOR) Executor recoveryDispatch,
                          ClientIdentityResolver clientIdentity) {
        this.authService = authService;
        this.authMetrics = authMetrics;
        this.refreshCookie = refreshCookie;
        this.recoveryDispatch = recoveryDispatch;
        this.clientIdentity = clientIdentity;
    }

    @Operation(summary = "Register a new account")
    @PostMapping("/register")
    public ResponseEntity<AuthResponse> register(@Valid @RequestBody RegisterRequest request,
                                                 HttpServletRequest httpRequest) {
        validateOriginIfPresent(httpRequest);
        RegisterResult result = authService.register(
                new RegisterCommand(
                        request.email(),
                        request.password(),
                        EmailLocale.fromNullable(request.locale()),
                        request.inviteToken(),
                        request.displayName(),
                        clientIdentity.clientKey(httpRequest)));
        return ResponseEntity.status(HttpStatus.CREATED).body(AuthResponse.pendingVerification(result));
    }

    @Operation(summary = "Login with email and password")
    @PostMapping("/login")
    public ResponseEntity<AuthResponse> login(@Valid @RequestBody LoginRequest request,
                                              HttpServletRequest httpRequest,
                                              HttpServletResponse httpResponse) {
        validateOriginIfPresent(httpRequest);
        AuthResult result = counted(() -> authService.login(new LoginCommand(
                request.email(), request.password(), clientIdentity.clientKey(httpRequest))));
        if (isMobileClient(httpRequest)) {
            // Native client: refresh token returned in the body for SecureStore; no cookie.
            return ResponseEntity.ok(AuthResponse.fromMobile(result));
        }
        addRefreshCookies(httpResponse, result);
        return ResponseEntity.ok(AuthResponse.from(result).withCsrfToken(csrfToken(httpRequest)));
    }

    /**
     * C1: the short session of a suspended account, to see its decisions and appeal them. Checked like sign-in;
     * the same answer on both transports, with no refresh token and no cookie.
     */
    @Operation(summary = "Appeal session of a suspended account")
    @PostMapping("/appeal-session")
    public ResponseEntity<AuthResponse> appealSession(@Valid @RequestBody LoginRequest request,
                                                      HttpServletRequest httpRequest) {
        validateOriginIfPresent(httpRequest);
        AuthResult result = counted(() -> authService.appealSession(new LoginCommand(
                request.email(), request.password(), clientIdentity.clientKey(httpRequest))));
        return ResponseEntity.ok(AuthResponse.from(result));
    }

    /**
     * Counts one password sign-in. An appeal session checks the same password on the same throttle budget, so
     * guesses made there show in the login metrics too.
     */
    private AuthResult counted(Supplier<AuthResult> signIn) {
        AuthResult result;
        try {
            result = signIn.get();
        } catch (RuntimeException ex) {
            authMetrics.loginFailed();
            if (ex instanceof LoginLockedException) {
                authMetrics.loginLockedOut();
            }
            throw ex;
        }
        authMetrics.loginSucceeded();
        return result;
    }

    @Operation(summary = "Rotate refresh token")
    @PostMapping("/refresh-token")
    public ResponseEntity<AuthResponse> refresh(HttpServletRequest request,
                                                HttpServletResponse response,
                                                @RequestBody(required = false) MobileTokenRequest body) {
        boolean mobile = isMobileClient(request);
        // Origin enforcement is a CSRF guard for the browser cookie transport. Native
        // clients carry no ambient cookie and no Origin header, and present the refresh
        // token explicitly in the body, so the guard does not apply to them.
        if (!mobile) {
            validateOrigin(request);
        }
        String token = mobile ? mobileRefreshToken(body) : refreshTokenCookie(request);
        AuthResult result;
        try {
            result = authService.refresh(new RefreshTokenCommand(token, clientIdentity.clientKey(request)));
        } catch (RefreshRaceLostException lostRace) {
            // Lost the race to another rotation of the same token: refused like any invalid refresh, and the
            // cookie stays, as it may already be the winner's.
            throw lostRace;
        } catch (AuthException ex) {
            // A refused cookie is of no further use, and left in place the browser would present it on every
            // page load.
            if (!mobile) {
                clearRefreshCookies(response);
            }
            throw ex;
        }
        if (mobile) {
            return ResponseEntity.ok(AuthResponse.fromMobile(result));
        }
        addRefreshCookies(response, result);
        return ResponseEntity.ok(AuthResponse.from(result).withCsrfToken(csrfToken(request)));
    }

    /**
     * Hands the web client its CSRF token for the cookie-authenticated endpoints (the XSRF-TOKEN cookie is
     * HttpOnly, so the SPA cannot read it on any origin). The response also (re)issues that cookie. A cross-site
     * page cannot read this body (CORS) and cannot send the cookie's value, so revealing the token here is safe.
     */
    @Operation(summary = "CSRF token for the cookie transport")
    @GetMapping("/csrf")
    public Map<String, String> csrf(HttpServletRequest request) {
        return Map.of("token", csrfToken(request));
    }

    @Operation(summary = "Verify a registered email address")
    @PostMapping("/verify-email")
    public UserResponse verifyEmail(@Valid @RequestBody VerifyEmailRequest request,
                                    HttpServletRequest httpRequest) {
        validateOriginIfPresent(httpRequest);
        AuthUser user = authService.verifyEmail(new VerifyEmailCommand(request.token()));
        return UserResponse.from(user);
    }

    @Operation(summary = "Resend email verification link")
    @PostMapping("/resend-verification")
    public ResponseEntity<Void> resendVerification(@Valid @RequestBody ResendVerificationRequest request,
                                                   HttpServletRequest httpRequest) {
        validateOriginIfPresent(httpRequest);
        ResendVerificationCommand command = new ResendVerificationCommand(
                request.email(), EmailLocale.fromNullable(request.locale()));
        authService.resendVerification(command, afterTheAnswer("verification resend"));
        return ResponseEntity.accepted().build();
    }

    @Operation(summary = "Request password reset instructions")
    @PostMapping("/forgot-password")
    public ResponseEntity<Void> forgotPassword(@Valid @RequestBody ForgotPasswordRequest request,
                                               HttpServletRequest httpRequest) {
        validateOriginIfPresent(httpRequest);
        ForgotPasswordCommand command = new ForgotPasswordCommand(
                request.email(), EmailLocale.fromNullable(request.locale()));
        authService.forgotPassword(command, afterTheAnswer("password-reset"));
        return ResponseEntity.ok().build();
    }

    /**
     * C12: 204 when the reset link can still be used, 400 INVALID_RESET_TOKEN otherwise, so the page can say so
     * before the user types a new password. The token travels in the body, never in the query string.
     */
    @Operation(summary = "Check whether a password reset token can still be used")
    @PostMapping("/reset-password/check")
    public ResponseEntity<Void> checkResetToken(@RequestBody ResetPasswordCheckRequest request,
                                                HttpServletRequest httpRequest) {
        validateOriginIfPresent(httpRequest);
        authService.checkResetToken(request.token());
        return ResponseEntity.noContent().build();
    }

    @Operation(summary = "Reset password with a reset token")
    @PostMapping("/reset-password")
    public ResponseEntity<Void> resetPassword(@Valid @RequestBody ResetPasswordRequest request,
                                              HttpServletRequest httpRequest) {
        validateOriginIfPresent(httpRequest);
        authService.resetPassword(new ResetPasswordCommand(
                request.token(), request.newPassword(), clientIdentity.clientKey(httpRequest)));
        // The refresh cookie stays: see clearRefreshCookies.
        return ResponseEntity.noContent().build();
    }

    @Operation(summary = "Change the current user's password")
    @SecurityRequirement(name = "bearerAuth")
    @PostMapping("/change-password")
    public ResponseEntity<Void> changePassword(@AuthenticationPrincipal AuthPrincipal principal,
                                               @Valid @RequestBody ChangePasswordRequest request,
                                               HttpServletRequest httpRequest) {
        validateOriginIfPresent(httpRequest);
        authService.changePassword(new ChangePasswordCommand(
                principal.userId(), request.currentPassword(), request.newPassword(),
                clientIdentity.clientKey(httpRequest)));
        // The refresh cookie stays: see clearRefreshCookies.
        return ResponseEntity.noContent().build();
    }

    @Operation(summary = "Revoke refresh token (logout)")
    @PostMapping("/logout")
    public ResponseEntity<Object> logout(HttpServletRequest request,
                                         HttpServletResponse response,
                                         @RequestBody(required = false) LogoutRequest body) {
        boolean mobile = isMobileClient(request);
        if (!mobile) {
            validateOrigin(request);
        }
        String token = mobile ? mobileRefreshToken(body == null ? null : body.refreshToken())
                : refreshTokenCookie(request);
        UUID expectedUserId = body == null ? null : body.expectedUserId();
        if (!authService.logout(new LogoutCommand(token, expectedUserId))) {
            // C27: the session is another account's. Nothing ended, and a web cookie (that account's) stays.
            return ResponseEntity.ok(Map.of("revoked", false));
        }
        if (mobile) {
            // Nothing to clear on native — there is no cookie.
            return ResponseEntity.noContent().build();
        }
        clearRefreshCookies(response);
        return ResponseEntity.noContent().build();
    }

    @Operation(summary = "Revoke all sessions (logout everywhere)")
    @SecurityRequirement(name = "bearerAuth")
    @PostMapping("/logout-all")
    public ResponseEntity<Void> logoutAll(@AuthenticationPrincipal AuthPrincipal principal,
                                          HttpServletRequest request) {
        if (!isMobileClient(request)) {
            validateOrigin(request);
        }
        authService.logoutAll(principal.userId());
        // The refresh cookie stays: see clearRefreshCookies.
        return ResponseEntity.noContent().build();
    }

    @Operation(summary = "Current authenticated user")
    @SecurityRequirement(name = "bearerAuth")
    @GetMapping("/me")
    public UserResponse me(@AuthenticationPrincipal AuthPrincipal principal) {
        AuthUser user = authService.currentUser(principal.userId());
        return UserResponse.from(user);
    }

    /*
     * Refresh cookies go straight onto the servlet response, never through ResponseEntity headers: Spring
     * Framework 7 copies those with setHeader, which drops every Set-Cookie header written earlier in the
     * request, including the XSRF-TOKEN cookie that CsrfCookieFilter hands out with the web login.
     */
    private void addRefreshCookies(HttpServletResponse response, AuthResult result) {
        response.addHeader(HttpHeaders.SET_COOKIE, refreshCookie(result, refreshCookie.getPath()).toString());
        response.addHeader(HttpHeaders.SET_COOKIE, refreshCookie(result, refreshCookie.getLogoutPath()).toString());
    }

    /**
     * Only for an endpoint that the browser sends the refresh cookie to (refresh-token and logout): the web app
     * lets those take turns with its sign-ins, and logout sees whose cookie it is. Any other answer can arrive
     * after another account has signed in on the browser, and would expire that account's cookie. So the answers
     * that end every session of an account (password change and reset, logout-all, account deletion) leave the
     * cookie: its token is revoked, and the next refresh or sign-out drops it.
     */
    private void clearRefreshCookies(HttpServletResponse response) {
        response.addHeader(HttpHeaders.SET_COOKIE, expiredCookie(refreshCookie.getPath()).toString());
        response.addHeader(HttpHeaders.SET_COOKIE, expiredCookie(refreshCookie.getLogoutPath()).toString());
    }

    private ResponseCookie refreshCookie(AuthResult result, String path) {
        Duration maxAge = Duration.between(java.time.Instant.now(), result.refreshTokenExpiresAt());
        if (maxAge.isNegative()) {
            maxAge = Duration.ZERO;
        }
        return ResponseCookie.from(refreshCookie.getName(), result.refreshToken())
                .httpOnly(true)
                .secure(refreshCookie.isSecure())
                .sameSite(refreshCookie.getSameSite())
                .path(path)
                .maxAge(maxAge)
                .build();
    }

    private ResponseCookie expiredCookie(String path) {
        return ResponseCookie.from(refreshCookie.getName(), "")
                .httpOnly(true)
                .secure(refreshCookie.isSecure())
                .sameSite(refreshCookie.getSameSite())
                .path(path)
                .maxAge(Duration.ZERO)
                .build();
    }

    private String refreshTokenCookie(HttpServletRequest request) {
        return presentedRefreshCookie(request).orElseThrow(this::invalidRefreshToken);
    }

    private Optional<String> presentedRefreshCookie(HttpServletRequest request) {
        Cookie[] cookies = request.getCookies();
        if (cookies == null) {
            return Optional.empty();
        }
        return Arrays.stream(cookies)
                .filter(cookie -> refreshCookie.getName().equals(cookie.getName()))
                .map(Cookie::getValue)
                .filter(value -> value != null && !value.isBlank())
                .findFirst();
    }

    /** The CSRF token Spring Security loaded for this (web-shaped) request, or null. */
    private static String csrfToken(HttpServletRequest request) {
        CsrfToken token = (CsrfToken) request.getAttribute(CsrfToken.class.getName());
        return token == null ? null : token.getToken();
    }

    /**
     * Whether the request comes from the native mobile app, signalled by the
     * {@code X-Parkio-Client: mobile} header without browser Origin/Referer
     * metadata. This keeps browser contexts on the cookie transport even if a
     * script accidentally sends the mobile header. One definition, shared with
     * the CSRF scope ({@link CookieTransportCsrf#isMobileShaped}).
     */
    private boolean isMobileClient(HttpServletRequest request) {
        return CookieTransportCsrf.isMobileShaped(request);
    }

    private String mobileRefreshToken(MobileTokenRequest body) {
        return mobileRefreshToken(body == null ? null : body.refreshToken());
    }

    private String mobileRefreshToken(String refreshToken) {
        if (refreshToken == null || refreshToken.isBlank()) {
            throw invalidRefreshToken();
        }
        return refreshToken;
    }

    private RuntimeException invalidRefreshToken() {
        return new com.parkio.auth.domain.exception.AuthException(
                com.parkio.auth.domain.exception.AuthErrorCode.INVALID_REFRESH_TOKEN);
    }

    /**
     * Enumeration-safe in status and in time (CL-F14.2): the public recovery work that depends on the
     * account runs after the response is decided, so neither the provider call nor a delivery failure
     * distinguishes an eligible account from an unknown or ineligible one. EmailDeliveryException still
     * leaves that work, which stores a new token only after its delivery; it is absorbed here.
     */
    private Executor afterTheAnswer(String what) {
        return work -> recoveryDispatch.execute(() -> {
            try {
                work.run();
            } catch (EmailDeliveryException ex) {
                log.warn("Public {} delivery failed; response remains enumeration-safe", what);
            } catch (MailBudgetSpentException ex) {
                log.debug("Public {} withheld; the mail limits have logged it", what);
            } catch (RuntimeException ex) {
                log.error("Public {} failed after the response was sent", what, ex);
            }
        });
    }

    private void validateOriginIfPresent(HttpServletRequest request) {
        if (request.getHeader("Origin") != null || request.getHeader("Referer") != null) {
            validateOrigin(request);
        }
    }

    private void validateOrigin(HttpServletRequest request) {
        String requestOrigin = request.getHeader("Origin");
        if (requestOrigin == null || requestOrigin.isBlank()) {
            requestOrigin = originFromReferer(request.getHeader("Referer"));
        }
        if (requestOrigin == null || requestOrigin.isBlank()) {
            throw new org.springframework.web.server.ResponseStatusException(
                    HttpStatusCode.valueOf(403), "Origin is required for cookie-backed auth requests.");
        }
        String normalized = normalizeOrigin(requestOrigin);
        boolean allowed = refreshCookie.getAllowedOrigins().stream()
                .map(AuthController::normalizeOrigin)
                .anyMatch(normalized::equals);
        if (!allowed) {
            throw new org.springframework.web.server.ResponseStatusException(
                    HttpStatusCode.valueOf(403), "Origin is not allowed for cookie-backed auth requests.");
        }
    }

    private static String originFromReferer(String referer) {
        if (referer == null || referer.isBlank()) {
            return null;
        }
        try {
            URI uri = URI.create(referer);
            String scheme = uri.getScheme();
            String host = uri.getHost();
            if (scheme == null || host == null) {
                return null;
            }
            int port = uri.getPort();
            return port == -1 ? scheme + "://" + host : scheme + "://" + host + ":" + port;
        } catch (IllegalArgumentException ex) {
            return null;
        }
    }

    private static String normalizeOrigin(String origin) {
        String trimmed = origin.trim();
        if (trimmed.endsWith("/")) {
            trimmed = trimmed.substring(0, trimmed.length() - 1);
        }
        return trimmed.toLowerCase(Locale.ROOT);
    }
}
