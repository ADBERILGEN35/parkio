package com.parkio.media.presentation;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.media.application.MediaApplicationService;
import com.parkio.media.application.MediaDeletion;
import com.parkio.media.application.MediaVariant;
import com.parkio.media.application.UploadGate;
import com.parkio.media.application.command.SetClaimedRegionCommand;
import com.parkio.media.application.command.UploadMediaCommand;
import com.parkio.media.application.result.MediaUploadResult;
import com.parkio.media.domain.exception.MediaErrorCode;
import com.parkio.media.domain.exception.MediaException;
import com.parkio.media.infrastructure.idempotency.IdempotencyService;
import com.parkio.media.infrastructure.idempotency.IdempotentResponse;
import com.parkio.media.infrastructure.idempotency.RequestFingerprint;
import com.parkio.media.infrastructure.metrics.MediaMetrics;
import com.parkio.media.domain.ClaimedRegion;
import com.parkio.media.presentation.dto.ClaimedRegionDto;
import com.parkio.media.presentation.dto.MediaAccessUrlResponse;
import com.parkio.media.presentation.dto.MediaMetadataResponse;
import com.parkio.media.presentation.dto.UploadMediaResponse;
import com.parkio.media.presentation.dto.ValidationResultResponse;
import com.parkio.media.presentation.openapi.StandardApiResponses;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.security.SecurityRequirement;
import io.swagger.v3.oas.annotations.tags.Tag;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.net.URI;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;

/**
 * Media API. Translates HTTP into application commands and results into response
 * DTOs — JPA entities and domain objects never cross this boundary.
 *
 * <p>The authenticated user id is read from the {@code X-User-Id} header, which the
 * gateway strips from client input and re-injects after verifying the JWT. Requests
 * without a valid id fail closed. Roles come from the gateway-injected
 * {@code X-User-Roles} header: media reads are owner-only unless the caller holds
 * {@code MODERATOR} or {@code ADMIN}.
 */
@Tag(name = "Media", description = "Upload, access and validation of media assets")
@StandardApiResponses
@RestController
@RequestMapping("/api/v1/media")
public class MediaController {

    private static final String USER_ID_HEADER = "X-User-Id";
    private static final String ROLES_HEADER = "X-User-Roles";
    private static final Set<String> MODERATOR_ROLES = Set.of("MODERATOR", "ADMIN", "SUPER_ADMIN");

    private final MediaApplicationService mediaService;
    private final IdempotencyService idempotencyService;
    private final ObjectMapper objectMapper;
    private final MediaMetrics mediaMetrics;
    private final UploadGate uploadGate;
    private final MediaDeletion mediaDeletion;

    public MediaController(MediaApplicationService mediaService,
                           IdempotencyService idempotencyService,
                           ObjectMapper objectMapper,
                           MediaMetrics mediaMetrics,
                           UploadGate uploadGate,
                           MediaDeletion mediaDeletion) {
        this.mediaService = mediaService;
        this.mediaDeletion = mediaDeletion;
        this.idempotencyService = idempotencyService;
        this.objectMapper = objectMapper;
        this.mediaMetrics = mediaMetrics;
        this.uploadGate = uploadGate;
    }

    @Operation(summary = "Upload a media file")
    @SecurityRequirement(name = "bearerAuth")
    @PostMapping("/upload")
    public ResponseEntity<UploadMediaResponse> upload(
            @RequestHeader(value = USER_ID_HEADER, required = false) String userId,
            @RequestHeader(value = IdempotencyService.HEADER_NAME, required = false) String idempotencyKey,
            @RequestParam("file") MultipartFile file,
            @RequestParam(value = "claimedRegionX", required = false) Double claimedRegionX,
            @RequestParam(value = "claimedRegionY", required = false) Double claimedRegionY,
            @RequestParam(value = "claimedRegionWidth", required = false) Double claimedRegionWidth,
            @RequestParam(value = "claimedRegionHeight", required = false) Double claimedRegionHeight) {
        UUID ownerUserId = requireUserId(userId);
        ClaimedRegion claimedRegion = parseClaimedRegion(
                claimedRegionX, claimedRegionY, claimedRegionWidth, claimedRegionHeight);
        // Before the file is read and the upload's transaction starts: a request waiting for its
        // turn holds neither heap nor a database connection.
        try (UploadGate.Admission admission = admit(ownerUserId)) {
            return upload(ownerUserId, idempotencyKey, file, claimedRegion);
        }
    }

    /** A refusal here is not a validation rejection: the upload was never looked at. */
    private UploadGate.Admission admit(UUID ownerUserId) {
        try {
            return uploadGate.admit(ownerUserId);
        } catch (UploadGate.RefusedException refused) {
            mediaMetrics.uploadNotAdmitted(refused.refusal());
            throw refused;
        }
    }

    private ResponseEntity<UploadMediaResponse> upload(
            UUID ownerUserId, String idempotencyKey, MultipartFile file, ClaimedRegion claimedRegion) {
        byte[] content = readBytes(file);
        String path = "/api/v1/media/upload";
        String fingerprint = RequestFingerprint.sha256(objectMapper,
                uploadFingerprint(path, file, content, claimedRegion));
        IdempotentResponse<UploadMediaResponse> response;
        try {
            response = idempotencyService.execute(
                    ownerUserId, "POST", path, idempotencyKey, fingerprint, UploadMediaResponse.class, () -> {
                        UploadMediaCommand command = new UploadMediaCommand(
                                ownerUserId, file.getContentType(), content, claimedRegion);
                        MediaUploadResult result = mediaService.upload(command);
                        // Counted inside the supplier so idempotent replays are not re-counted.
                        // A successful upload always passed the malware scan (scan-before-store).
                        mediaMetrics.uploadAccepted();
                        mediaMetrics.scanClean();
                        // 200, not 201, when the owner already had this file: the body is that file.
                        return IdempotentResponse.first(
                                result.created() ? 201 : 200, UploadMediaResponse.from(result));
                    });
        } catch (MediaException ex) {
            recordUploadFailureMetrics(ex);
            throw ex;
        }
        return ResponseEntity.status(response.statusCode())
                .location(URI.create("/api/v1/media/" + response.body().mediaId()))
                .body(response.body());
    }

    /** Metadata — owner or moderator/admin only; others receive 404 (no id probing). */
    @Operation(summary = "Get media metadata")
    @SecurityRequirement(name = "bearerAuth")
    @GetMapping("/{mediaId}")
    public MediaMetadataResponse getMetadata(
            @RequestHeader(value = USER_ID_HEADER, required = false) String userId,
            @RequestHeader(value = ROLES_HEADER, required = false) String roles,
            @PathVariable("mediaId") UUID mediaId) {
        return MediaMetadataResponse.from(
                mediaService.getMetadata(mediaId, requireUserId(userId), hasModeratorRole(roles)));
    }

    @Operation(summary = "Set claimed parking region on media")
    @SecurityRequirement(name = "bearerAuth")
    @PatchMapping("/{mediaId}/claimed-region")
    public MediaMetadataResponse setClaimedRegion(
            @RequestHeader(value = USER_ID_HEADER, required = false) String userId,
            @PathVariable("mediaId") UUID mediaId,
            @RequestBody ClaimedRegionDto body) {
        if (body == null) {
            throw new MediaException(MediaErrorCode.INVALID_CLAIMED_REGION, "Claimed region is required.");
        }
        ClaimedRegion region = parseClaimedRegion(body.x(), body.y(), body.width(), body.height());
        if (region == null) {
            throw new MediaException(MediaErrorCode.INVALID_CLAIMED_REGION, "Claimed region is incomplete.");
        }
        return MediaMetadataResponse.from(mediaService.setClaimedRegion(
                new SetClaimedRegionCommand(mediaId, requireUserId(userId), region)));
    }

    /**
     * Short-lived presigned GET URL — owner or moderator/admin only; never persisted.
     * {@code variant=small} asks for the small copy; media without one serve the original.
     */
    @Operation(summary = "Get presigned access URL for media")
    @SecurityRequirement(name = "bearerAuth")
    @GetMapping("/{mediaId}/access-url")
    public MediaAccessUrlResponse getAccessUrl(
            @RequestHeader(value = USER_ID_HEADER, required = false) String userId,
            @RequestHeader(value = ROLES_HEADER, required = false) String roles,
            @PathVariable("mediaId") UUID mediaId,
            @Parameter(description = "original (default) or small: a copy with a longest edge of at most"
                    + " 512 px, for lists and previews", schema = @Schema(allowableValues = {"original", "small"}))
            @RequestParam(value = "variant", required = false) MediaVariant variant) {
        return MediaAccessUrlResponse.from(mediaService.createAccessUrl(mediaId, requireUserId(userId),
                hasModeratorRole(roles), variant == null ? MediaVariant.ORIGINAL : variant));
    }

    @Operation(summary = "Delete media",
            description = "Refused with 409 MEDIA_IN_USE while a parking spot uses the photo, and with 503 when"
                    + " that cannot be checked right now.")
    @SecurityRequirement(name = "bearerAuth")
    @DeleteMapping("/{mediaId}")
    public ResponseEntity<Void> delete(@RequestHeader(value = USER_ID_HEADER, required = false) String userId,
                                       @PathVariable("mediaId") UUID mediaId) {
        mediaDeletion.delete(mediaId, requireUserId(userId));
        return ResponseEntity.noContent().build();
    }

    /** Validation internals — owner or moderator/admin only; others receive 404. */
    @Operation(summary = "Get AI validation results for media")
    @SecurityRequirement(name = "bearerAuth")
    @GetMapping("/{mediaId}/validation-results")
    public List<ValidationResultResponse> getValidationResults(
            @RequestHeader(value = USER_ID_HEADER, required = false) String userId,
            @RequestHeader(value = ROLES_HEADER, required = false) String roles,
            @PathVariable("mediaId") UUID mediaId) {
        return mediaService.getValidationResults(mediaId, requireUserId(userId), hasModeratorRole(roles)).stream()
                .map(ValidationResultResponse::from)
                .toList();
    }

    /**
     * Translates an upload failure into the right counters. A failed scan (503) is not a
     * validation rejection, so it increments {@code media_scan_failed_total} only; an
     * infected file (422) increments both the scan-rejected and overall-rejected
     * counters, a JPEG over the decoder limits (422) its own counter and the
     * overall-rejected one; every other validation failure is a plain rejection.
     */
    private void recordUploadFailureMetrics(MediaException ex) {
        switch (ex.errorCode()) {
            case MEDIA_SCAN_UNAVAILABLE -> mediaMetrics.scanFailed();
            case MEDIA_INFECTED -> {
                mediaMetrics.scanRejected();
                mediaMetrics.uploadRejected();
            }
            case PROGRESSIVE_IMAGE_TOO_LARGE -> {
                mediaMetrics.progressiveImageRejected();
                mediaMetrics.uploadRejected();
            }
            default -> mediaMetrics.uploadRejected();
        }
    }

    private static byte[] readBytes(MultipartFile file) {
        try {
            return file.getBytes();
        } catch (IOException e) {
            throw new UncheckedIOException("Failed to read uploaded file", e);
        }
    }

    /** Resolves the authenticated user id from the header; fails closed if absent/invalid. */
    private static UUID requireUserId(String headerValue) {
        if (headerValue == null || headerValue.isBlank()) {
            throw new MediaException(MediaErrorCode.MISSING_USER_ID, "Missing authenticated user id.");
        }
        try {
            return UUID.fromString(headerValue.trim());
        } catch (IllegalArgumentException ex) {
            throw new MediaException(MediaErrorCode.MISSING_USER_ID, "Invalid authenticated user id.");
        }
    }

    /** True when the gateway-injected roles header contains MODERATOR or ADMIN. */
    private static boolean hasModeratorRole(String rolesHeader) {
        if (rolesHeader == null || rolesHeader.isBlank()) {
            return false;
        }
        Set<String> roles = Arrays.stream(rolesHeader.split(","))
                .map(String::trim)
                .filter(s -> !s.isEmpty())
                .map(s -> s.toUpperCase(Locale.ROOT))
                .collect(Collectors.toSet());
        return roles.stream().anyMatch(MODERATOR_ROLES::contains);
    }

    private static Map<String, Object> uploadFingerprint(
            String path, MultipartFile file, byte[] content, ClaimedRegion claimedRegion) {
        Map<String, Object> value = new LinkedHashMap<>();
        value.put("path", path);
        value.put("filename", file.getOriginalFilename());
        value.put("contentType", file.getContentType());
        value.put("fileSize", content.length);
        value.put("checksum", RequestFingerprint.sha256(content));
        if (claimedRegion != null) {
            value.put("claimedRegionX", claimedRegion.x());
            value.put("claimedRegionY", claimedRegion.y());
            value.put("claimedRegionWidth", claimedRegion.width());
            value.put("claimedRegionHeight", claimedRegion.height());
        }
        return value;
    }

    private static ClaimedRegion parseClaimedRegion(Double x, Double y, Double width, Double height) {
        boolean any = x != null || y != null || width != null || height != null;
        if (!any) {
            return null;
        }
        if (x == null || y == null || width == null || height == null) {
            throw new MediaException(MediaErrorCode.INVALID_CLAIMED_REGION,
                    "Claimed region requires x, y, width, and height.");
        }
        try {
            return ClaimedRegion.of(x, y, width, height);
        } catch (IllegalArgumentException ex) {
            throw new MediaException(MediaErrorCode.INVALID_CLAIMED_REGION, ex.getMessage());
        }
    }
}
