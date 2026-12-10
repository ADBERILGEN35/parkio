package com.parkio.user.presentation;

import com.parkio.user.domain.exception.InvalidFieldException;
import com.parkio.user.domain.exception.UserErrorCode;
import com.parkio.user.domain.exception.UserException;
import com.parkio.platform.api.ApiError;
import java.time.Clock;
import java.util.List;
import java.util.Set;
import org.hibernate.exception.ConstraintViolationException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.dao.OptimisticLockingFailureException;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.HttpMediaTypeNotSupportedException;
import org.springframework.web.HttpRequestMethodNotSupportedException;
import org.springframework.web.bind.MethodArgumentNotValidException;
import org.springframework.web.bind.MissingServletRequestParameterException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;
import org.springframework.web.servlet.resource.NoResourceFoundException;

/**
 * Maps domain {@link UserException}s, validation failures and infrastructure
 * errors to consistent API error bodies (ai-context/04). HTTP status lives here —
 * the domain stays HTTP-free. Internal details are never leaked to clients.
 */
@RestControllerAdvice
public class GlobalExceptionHandler {

    private static final Logger log = LoggerFactory.getLogger(GlobalExceptionHandler.class);

    private final Clock clock;

    public GlobalExceptionHandler(Clock clock) {
        this.clock = clock;
    }

    @ExceptionHandler(UserException.class)
    public ResponseEntity<ApiError> handleUser(UserException ex) {
        UserErrorCode code = ex.errorCode();
        HttpStatus status = statusFor(code);
        ApiError body = ApiError.of(code.name(), ex.getMessage(), clock.instant());
        return ResponseEntity.status(status).body(body);
    }

    @ExceptionHandler(MethodArgumentNotValidException.class)
    public ResponseEntity<ApiError> handleValidation(MethodArgumentNotValidException ex) {
        List<ApiError.FieldError> fieldErrors = ex.getBindingResult().getFieldErrors().stream()
                .map(error -> new ApiError.FieldError(error.getField(), error.getDefaultMessage()))
                .toList();
        ApiError body = ApiError.of("VALIDATION_FAILED", "Request validation failed.", fieldErrors, clock.instant());
        return ResponseEntity.badRequest().body(body);
    }

    /** Unreadable / malformed request body (e.g. invalid JSON, bad enum value). */
    @ExceptionHandler(HttpMessageNotReadableException.class)
    public ResponseEntity<ApiError> handleUnreadable(HttpMessageNotReadableException ex) {
        ApiError body = ApiError.of("MALFORMED_REQUEST", "Request body is malformed or unreadable.", clock.instant());
        return ResponseEntity.badRequest().body(body);
    }

    /** A field rule checked against the stored value (phone, plate): the same answer as bean validation. */
    @ExceptionHandler(InvalidFieldException.class)
    public ResponseEntity<ApiError> handleInvalidField(InvalidFieldException ex) {
        ApiError body = ApiError.of("VALIDATION_FAILED", "Request validation failed.",
                List.of(new ApiError.FieldError(ex.field(), ex.getMessage())), clock.instant());
        return ResponseEntity.badRequest().body(body);
    }

    /** Domain invariant breached at the boundary (e.g. out-of-range value). */
    @ExceptionHandler(IllegalArgumentException.class)
    public ResponseEntity<ApiError> handleIllegalArgument(IllegalArgumentException ex) {
        ApiError body = ApiError.of("INVALID_REQUEST", ex.getMessage(), clock.instant());
        return ResponseEntity.badRequest().body(body);
    }

    /** Missing or mistyped query/path parameters, e.g. a path id that is not a UUID. */
    @ExceptionHandler({MissingServletRequestParameterException.class, MethodArgumentTypeMismatchException.class})
    public ResponseEntity<ApiError> handleBadParameter(Exception ex) {
        ApiError body = ApiError.of("MALFORMED_REQUEST", "Request is malformed or missing parameters.",
                clock.instant());
        return ResponseEntity.badRequest().body(body);
    }

    /** No handler for the path (also a property-disabled controller). Must stay 404. */
    @ExceptionHandler(NoResourceFoundException.class)
    public ResponseEntity<ApiError> handleNoResource(NoResourceFoundException ex) {
        return ResponseEntity.status(HttpStatus.NOT_FOUND)
                .body(ApiError.of("NOT_FOUND", "Resource not found.", clock.instant()));
    }

    @ExceptionHandler(HttpRequestMethodNotSupportedException.class)
    public ResponseEntity<ApiError> handleMethodNotAllowed(HttpRequestMethodNotSupportedException ex) {
        Set<HttpMethod> supported = ex.getSupportedHttpMethods();
        return ResponseEntity.status(HttpStatus.METHOD_NOT_ALLOWED)
                .allow(supported == null ? new HttpMethod[0] : supported.toArray(HttpMethod[]::new))
                .body(ApiError.of("METHOD_NOT_ALLOWED", "HTTP method not allowed for this resource.",
                        clock.instant()));
    }

    @ExceptionHandler(HttpMediaTypeNotSupportedException.class)
    public ResponseEntity<ApiError> handleUnsupportedMediaType(HttpMediaTypeNotSupportedException ex) {
        return ResponseEntity.status(HttpStatus.UNSUPPORTED_MEDIA_TYPE)
                .body(ApiError.of("UNSUPPORTED_MEDIA_TYPE", "Content type not supported.", clock.instant()));
    }

    /**
     * A concurrent write (another device, or the Smart Return scheduler claiming the same preferences row)
     * changed the row first; the caller may reload and retry.
     */
    @ExceptionHandler(OptimisticLockingFailureException.class)
    public ResponseEntity<ApiError> handleOptimisticConflict(OptimisticLockingFailureException ex) {
        log.info("Optimistic locking conflict: {}", ex.getClass().getSimpleName());
        ApiError body = ApiError.of("CONFLICT", "The resource was changed by another request. Reload and retry.",
                clock.instant());
        return ResponseEntity.status(HttpStatus.CONFLICT).body(body);
    }

    /** Database constraint violation (e.g. a duplicate-profile race). */
    @ExceptionHandler(DataIntegrityViolationException.class)
    public ResponseEntity<ApiError> handleDataIntegrity(DataIntegrityViolationException ex) {
        // The database message repeats the row's key values (for places: coordinates), so only the name.
        log.warn("Data integrity violation: constraint={}", constraintName(ex));
        ApiError body = ApiError.of("CONFLICT", "The request conflicts with existing data.", clock.instant());
        return ResponseEntity.status(HttpStatus.CONFLICT).body(body);
    }

    /** Catch-all: anything unmapped becomes a consistent 500 with no leaked detail. */
    @ExceptionHandler(Exception.class)
    public ResponseEntity<ApiError> handleUnexpected(Exception ex) {
        log.error("Unexpected error handling request", ex);
        ApiError body = ApiError.of("INTERNAL_ERROR", "An unexpected error occurred.", clock.instant());
        return ResponseEntity.status(HttpStatus.INTERNAL_SERVER_ERROR).body(body);
    }

    private static String constraintName(Throwable failure) {
        for (Throwable current = failure; current != null; current = current.getCause()) {
            if (current instanceof ConstraintViolationException violation) {
                return violation.getConstraintName();
            }
        }
        return null;
    }

    private static HttpStatus statusFor(UserErrorCode code) {
        return switch (code) {
            case PROFILE_NOT_FOUND, SAVED_PLACE_NOT_FOUND, SAVED_PLACES_DISABLED, SMART_RETURN_DISABLED,
                    FAVOURITES_DISABLED, FAVOURITE_PARKING_NOT_FOUND, FAVOURITE_DESTINATION_NOT_FOUND,
                    RECENTS_DISABLED, RECENT_DESTINATION_NOT_FOUND, RECENT_PARKING_NOT_FOUND
                    -> HttpStatus.NOT_FOUND;
            case PROFILE_ALREADY_EXISTS, SAVED_PLACE_CONFLICT, SAVED_PLACE_LIMIT_EXCEEDED,
                    FAVOURITE_CONFLICT, FAVOURITE_LIMIT_EXCEEDED
                    -> HttpStatus.CONFLICT;
            case MISSING_USER_ID -> HttpStatus.UNAUTHORIZED;
            case PROFILE_BUSY -> HttpStatus.SERVICE_UNAVAILABLE;
            case UNSUPPORTED_FAVOURITE_TARGET, INVALID_RECENT_DESTINATION, INVALID_RECENT_PARKING_TARGET,
                    UNSUPPORTED_RECENT_PARKING_TARGET
                    -> HttpStatus.BAD_REQUEST;
        };
    }
}
