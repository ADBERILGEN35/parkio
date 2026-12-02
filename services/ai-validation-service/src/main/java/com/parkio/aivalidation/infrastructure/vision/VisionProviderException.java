package com.parkio.aivalidation.infrastructure.vision;

/**
 * Vision provider call failed. {@link Category} and {@link #errorType()} feed the error
 * metrics; the classifier always fails closed (UNCERTAIN) on this exception. Messages never
 * contain API keys, request URLs, prompts, or image data.
 */
public class VisionProviderException extends RuntimeException {

    public enum Category {
        TIMEOUT,
        HTTP_429,
        HTTP_4XX,
        HTTP_5XX,
        MALFORMED_RESPONSE,
        MAX_TOKENS,
        REFUSAL,
        UNAVAILABLE
    }

    private final Category category;
    private final String errorType;

    public VisionProviderException(Category category, String message) {
        super(message);
        this.category = category;
        this.errorType = null;
    }

    public VisionProviderException(Category category, String message, Throwable cause) {
        this(category, null, message, cause);
    }

    /**
     * @param errorType the provider's own type for an HTTP error response, such as the Claude
     *                  API's {@code authentication_error}, or {@code null} when there is none
     */
    public VisionProviderException(Category category, String errorType, String message, Throwable cause) {
        super(message, cause);
        this.category = category;
        this.errorType = errorType;
    }

    public Category category() {
        return category;
    }

    /**
     * The provider's error type, or {@code null}. Only the Claude client sets it today;
     * {@link VisionMetrics} maps it onto a bounded {@code error_type} tag.
     */
    public String errorType() {
        return errorType;
    }
}
