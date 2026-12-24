package com.parkio.media.presentation;

import com.parkio.media.application.port.MediaStoragePort;
import com.parkio.media.domain.exception.MediaErrorCode;
import com.parkio.media.domain.exception.MediaException;
import com.parkio.media.infrastructure.idempotency.IdempotencyException;
import com.parkio.media.infrastructure.storage.MediaStorageException;
import com.parkio.platform.api.ApiError;
import java.time.Clock;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataAccessException;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.orm.ObjectOptimisticLockingFailureException;
import org.springframework.web.HttpMediaTypeNotSupportedException;
import org.springframework.web.HttpRequestMethodNotSupportedException;
import org.springframework.web.bind.MissingServletRequestParameterException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;
import org.springframework.web.multipart.MaxUploadSizeExceededException;
import org.springframework.web.multipart.MultipartException;
import org.springframework.web.multipart.support.MissingServletRequestPartException;
import org.springframework.web.servlet.resource.NoResourceFoundException;

/**
 * Maps domain {@link MediaException}s, multipart/validation failures and
 * infrastructure errors to consistent API error bodies (ai-context/04). HTTP status
 * lives here — the domain stays HTTP-free. Internal details are never leaked.
 */
@RestControllerAdvice
public class GlobalExceptionHandler {

    private static final Logger log = LoggerFactory.getLogger(GlobalExceptionHandler.class);

    /** Sent with every 503 SERVICE_UNAVAILABLE: an upload slot frees up, or a storage hiccup passes, within seconds. */
    private static final String RETRY_AFTER_SECONDS = "5";

    private final Clock clock;

    public GlobalExceptionHandler(Clock clock) {
        this.clock = clock;
    }

    @ExceptionHandler(MediaException.class)
    public ResponseEntity<ApiError> handleMedia(MediaException ex) {
        MediaErrorCode code = ex.errorCode();
        ResponseEntity.BodyBuilder response = ResponseEntity.status(statusFor(code));
        if (code == MediaErrorCode.SERVICE_UNAVAILABLE) {
            response.header(HttpHeaders.RETRY_AFTER, RETRY_AFTER_SECONDS);
        }
        // Whole seconds, rounded up: a caller that waits as told is not refused once more.
        ex.retryAfter().ifPresent(wait -> response.header(HttpHeaders.RETRY_AFTER,
                Long.toString(Math.max(1, wait.plusNanos(999_999_999).toSeconds()))));
        return response.body(ApiError.of(code.name(), ex.getMessage(), clock.instant()));
    }

    @ExceptionHandler(IdempotencyException.class)
    public ResponseEntity<ApiError> handleIdempotency(IdempotencyException ex) {
        HttpStatus status = "IDEMPOTENCY_KEY_CONFLICT".equals(ex.code())
                        || "IDEMPOTENCY_REQUEST_IN_PROGRESS".equals(ex.code())
                ? HttpStatus.CONFLICT
                : HttpStatus.BAD_REQUEST;
        return ResponseEntity.status(status)
                .body(ApiError.of(ex.code(), ex.getMessage(), clock.instant()));
    }

    /** Missing multipart {@code file} part. */
    @ExceptionHandler(MissingServletRequestPartException.class)
    public ResponseEntity<ApiError> handleMissingPart(MissingServletRequestPartException ex) {
        ApiError body = ApiError.of("MALFORMED_REQUEST", "Required upload part 'file' is missing.", clock.instant());
        return ResponseEntity.badRequest().body(body);
    }

    /**
     * A request that cannot be read: a missing parameter, an id or number of the wrong form, a
     * body that is not multipart or not valid JSON.
     */
    @ExceptionHandler({
            MissingServletRequestParameterException.class,
            MethodArgumentTypeMismatchException.class,
            MultipartException.class,
            HttpMessageNotReadableException.class
    })
    public ResponseEntity<ApiError> handleMalformed(Exception ex) {
        ApiError body = ApiError.of("MALFORMED_REQUEST", "Request is malformed or missing parameters.", clock.instant());
        return ResponseEntity.badRequest().body(body);
    }

    /** No such path. */
    @ExceptionHandler(NoResourceFoundException.class)
    public ResponseEntity<ApiError> handleNoResource(NoResourceFoundException ex) {
        return ResponseEntity.status(HttpStatus.NOT_FOUND)
                .body(ApiError.of("NOT_FOUND", "Resource not found.", clock.instant()));
    }

    /** A method the path does not take. */
    @ExceptionHandler(HttpRequestMethodNotSupportedException.class)
    public ResponseEntity<ApiError> handleMethodNotAllowed(HttpRequestMethodNotSupportedException ex) {
        return ResponseEntity.status(HttpStatus.METHOD_NOT_ALLOWED)
                .body(ApiError.of("METHOD_NOT_ALLOWED", "HTTP method not allowed for this resource.",
                        clock.instant()));
    }

    /** A body sent as something other than JSON: the request is malformed, not a server failure. */
    @ExceptionHandler(HttpMediaTypeNotSupportedException.class)
    public ResponseEntity<ApiError> handleUnsupportedMediaType(HttpMediaTypeNotSupportedException ex) {
        return ResponseEntity.status(HttpStatus.UNSUPPORTED_MEDIA_TYPE)
                .body(ApiError.of("MALFORMED_REQUEST", "Request body must be sent as application/json.",
                        clock.instant()));
    }

    /**
     * The object store failed or could not be reached. Nothing about the request was wrong and
     * no media was created, so the caller may send it again.
     */
    @ExceptionHandler({MediaStorageException.class, MediaStoragePort.WriteNotAppliedException.class})
    public ResponseEntity<ApiError> handleStorage(RuntimeException ex) {
        log.error("Media storage failure", ex);
        return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE)
                .header(HttpHeaders.RETRY_AFTER, RETRY_AFTER_SECONDS)
                .body(ApiError.of("SERVICE_UNAVAILABLE",
                        "Media storage is unavailable right now. Please try again shortly.", clock.instant()));
    }

    /** Container-level upload size cap exceeded (belt-and-suspenders with the app check). */
    @ExceptionHandler(MaxUploadSizeExceededException.class)
    public ResponseEntity<ApiError> handleMaxSize(MaxUploadSizeExceededException ex) {
        ApiError body = ApiError.of("FILE_TOO_LARGE", "Uploaded file exceeds the maximum size.", clock.instant());
        return ResponseEntity.status(HttpStatus.PAYLOAD_TOO_LARGE).body(body);
    }

    /** Two writes to one media row at once: a constraint violation, or an update that lost to another. */
    @ExceptionHandler({DataIntegrityViolationException.class, ObjectOptimisticLockingFailureException.class})
    public ResponseEntity<ApiError> handleDataIntegrity(DataAccessException ex) {
        log.warn("Conflicting write: {}", ex.getMostSpecificCause().getMessage());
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

    private static HttpStatus statusFor(MediaErrorCode code) {
        return switch (code) {
            case MEDIA_NOT_FOUND -> HttpStatus.NOT_FOUND;
            case DUPLICATE_MEDIA, MEDIA_IN_USE -> HttpStatus.CONFLICT;
            case UNSUPPORTED_MEDIA_TYPE -> HttpStatus.UNSUPPORTED_MEDIA_TYPE;
            case FILE_TOO_LARGE -> HttpStatus.PAYLOAD_TOO_LARGE;
            case EMPTY_FILE, INVALID_CLAIMED_REGION -> HttpStatus.BAD_REQUEST;
            case INVALID_IMAGE, PROGRESSIVE_IMAGE_TOO_LARGE, IMAGE_TOO_SMALL -> HttpStatus.UNPROCESSABLE_ENTITY;
            case MISSING_USER_ID -> HttpStatus.UNAUTHORIZED;
            case ACCOUNT_ERASED -> HttpStatus.FORBIDDEN;
            case MEDIA_INFECTED -> HttpStatus.UNPROCESSABLE_ENTITY;
            case MEDIA_SCAN_UNAVAILABLE, SERVICE_UNAVAILABLE -> HttpStatus.SERVICE_UNAVAILABLE;
            case MEDIA_QUOTA_EXCEEDED, RATE_LIMITED -> HttpStatus.TOO_MANY_REQUESTS;
        };
    }
}
