package com.parkio.analytics.presentation;

import com.parkio.analytics.domain.exception.AnalyticsErrorCode;
import com.parkio.analytics.domain.exception.AnalyticsException;
import com.parkio.platform.api.ApiError;
import java.time.Clock;
import java.time.LocalDate;
import java.util.List;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.HttpRequestMethodNotSupportedException;
import org.springframework.web.bind.MissingServletRequestParameterException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;
import org.springframework.web.servlet.NoHandlerFoundException;
import org.springframework.web.servlet.resource.NoResourceFoundException;

/**
 * Maps domain {@link AnalyticsException}s, request errors and infrastructure errors
 * to consistent API error bodies (ai-context/04). HTTP status lives here — the
 * domain stays HTTP-free. Internal details are never leaked to clients.
 */
@RestControllerAdvice
public class GlobalExceptionHandler {

    private static final Logger log = LoggerFactory.getLogger(GlobalExceptionHandler.class);

    private final Clock clock;

    public GlobalExceptionHandler(Clock clock) {
        this.clock = clock;
    }

    @ExceptionHandler(AnalyticsException.class)
    public ResponseEntity<ApiError> handleAnalytics(AnalyticsException ex) {
        AnalyticsErrorCode code = ex.errorCode();
        HttpStatus status = statusFor(code);
        ApiError body = ex.field() == null
                ? ApiError.of(code.name(), ex.getMessage(), clock.instant())
                : ApiError.of(code.name(), ex.getMessage(),
                        List.of(new ApiError.FieldError(ex.field(), ex.getMessage())), clock.instant());
        return ResponseEntity.status(status).body(body);
    }

    /** A path or query value of the wrong type; the field names the parameter (e.g. a date that is not yyyy-MM-dd). */
    @ExceptionHandler(MethodArgumentTypeMismatchException.class)
    public ResponseEntity<ApiError> handleTypeMismatch(MethodArgumentTypeMismatchException ex) {
        String expected = LocalDate.class.equals(ex.getRequiredType())
                ? "must be a date in the form yyyy-MM-dd"
                : "has an invalid value";
        ApiError body = ApiError.of("MALFORMED_REQUEST", "Request parameters are malformed or missing.",
                List.of(new ApiError.FieldError(ex.getName(), expected)), clock.instant());
        return ResponseEntity.badRequest().body(body);
    }

    /** Missing params or an unreadable body. */
    @ExceptionHandler({
            MissingServletRequestParameterException.class,
            HttpMessageNotReadableException.class
    })
    public ResponseEntity<ApiError> handleBadParam(Exception ex) {
        ApiError body = ApiError.of("MALFORMED_REQUEST", "Request parameters are malformed or missing.", clock.instant());
        return ResponseEntity.badRequest().body(body);
    }

    /** Database constraint violation (e.g. a duplicate source-event race). */
    @ExceptionHandler(DataIntegrityViolationException.class)
    public ResponseEntity<ApiError> handleDataIntegrity(DataIntegrityViolationException ex) {
        log.warn("Data integrity violation: {}", ex.getMostSpecificCause().getMessage());
        ApiError body = ApiError.of("CONFLICT", "The request conflicts with existing data.", clock.instant());
        return ResponseEntity.status(HttpStatus.CONFLICT).body(body);
    }

    /** A path this service does not serve (for example a client newer than the deployed service). */
    @ExceptionHandler({NoResourceFoundException.class, NoHandlerFoundException.class})
    public ResponseEntity<ApiError> handleNotFound(Exception ex) {
        log.debug("No handler: {}", ex.getMessage());
        return ResponseEntity.status(HttpStatus.NOT_FOUND)
                .body(ApiError.of("NOT_FOUND", "Resource not found.", clock.instant()));
    }

    /** Wrong HTTP verb on a known path. */
    @ExceptionHandler(HttpRequestMethodNotSupportedException.class)
    public ResponseEntity<ApiError> handleMethodNotAllowed(HttpRequestMethodNotSupportedException ex) {
        return ResponseEntity.status(HttpStatus.METHOD_NOT_ALLOWED)
                .body(ApiError.of("METHOD_NOT_ALLOWED", "HTTP method not allowed for this resource.",
                        clock.instant()));
    }

    /** Catch-all: anything unmapped becomes a consistent 500 with no leaked detail. */
    @ExceptionHandler(Exception.class)
    public ResponseEntity<ApiError> handleUnexpected(Exception ex) {
        log.error("Unexpected error handling request", ex);
        ApiError body = ApiError.of("INTERNAL_ERROR", "An unexpected error occurred.", clock.instant());
        return ResponseEntity.status(HttpStatus.INTERNAL_SERVER_ERROR).body(body);
    }

    private static HttpStatus statusFor(AnalyticsErrorCode code) {
        return switch (code) {
            case MISSING_USER_ID -> HttpStatus.UNAUTHORIZED;
            case FORBIDDEN -> HttpStatus.FORBIDDEN;
            case DATE_RANGE_INVERTED, DATE_RANGE_TOO_LONG -> HttpStatus.BAD_REQUEST;
        };
    }
}
