package com.parkio.auth.presentation;

import com.parkio.auth.domain.exception.AuthErrorCode;
import com.parkio.auth.domain.exception.AuthException;
import com.parkio.auth.domain.exception.LoginLockedException;
import com.parkio.auth.domain.exception.RateLimitedException;
import com.parkio.auth.infrastructure.notification.EmailDeliveryException;
import com.parkio.platform.api.ApiError;
import java.time.Clock;
import java.time.Duration;
import java.util.List;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.HttpStatusCode;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.orm.ObjectOptimisticLockingFailureException;
import org.springframework.web.ErrorResponse;
import org.springframework.web.HttpMediaTypeNotAcceptableException;
import org.springframework.web.HttpMediaTypeNotSupportedException;
import org.springframework.web.HttpRequestMethodNotSupportedException;
import org.springframework.web.bind.MethodArgumentNotValidException;
import org.springframework.web.bind.MissingRequestCookieException;
import org.springframework.web.bind.MissingRequestHeaderException;
import org.springframework.web.bind.MissingServletRequestParameterException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.servlet.resource.NoResourceFoundException;

/**
 * Maps domain {@link AuthException}s, validation failures and infrastructure
 * errors to consistent API error bodies (ai-context/04). HTTP status lives here —
 * the domain stays HTTP-free. Internal details (DB messages, stack traces) are
 * never leaked to clients.
 */
@RestControllerAdvice
public class GlobalExceptionHandler {

    private static final Logger log = LoggerFactory.getLogger(GlobalExceptionHandler.class);

    private final Clock clock;
    private final boolean distinctThrottleResponse;

    public GlobalExceptionHandler(Clock clock) {
        this(clock, true);
    }

    @Autowired
    public GlobalExceptionHandler(
            Clock clock,
            @Value("${parkio.auth.login.throttle.distinct-response:true}") boolean distinctThrottleResponse) {
        this.clock = clock;
        this.distinctThrottleResponse = distinctThrottleResponse;
    }

    /**
     * A password check the login throttle refused (sign-in, change-password, account deletion): 429
     * {@code RATE_LIMITED} with the remaining wait, so a user with the right password is told to wait instead of
     * being told it is wrong. Unknown addresses are throttled the same way, so this reveals no account. With
     * {@code parkio.auth.login.throttle.distinct-response=false} it is answered like the endpoint's wrong password.
     */
    @ExceptionHandler(LoginLockedException.class)
    public ResponseEntity<ApiError> handleLoginLocked(LoginLockedException ex) {
        if (!distinctThrottleResponse) {
            return handleAuth(ex);
        }
        return rateLimited(defaultMessageFor(HttpStatus.TOO_MANY_REQUESTS), ex.retryAfter());
    }

    /** An admin action repeated within its cooldown: 429 with the wait, not an invalid action. */
    @ExceptionHandler(RateLimitedException.class)
    public ResponseEntity<ApiError> handleRateLimited(RateLimitedException ex) {
        return rateLimited(ex.getMessage(), ex.retryAfter());
    }

    private ResponseEntity<ApiError> rateLimited(String message, Duration wait) {
        ApiError body = ApiError.of(AuthErrorCode.RATE_LIMITED.name(), message, clock.instant());
        return ResponseEntity.status(HttpStatus.TOO_MANY_REQUESTS)
                .header(HttpHeaders.RETRY_AFTER, Long.toString(retryAfterSeconds(wait)))
                .contentType(MediaType.APPLICATION_JSON)
                .body(body);
    }

    /** Whole seconds, rounded up, at least one: a client that waits the advertised time is admitted. */
    static long retryAfterSeconds(Duration wait) {
        long seconds = wait.getSeconds() + (wait.getNano() > 0 ? 1 : 0);
        return Math.max(1, seconds);
    }

    @ExceptionHandler(AuthException.class)
    public ResponseEntity<ApiError> handleAuth(AuthException ex) {
        AuthErrorCode code = ex.errorCode();
        HttpStatus status = statusFor(code);
        ApiError body = ApiError.of(code.name(), ex.getMessage(), clock.instant());
        return json(status, body);
    }

    @ExceptionHandler(MethodArgumentNotValidException.class)
    public ResponseEntity<ApiError> handleValidation(MethodArgumentNotValidException ex) {
        List<ApiError.FieldError> fieldErrors = ex.getBindingResult().getFieldErrors().stream()
                .map(error -> new ApiError.FieldError(error.getField(), error.getDefaultMessage()))
                .toList();
        ApiError body = ApiError.of("VALIDATION_FAILED", "Request validation failed.", fieldErrors, clock.instant());
        return json(HttpStatus.BAD_REQUEST, body);
    }

    /**
     * Unreadable body (e.g. invalid JSON), a parameter that is missing or not of its type (a malformed id), or
     * a required header or cookie that was not sent.
     */
    @ExceptionHandler({
            HttpMessageNotReadableException.class,
            MissingServletRequestParameterException.class,
            MissingRequestHeaderException.class,
            MissingRequestCookieException.class,
            MethodArgumentTypeMismatchException.class
    })
    public ResponseEntity<ApiError> handleUnreadable(Exception ex) {
        ApiError body = ApiError.of("MALFORMED_REQUEST", malformedRequestMessage(ex), clock.instant());
        return json(HttpStatus.BAD_REQUEST, body);
    }

    private static String malformedRequestMessage(Exception ex) {
        if (ex instanceof HttpMessageNotReadableException) {
            return "Request body is malformed or unreadable.";
        }
        if (ex instanceof MissingRequestHeaderException || ex instanceof MissingRequestCookieException) {
            return "A required request header or cookie is missing.";
        }
        return "Request parameter is missing or malformed.";
    }

    /**
     * A request Spring MVC itself turns away (no such path, wrong method, a body type it cannot read, an
     * answer type it cannot give) is the caller's mistake: it keeps its 4xx status and is not logged or
     * counted as a server fault. The body is JSON whatever the request accepts: a caller that was just
     * refused for accepting nothing the service produces could not be told so otherwise.
     */
    @ExceptionHandler({
            NoResourceFoundException.class,
            HttpRequestMethodNotSupportedException.class,
            HttpMediaTypeNotSupportedException.class,
            HttpMediaTypeNotAcceptableException.class
    })
    public ResponseEntity<ApiError> handleUnroutable(ErrorResponse refusal) {
        HttpStatusCode status = refusal.getStatusCode();
        ApiError body = ApiError.of(codeForStatus(status), defaultMessageFor(status), clock.instant());
        return ResponseEntity.status(status)
                .headers(refusal.getHeaders())
                .contentType(MediaType.APPLICATION_JSON)
                .body(body);
    }

    /**
     * Keeps the exception's status, and takes the code from it, as parking-service does (#722). The
     * cookie Origin checks throw 403s, which stay FORBIDDEN; any other status gets its own code
     * rather than reading as "no permission" in the apps.
     */
    @ExceptionHandler(ResponseStatusException.class)
    public ResponseEntity<ApiError> handleResponseStatus(ResponseStatusException ex) {
        HttpStatusCode status = ex.getStatusCode();
        ApiError body = ApiError.of(
                codeForStatus(status),
                ex.getReason() == null ? defaultMessageFor(status) : ex.getReason(),
                clock.instant());
        return json(status, body);
    }

    /**
     * Another request changed the same record first (a double click, two admins on one account). The refresh
     * endpoint answers its own lost rotation race as an invalid refresh before it gets here.
     */
    @ExceptionHandler(ObjectOptimisticLockingFailureException.class)
    public ResponseEntity<ApiError> handleOptimisticLock(ObjectOptimisticLockingFailureException ex) {
        ApiError body = ApiError.of(AuthErrorCode.CONFLICT.name(), defaultMessageFor(HttpStatus.CONFLICT),
                clock.instant());
        return json(HttpStatus.CONFLICT, body);
    }

    /**
     * Database constraint violation (e.g. a unique-email race that slips past the
     * application-level check). Reported as a conflict without DB internals.
     */
    @ExceptionHandler(DataIntegrityViolationException.class)
    public ResponseEntity<ApiError> handleDataIntegrity(DataIntegrityViolationException ex) {
        // The database's message can quote the offending values (a token hash, an address): only the
        // constraint's name and the SQL state are logged.
        log.warn("Data integrity violation; constraint={}, sqlState={}", constraintName(ex), sqlState(ex));
        ApiError body = ApiError.of("CONFLICT", "The request conflicts with existing data.", clock.instant());
        return json(HttpStatus.CONFLICT, body);
    }

    /**
     * Provider rejection or transport failure during synchronous transactional email.
     * Used for the path that must surface delivery failure (admin resend).
     * Public resend-verification / forgot-password catch {@link EmailDeliveryException}
     * in the controller so HTTP responses stay enumeration-safe; registration keeps the
     * account it has stored and only logs the failure. They answer the same code only when
     * no address could be mailed at all, whether it has an account or not.
     */
    @ExceptionHandler(EmailDeliveryException.class)
    public ResponseEntity<ApiError> handleEmailDelivery(EmailDeliveryException ex) {
        log.warn("Transactional email delivery failed: {}", ex.getMessage());
        AuthErrorCode code = AuthErrorCode.EMAIL_DELIVERY_UNAVAILABLE;
        ApiError body = ApiError.of(code.name(), code.defaultMessage(), clock.instant());
        return json(HttpStatus.SERVICE_UNAVAILABLE, body);
    }

    /** Catch-all: anything unmapped becomes a consistent 500 with no leaked detail. */
    @ExceptionHandler(Exception.class)
    public ResponseEntity<ApiError> handleUnexpected(Exception ex) {
        log.error("Unexpected error handling request", ex);
        ApiError body = ApiError.of("INTERNAL_ERROR", "An unexpected error occurred.", clock.instant());
        return json(HttpStatus.INTERNAL_SERVER_ERROR, body);
    }

    private static String constraintName(Throwable ex) {
        for (Throwable cause = ex; cause != null; cause = cause.getCause()) {
            if (cause instanceof org.hibernate.exception.ConstraintViolationException violation) {
                return violation.getConstraintName();
            }
        }
        return null;
    }

    private static String sqlState(Throwable ex) {
        for (Throwable cause = ex; cause != null; cause = cause.getCause()) {
            if (cause instanceof java.sql.SQLException sql) {
                return sql.getSQLState();
            }
        }
        return null;
    }

    /**
     * Every error is written as JSON, whatever the request accepts: without a fixed type, a caller that accepts
     * no JSON (Accept: text/plain) could not be given the error at all and the container answered 500.
     */
    private static ResponseEntity<ApiError> json(HttpStatusCode status, ApiError body) {
        return ResponseEntity.status(status).contentType(MediaType.APPLICATION_JSON).body(body);
    }

    private static String codeForStatus(HttpStatusCode status) {
        return switch (status.value()) {
            case 400 -> "BAD_REQUEST";
            case 401 -> "UNAUTHORIZED";
            case 403 -> "FORBIDDEN";
            case 404 -> "NOT_FOUND";
            case 405 -> "METHOD_NOT_ALLOWED";
            case 409 -> "CONFLICT";
            case 429 -> "RATE_LIMITED";
            default -> status.is4xxClientError() ? "REQUEST_REJECTED" : "INTERNAL_ERROR";
        };
    }

    private static String defaultMessageFor(HttpStatusCode status) {
        return switch (status.value()) {
            case 400 -> "Request is malformed or invalid.";
            case 401 -> "Authentication is required.";
            case 403 -> "Request is forbidden.";
            case 404 -> "Resource not found.";
            case 405 -> "HTTP method not allowed for this resource.";
            case 409 -> "The request conflicts with the current state.";
            case 429 -> "Too many requests. Try again later.";
            default -> status.is4xxClientError() ? "The request was rejected." : "An unexpected error occurred.";
        };
    }

    private static HttpStatus statusFor(AuthErrorCode code) {
        return switch (code) {
            case EMAIL_ALREADY_EXISTS, CONFLICT, LAST_SUPER_ADMIN, PRIVILEGE_ESCALATION, ACCOUNT_NOT_SUSPENDED ->
                    HttpStatus.CONFLICT;
            case INVALID_CREDENTIALS, INVALID_REFRESH_TOKEN -> HttpStatus.UNAUTHORIZED;
            case ACCOUNT_NOT_VERIFIED, USER_NOT_ACTIVE, FORBIDDEN, BOOTSTRAP_DISABLED,
                    ACCOUNT_ERASURE_DISABLED, ACCOUNT_ERASURE_IN_PROGRESS, REGISTRATION_CLOSED,
                    REGISTRATION_INVITE_REQUIRED, REGISTRATION_INVITE_INVALID -> HttpStatus.FORBIDDEN;
            case DURABLE_RECORDING_UNAVAILABLE, EMAIL_DELIVERY_UNAVAILABLE -> HttpStatus.SERVICE_UNAVAILABLE;
            case INVALID_VERIFICATION_TOKEN, INVALID_RESET_TOKEN, WEAK_PASSWORD, PASSWORD_TOO_LONG, INVALID_ADMIN_ACTION,
                    CURRENT_PASSWORD_INCORRECT, PASSWORD_UNCHANGED -> HttpStatus.BAD_REQUEST;
            case USER_NOT_FOUND, SESSION_NOT_FOUND -> HttpStatus.NOT_FOUND;
            case RATE_LIMITED -> HttpStatus.TOO_MANY_REQUESTS;
        };
    }
}
