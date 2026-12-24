package com.parkio.gateway.presentation.waitlist;

import com.parkio.gateway.application.waitlist.WaitlistAdmissionsDisabledException;
import com.parkio.gateway.application.waitlist.WaitlistConsentException;
import com.parkio.gateway.application.waitlist.WaitlistConsentTimestampException;
import com.parkio.gateway.application.waitlist.WaitlistEmailDeliveryException;
import com.parkio.gateway.application.waitlist.WaitlistEntryAlreadyWithdrawnException;
import com.parkio.gateway.application.waitlist.WaitlistEntryNotFoundException;
import com.parkio.gateway.application.waitlist.WaitlistExportFilterException;
import com.parkio.gateway.application.waitlist.WaitlistFullNameException;
import com.parkio.gateway.application.waitlist.WaitlistRateLimitExceededException;
import com.parkio.gateway.application.waitlist.WaitlistTokenException;
import com.parkio.gateway.shared.ApiError;
import com.parkio.gateway.shared.GatewayHeaders;
import java.time.Clock;
import java.time.Duration;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.validation.FieldError;
import org.springframework.web.bind.support.WebExchangeBindException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.server.ServerWebExchange;
import reactor.core.publisher.Mono;

@RestControllerAdvice(assignableTypes = {WaitlistController.class, WaitlistAdminRemovalController.class})
public class WaitlistExceptionHandler {

    private final Clock clock;

    public WaitlistExceptionHandler(Clock clock) {
        this.clock = clock;
    }

    @ExceptionHandler(WebExchangeBindException.class)
    public Mono<ApiError> validation(WebExchangeBindException ex, ServerWebExchange exchange) {
        exchange.getResponse().setStatusCode(HttpStatus.BAD_REQUEST);
        boolean consentField = ex.getFieldErrors().stream()
                .map(FieldError::getField)
                .anyMatch("consentTimestamp"::equals);
        boolean emailField = ex.getFieldErrors().stream()
                .map(FieldError::getField)
                .anyMatch("email"::equals);
        boolean consentVersionField = ex.getFieldErrors().stream()
                .map(FieldError::getField)
                .anyMatch("consentTextVersion"::equals);
        if (consentVersionField && !emailField && !consentField) {
            return Mono.just(error(
                    exchange,
                    "WAITLIST_CONSENT_VERSION_INVALID",
                    "Waitlist consent text version is missing or not a registered version."));
        }
        if (consentField && !emailField) {
            return Mono.just(error(
                    exchange,
                    "WAITLIST_CONSENT_TIMESTAMP_INVALID",
                    "Waitlist consent timestamp is missing or outside the accepted time window."));
        }
        if (emailField) {
            return Mono.just(error(exchange, "VALIDATION_ERROR", "Waitlist request is invalid."));
        }
        return Mono.just(error(exchange, "VALIDATION_ERROR", "Waitlist request is invalid."));
    }

    @ExceptionHandler(WaitlistConsentTimestampException.class)
    public Mono<ApiError> consentTimestamp(ServerWebExchange exchange) {
        exchange.getResponse().setStatusCode(HttpStatus.BAD_REQUEST);
        return Mono.just(error(
                exchange,
                "WAITLIST_CONSENT_TIMESTAMP_INVALID",
                "Waitlist consent timestamp is missing or outside the accepted time window."));
    }

    @ExceptionHandler(WaitlistConsentException.class)
    public Mono<ApiError> consent(WaitlistConsentException ex, ServerWebExchange exchange) {
        exchange.getResponse().setStatusCode(HttpStatus.BAD_REQUEST);
        String code = ex.code();
        String message = "WAITLIST_CONSENT_REQUIRED".equals(code)
                ? "Waitlist consent is required."
                : "Waitlist consent text version is missing or not a registered version.";
        return Mono.just(error(exchange, code, message));
    }

    @ExceptionHandler(WaitlistFullNameException.class)
    public Mono<ApiError> fullName(WaitlistFullNameException ex, ServerWebExchange exchange) {
        exchange.getResponse().setStatusCode(HttpStatus.BAD_REQUEST);
        String code = ex.code();
        String message = "WAITLIST_FULL_NAME_REQUIRED".equals(code)
                ? "Full name is required."
                : "Full name is invalid.";
        return Mono.just(error(exchange, code, message));
    }

    @ExceptionHandler(WaitlistRateLimitExceededException.class)
    public Mono<ApiError> rateLimit(WaitlistRateLimitExceededException ex, ServerWebExchange exchange) {
        exchange.getResponse().setStatusCode(HttpStatus.TOO_MANY_REQUESTS);
        // The same answer as every other 429 of the API: the apps wait this long before retrying.
        Duration retryAfter = ex.retryAfter();
        if (retryAfter != null) {
            exchange.getResponse().getHeaders().set(HttpHeaders.RETRY_AFTER,
                    Long.toString(Math.max(1, retryAfter.toSeconds())));
        }
        // Same code for both limits; only the text differs, so a confirm or unsubscribe is not told
        // it submitted too often.
        String message = ex.tokenAttempt()
                ? "Too many requests. Try again later."
                : "Too many waitlist submissions. Try again later.";
        return Mono.just(error(exchange, "RATE_LIMITED", message));
    }

    @ExceptionHandler(WaitlistAdmissionsDisabledException.class)
    public Mono<ApiError> admissionsDisabled(ServerWebExchange exchange) {
        exchange.getResponse().setStatusCode(HttpStatus.SERVICE_UNAVAILABLE);
        return Mono.just(error(
                exchange,
                "WAITLIST_ADMISSIONS_DISABLED",
                "Waitlist registration is temporarily unavailable. Please try again later."));
    }

    @ExceptionHandler(WaitlistExportFilterException.class)
    public Mono<ApiError> exportFilter(WaitlistExportFilterException ex, ServerWebExchange exchange) {
        exchange.getResponse().setStatusCode(HttpStatus.BAD_REQUEST);
        return Mono.just(error(exchange, "WAITLIST_EXPORT_FILTER_INVALID", ex.getMessage()));
    }

    @ExceptionHandler(WaitlistTokenException.class)
    public Mono<ApiError> token(ServerWebExchange exchange) {
        exchange.getResponse().setStatusCode(HttpStatus.BAD_REQUEST);
        return Mono.just(error(exchange, "WAITLIST_TOKEN_INVALID", "Waitlist token is invalid or expired."));
    }

    @ExceptionHandler(WaitlistEmailDeliveryException.class)
    public Mono<ApiError> delivery(ServerWebExchange exchange) {
        // Durable pending row remains; client may retry. Do not claim confirmed delivery.
        exchange.getResponse().setStatusCode(HttpStatus.SERVICE_UNAVAILABLE);
        return Mono.just(error(
                exchange,
                "WAITLIST_EMAIL_DELIVERY_FAILED",
                "Waitlist signup was saved but confirmation email could not be sent. Please try again."));
    }

    @ExceptionHandler(WaitlistEntryNotFoundException.class)
    public Mono<ApiError> entryNotFound(ServerWebExchange exchange) {
        exchange.getResponse().setStatusCode(HttpStatus.NOT_FOUND);
        return Mono.just(error(exchange, "WAITLIST_ENTRY_NOT_FOUND", "Waitlist entry not found."));
    }

    @ExceptionHandler(WaitlistEntryAlreadyWithdrawnException.class)
    public Mono<ApiError> entryAlreadyWithdrawn(ServerWebExchange exchange) {
        exchange.getResponse().setStatusCode(HttpStatus.CONFLICT);
        return Mono.just(error(
                exchange, "WAITLIST_ENTRY_ALREADY_WITHDRAWN", "Waitlist entry was already withdrawn."));
    }

    private ApiError error(ServerWebExchange exchange, String code, String message) {
        String correlationId = (String) exchange.getAttributes().get(GatewayHeaders.CORRELATION_ID_ATTRIBUTE);
        return new ApiError(code, message, correlationId, clock.instant());
    }
}
