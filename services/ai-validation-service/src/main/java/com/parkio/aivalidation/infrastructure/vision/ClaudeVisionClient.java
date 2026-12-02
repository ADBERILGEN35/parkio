package com.parkio.aivalidation.infrastructure.vision;

import com.anthropic.client.AnthropicClient;
import com.anthropic.client.okhttp.AnthropicOkHttpClient;
import com.anthropic.core.JsonValue;
import com.anthropic.core.LogLevel;
import com.anthropic.core.Timeout;
import com.anthropic.errors.AnthropicException;
import com.anthropic.errors.AnthropicInvalidDataException;
import com.anthropic.errors.AnthropicIoException;
import com.anthropic.errors.AnthropicRetryableException;
import com.anthropic.errors.AnthropicServiceException;
import com.anthropic.models.ErrorType;
import com.anthropic.models.messages.Base64ImageSource;
import com.anthropic.models.messages.ContentBlock;
import com.anthropic.models.messages.ContentBlockParam;
import com.anthropic.models.messages.JsonOutputFormat;
import com.anthropic.models.messages.Message;
import com.anthropic.models.messages.MessageCreateParams;
import com.anthropic.models.messages.OutputConfig;
import com.anthropic.models.messages.StopReason;
import com.anthropic.models.messages.TextBlock;
import com.anthropic.models.messages.Usage;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.aivalidation.infrastructure.config.VisionProperties;
import java.io.IOException;
import java.time.Duration;
import java.util.Base64;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.Set;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Claude-backed {@link VisionProviderClient} on the official Anthropic Java SDK (Messages
 * API): sends the vision JPEG rendition (base64) followed by the shared Parkio prompt
 * ({@link GeminiVisionClient#promptWithRegion}) and parses the schema-constrained JSON
 * verdict exactly like the Gemini client. SDK types stay inside this class
 * (ai-context/01: no provider types leak to the domain). With this provider enabled the
 * photo rendition is sent to Anthropic (US) for analysis.
 *
 * <p>Safety/ops properties:
 * <ul>
 *   <li>API key sent only as the {@code X-Api-Key} header — never in the URL, never
 *       logged; SDK logging is forced off.</li>
 *   <li>Structured output via {@code output_config.format} (JSON schema, enum-constrained
 *       verdict, {@code additionalProperties: false}) plus {@code output_config.effort}.
 *       No sampling parameters, no prefill and no explicit thinking setting; thinking
 *       blocks in the response are skipped and only the text block is parsed.</li>
 *   <li>One retry policy: the SDK's own retries are off; this class makes at most
 *       {@code maxRetries} extra attempts for 429, 5xx (including 529 overloaded) and
 *       timeouts, honouring {@code Retry-After} up to a small cap. Everything else fails
 *       fast, including a 429 for a reached spend limit, which retries cannot fix.</li>
 *   <li>An HTTP error response is logged once per photo at WARN with its status, API error
 *       type, error code and request id (never the key or the API's message text), and the
 *       error type travels on the exception into the {@code error_type} metric tag.</li>
 *   <li>{@code stop_reason} {@code refusal} → REFUSAL, {@code max_tokens} → MAX_TOKENS.
 *       Any unresolved failure throws {@link VisionProviderException}; the classifier
 *       fails closed (UNCERTAIN → PENDING_REVIEW), never LIKELY_PARKING.</li>
 * </ul>
 */
public class ClaudeVisionClient implements VisionProviderClient, AutoCloseable {

    private static final Logger log = LoggerFactory.getLogger(ClaudeVisionClient.class);

    /**
     * {@code error.details.error_code} of the 429 the Messages API returns once the usage
     * tier's monthly spend limit is reached. It has no {@code retry-after}, and retries fail
     * until the limit is raised, so it is handled like any other non-retryable 4xx.
     */
    static final String SPEND_LIMIT_REACHED = "enforced_spend_limit_reached";

    /**
     * The SDK would send the key as {@code Authorization: Bearer}; with this header set it
     * sends the key only here, the same request shape as a plain API call.
     */
    static final String API_KEY_HEADER = "X-Api-Key";

    static final Set<String> EFFORTS = Set.of("low", "medium", "high", "xhigh", "max");

    /**
     * Same fields and enums as the Gemini schema. Structured outputs need
     * {@code additionalProperties: false} on every object and do not support numeric
     * bounds, so the confidence scale is stated in its {@code description} (the 0.70
     * accept/reject thresholds assume 0 to 1) and the range is checked while parsing.
     */
    static final String RESPONSE_SCHEMA_JSON = """
            {
              "type": "object",
              "properties": {
                "verdict": {
                  "type": "string",
                  "enum": ["LIKELY_PARKING", "UNCERTAIN", "NOT_A_PARKING_SPOT"]
                },
                "confidence": {
                  "type": "number",
                  "description": "Confidence in the verdict, a number from 0.0 (none) to 1.0 (certain); never a percentage."
                },
                "reasonCode": {
                  "type": "string",
                  "enum": ["CLEAR_USABLE_SPACE", "POSSIBLE_SPACE_UNCERTAIN_WIDTH",
                           "POSSIBLE_SPACE_UNCLEAR_ACCESS", "NEARBY_BARRIER_NOT_BLOCKING_TARGET",
                           "TARGET_PHYSICALLY_BLOCKED", "NO_PLAUSIBLE_SPACE",
                           "LEGALITY_UNCERTAIN", "CLEARLY_RESTRICTED_AREA",
                           "TOO_DARK_OR_BLURRY", "SCREENSHOT_OR_SYNTHETIC",
                           "UNRELATED_SUBJECT", "INDOOR_SCENE", "SELFIE_OR_PERSONAL_PHOTO",
                           "FOOD_OR_RANDOM_OBJECT", "NO_ROAD_OR_PARKING_CONTEXT",
                           "IMAGE_TOO_DARK", "IMAGE_TOO_BLURRY", "IMAGE_CORRUPTED",
                           "UNUSABLE_IMAGE", "WHOLE_IMAGE_NO_REGION", "OTHER"]
                },
                "claimedRegionAssessment": {
                  "type": "string",
                  "enum": ["FREE", "BLOCKED", "UNCERTAIN"]
                },
                "vehicleFitEstimate": {
                  "type": "string",
                  "enum": ["FITS", "TIGHT", "UNCERTAIN", "TOO_SMALL"]
                },
                "obstructionAssessment": {
                  "type": "string",
                  "enum": ["NONE_IN_TARGET", "PARTIAL_IN_TARGET", "BLOCKING_TARGET", "NEARBY_ONLY"]
                },
                "legalityAccessAssessment": {
                  "type": "string",
                  "enum": ["OK", "UNCERTAIN", "RESTRICTED"]
                }
              },
              "required": ["verdict", "confidence", "reasonCode",
                           "claimedRegionAssessment", "vehicleFitEstimate",
                           "obstructionAssessment", "legalityAccessAssessment"],
              "additionalProperties": false
            }""";

    private final AnthropicClient client;
    private final ObjectMapper objectMapper;
    private final VisionProperties.Claude claude;
    private final OutputConfig outputConfig;

    public ClaudeVisionClient(ObjectMapper objectMapper, VisionProperties properties) {
        this.claude = properties.getClaude();
        if (claude.getApiKey() == null || claude.getApiKey().isBlank()) {
            // Fail closed at startup: a claude-enabled environment without a key must
            // not come up half-configured and silently route everything to review.
            throw new IllegalStateException(
                    "parkio.ai.vision.claude.api-key is required when the claude provider is enabled");
        }
        String effort = claude.getEffort() == null
                ? "" : claude.getEffort().trim().toLowerCase(Locale.ROOT);
        if (!EFFORTS.contains(effort)) {
            throw new IllegalStateException(
                    "parkio.ai.vision.claude.effort must be one of low, medium, high, xhigh, max");
        }
        if (claude.getMaxTokens() < 1) {
            throw new IllegalStateException("parkio.ai.vision.claude.max-tokens must be positive");
        }
        this.objectMapper = objectMapper;
        this.outputConfig = OutputConfig.builder()
                .effort(OutputConfig.Effort.of(effort))
                .format(JsonOutputFormat.builder().schema(responseSchema(objectMapper)).build())
                .build();
        Duration requestTimeout = claude.getRequestTimeout();
        this.client = AnthropicOkHttpClient.builder()
                .apiKey(claude.getApiKey())
                .putHeader(API_KEY_HEADER, claude.getApiKey())
                .baseUrl(claude.getBaseUrl())
                .timeout(Timeout.builder()
                        .connect(claude.getConnectTimeout())
                        .read(requestTimeout)
                        .write(requestTimeout)
                        .request(requestTimeout)
                        .build())
                // Retries live in analyze() so the Retry-After cap and attempt bound apply.
                .maxRetries(0)
                .logLevel(LogLevel.OFF)
                .build();
    }

    @Override
    public String providerId() {
        return "claude";
    }

    @Override
    public String modelId() {
        return claude.getModel();
    }

    @Override
    public VisionAnalysis analyze(byte[] imageBytes, String contentType, ClaimedRegion claimedRegion) {
        MessageCreateParams params = buildParams(imageBytes, contentType, claimedRegion);
        int attempts = Math.max(1, 1 + claude.getMaxRetries());
        VisionProviderException lastRetryable = null;
        for (int attempt = 1; attempt <= attempts; attempt++) {
            try {
                return parse(call(params));
            } catch (VisionProviderException ex) {
                if (!isRetryable(ex.category()) || attempt == attempts) {
                    logErrorResponse(ex, attempt);
                    throw ex;
                }
                lastRetryable = ex;
                pauseBeforeRetry(ex);
            }
        }
        throw lastRetryable; // unreachable; loop either returns or throws
    }

    @Override
    public void close() {
        client.close();
    }

    private MessageCreateParams buildParams(byte[] imageBytes, String contentType,
                                            ClaimedRegion claimedRegion) {
        Base64ImageSource image = Base64ImageSource.builder()
                .mediaType(mediaType(contentType))
                .data(Base64.getEncoder().encodeToString(imageBytes))
                .build();
        return MessageCreateParams.builder()
                .model(claude.getModel())
                .maxTokens(claude.getMaxTokens())
                .outputConfig(outputConfig)
                .addUserMessageOfContentBlockParams(List.of(
                        ContentBlockParam.ofImage(image),
                        ContentBlockParam.ofText(GeminiVisionClient.promptWithRegion(claimedRegion))))
                .build();
    }

    private static Base64ImageSource.MediaType mediaType(String contentType) {
        String normalized = contentType == null
                ? "" : contentType.split(";", 2)[0].trim().toLowerCase(Locale.ROOT);
        return switch (normalized) {
            case "image/jpeg" -> Base64ImageSource.MediaType.IMAGE_JPEG;
            case "image/png" -> Base64ImageSource.MediaType.IMAGE_PNG;
            case "image/webp" -> Base64ImageSource.MediaType.IMAGE_WEBP;
            case "image/gif" -> Base64ImageSource.MediaType.IMAGE_GIF;
            default -> throw new VisionProviderException(VisionProviderException.Category.UNAVAILABLE,
                    "image content type not supported by the provider");
        };
    }

    private static JsonOutputFormat.Schema responseSchema(ObjectMapper objectMapper) {
        JsonNode schema;
        try {
            schema = objectMapper.readTree(RESPONSE_SCHEMA_JSON);
        } catch (IOException e) {
            throw new IllegalStateException("Claude response schema is not valid JSON", e);
        }
        JsonOutputFormat.Schema.Builder builder = JsonOutputFormat.Schema.builder();
        schema.properties().forEach(field ->
                builder.putAdditionalProperty(field.getKey(), JsonValue.fromJsonNode(field.getValue())));
        return builder.build();
    }

    private Message call(MessageCreateParams params) {
        try {
            return client.messages().create(params);
        } catch (AnthropicServiceException ex) {
            int status = ex.statusCode();
            String errorType = errorType(ex);
            if (status == 429 && !SPEND_LIMIT_REACHED.equals(errorCode(ex))) {
                throw new RetryableHttpException(VisionProviderException.Category.HTTP_429, errorType,
                        "provider returned 429", retryAfter(ex), ex);
            }
            if (status == 408) {
                throw new VisionProviderException(VisionProviderException.Category.TIMEOUT, errorType,
                        "provider returned 408", ex);
            }
            if (status >= 500) {
                // 5xx, including 529 overloaded.
                throw new RetryableHttpException(VisionProviderException.Category.HTTP_5XX, errorType,
                        "provider returned " + status, retryAfter(ex), ex);
            }
            if (status >= 400) {
                // Auth, permission, billing or credit, missing model, bad request, and the
                // spend-limit 429: not retryable, and every photo fails alike until fixed.
                throw new VisionProviderException(VisionProviderException.Category.HTTP_4XX, errorType,
                        "provider returned " + status, ex);
            }
            throw new VisionProviderException(VisionProviderException.Category.UNAVAILABLE, errorType,
                    "provider returned " + status, ex);
        } catch (AnthropicIoException | AnthropicRetryableException ex) {
            // Connect/read/request timeout or DNS/socket failure.
            throw new VisionProviderException(VisionProviderException.Category.TIMEOUT,
                    "provider call timed out or was unreachable", ex);
        } catch (AnthropicInvalidDataException ex) {
            throw new VisionProviderException(VisionProviderException.Category.MALFORMED_RESPONSE,
                    "provider response could not be read", ex);
        } catch (AnthropicException ex) {
            throw new VisionProviderException(VisionProviderException.Category.UNAVAILABLE,
                    "provider call failed", ex);
        }
    }

    private VisionAnalysis parse(Message message) {
        String stopReason;
        String text;
        try {
            Optional<StopReason> reason = message.stopReason();
            stopReason = reason.map(StopReason::asString).orElse(null);
            if (reason.isPresent()) {
                if (StopReason.REFUSAL.equals(reason.get())) {
                    throw new VisionProviderException(VisionProviderException.Category.REFUSAL,
                            "provider refused to analyse the image");
                }
                if (StopReason.MAX_TOKENS.equals(reason.get())) {
                    throw new VisionProviderException(VisionProviderException.Category.MAX_TOKENS,
                            "provider response truncated (max_tokens)");
                }
                if (!StopReason.END_TURN.equals(reason.get())) {
                    throw new VisionProviderException(
                            VisionProviderException.Category.MALFORMED_RESPONSE,
                            "provider stop_reason=" + stopReason);
                }
            }
            // Thinking and redacted-thinking blocks come first; the verdict is the text block.
            text = message.content().stream()
                    .map(ContentBlock::text)
                    .flatMap(Optional::stream)
                    .map(TextBlock::text)
                    .findFirst()
                    .orElse(null);
        } catch (AnthropicInvalidDataException ex) {
            throw new VisionProviderException(VisionProviderException.Category.MALFORMED_RESPONSE,
                    "provider response failed validation", ex);
        }
        if (text == null || text.isBlank()) {
            throw new VisionProviderException(VisionProviderException.Category.MALFORMED_RESPONSE,
                    "provider response contained no text block");
        }

        JsonNode verdictJson;
        try {
            verdictJson = objectMapper.readTree(text);
        } catch (IOException e) {
            throw new VisionProviderException(VisionProviderException.Category.MALFORMED_RESPONSE,
                    "provider verdict was not valid JSON", e);
        }
        String verdict = verdictJson.path("verdict").asText(null);
        JsonNode confidenceNode = verdictJson.path("confidence");
        if (verdict == null || !GeminiVisionClient.VALID_VERDICTS.contains(verdict)
                || !confidenceNode.isNumber()) {
            throw new VisionProviderException(VisionProviderException.Category.MALFORMED_RESPONSE,
                    "provider verdict failed validation");
        }
        double confidence = confidenceNode.asDouble();
        if (confidence < 0.0 || confidence > 1.0 || Double.isNaN(confidence)) {
            throw new VisionProviderException(VisionProviderException.Category.MALFORMED_RESPONSE,
                    "provider confidence out of range");
        }
        String reasonCode = verdictJson.path("reasonCode").asText("OTHER");
        if (!GeminiVisionClient.VALID_REASON_CODES.contains(reasonCode)) {
            reasonCode = "OTHER";
        }
        return new VisionAnalysis(
                verdict,
                confidence,
                reasonCode,
                textOrNull(verdictJson, "claimedRegionAssessment"),
                textOrNull(verdictJson, "vehicleFitEstimate"),
                textOrNull(verdictJson, "obstructionAssessment"),
                textOrNull(verdictJson, "legalityAccessAssessment"),
                usage(message),
                stopReason);
    }

    /** Token usage for metrics; a response without readable usage still yields its verdict. */
    private static VisionAnalysis.Usage usage(Message message) {
        try {
            Usage usage = message.usage();
            long input = usage.inputTokens()
                    + usage.cacheCreationInputTokens().orElse(0L)
                    + usage.cacheReadInputTokens().orElse(0L);
            long output = usage.outputTokens();
            return new VisionAnalysis.Usage(saturatedInt(input), saturatedInt(output),
                    saturatedInt(input + output));
        } catch (AnthropicInvalidDataException ex) {
            return null;
        }
    }

    private static int saturatedInt(long value) {
        return (int) Math.max(0, Math.min(Integer.MAX_VALUE, value));
    }

    private static String textOrNull(JsonNode node, String field) {
        String value = node.path(field).asText(null);
        return value == null || value.isBlank() ? null : value;
    }

    /**
     * One WARN line when an API error response ends a photo's attempts: right away for a
     * non-retryable error, after the last attempt otherwise. Status, error type and error
     * code tell an expired key (401), missing credit (402, or 400), a retired model (404) and
     * a spend limit (429) apart; the request id is what Anthropic support asks for. None of
     * them is a secret. The key and the API's free-text message are never logged.
     */
    private static void logErrorResponse(VisionProviderException ex, int attempts) {
        if (!(ex.getCause() instanceof AnthropicServiceException response)) {
            return;
        }
        log.warn("Claude vision request failed: status={} errorType={} errorCode={} requestId={} "
                        + "category={} attempts={}",
                response.statusCode(), ex.errorType(), errorCode(response), requestId(response),
                ex.category().name().toLowerCase(Locale.ROOT), attempts);
    }

    /** {@code error.type} of the error response, such as {@code authentication_error}. */
    private static String errorType(AnthropicServiceException ex) {
        try {
            return ex.errorType().map(ErrorType::asString).orElse(null);
        } catch (RuntimeException unreadable) {
            return null;
        }
    }

    /** {@code error.details.error_code}, such as {@link #SPEND_LIMIT_REACHED}. */
    private static String errorCode(AnthropicServiceException ex) {
        try {
            return ex.errorCode().orElse(null);
        } catch (RuntimeException unreadable) {
            return null;
        }
    }

    /** The {@code request-id} response header. */
    private static String requestId(AnthropicServiceException ex) {
        try {
            return ex.requestId().orElse(null);
        } catch (RuntimeException unreadable) {
            return null;
        }
    }

    private static boolean isRetryable(VisionProviderException.Category category) {
        return category == VisionProviderException.Category.TIMEOUT
                || category == VisionProviderException.Category.HTTP_429
                || category == VisionProviderException.Category.HTTP_5XX;
    }

    private void pauseBeforeRetry(VisionProviderException ex) {
        long delayMillis = Math.min(retryAfterMillis(ex), claude.getMaxRetryDelay().toMillis());
        try {
            Thread.sleep(Math.max(delayMillis, 250));
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            throw new VisionProviderException(VisionProviderException.Category.UNAVAILABLE,
                    "interrupted while waiting to retry", interrupted);
        }
    }

    private static long retryAfterMillis(VisionProviderException ex) {
        if (ex instanceof RetryableHttpException retryable && retryable.retryAfter() != null) {
            return retryable.retryAfter().toMillis();
        }
        return 500;
    }

    private static Duration retryAfter(AnthropicServiceException ex) {
        for (String name : ex.headers().names()) {
            if (!"retry-after".equalsIgnoreCase(name)) {
                continue;
            }
            for (String value : ex.headers().values(name)) {
                try {
                    return Duration.ofSeconds(Long.parseLong(value.trim()));
                } catch (NumberFormatException notSeconds) {
                    return null; // HTTP-date form: ignore, use default backoff
                }
            }
        }
        return null;
    }

    /** 429/5xx carrier that keeps the provider's Retry-After hint for the retry pause. */
    private static final class RetryableHttpException extends VisionProviderException {

        private final transient Duration retryAfter;

        RetryableHttpException(Category category, String errorType, String message,
                               Duration retryAfter, Throwable cause) {
            super(category, errorType, message, cause);
            this.retryAfter = retryAfter;
        }

        Duration retryAfter() {
            return retryAfter;
        }
    }
}
