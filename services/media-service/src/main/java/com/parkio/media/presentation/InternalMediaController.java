package com.parkio.media.presentation;

import com.parkio.media.application.MediaApplicationService;
import com.parkio.media.application.MediaVariant;
import com.parkio.media.application.result.MediaAccessUrl;
import com.parkio.media.application.result.MediaBinaryContent;
import com.parkio.media.presentation.dto.InternalAccessUrlRequest;
import com.parkio.media.presentation.dto.InternalMediaMetadataResponse;
import com.parkio.media.presentation.dto.InternalMediaStatusResponse;
import com.parkio.media.presentation.dto.MediaAccessUrlResponse;
import io.swagger.v3.oas.annotations.Hidden;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.CacheControl;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * Service-to-service media API. Not part of the public surface: the gateway only
 * routes {@code /api/v1/**}, so {@code /internal/**} is unreachable from outside,
 * and the {@link com.parkio.media.infrastructure.web.GatewayAuthFilter} still
 * requires the shared {@code X-Gateway-Auth} secret on these paths.
 *
 * <p>The status endpoint can enforce owner binding for creation-time attachment
 * checks. The access-url endpoint remains visibility-authorized by the calling
 * service (parking-service), because public spot viewers are intentionally not the
 * media owner. Its optional request body carries requester id and purpose for audit
 * logging only.
 */
@Hidden
@RestController
@RequestMapping("/internal/media")
public class InternalMediaController {

    private static final Logger log = LoggerFactory.getLogger(InternalMediaController.class);

    private final MediaApplicationService mediaService;

    public InternalMediaController(MediaApplicationService mediaService) {
        this.mediaService = mediaService;
    }

    /**
     * {@code variant=small} asks for the small copy (lists, previews); without it, or for media
     * without a small copy, the URL serves the original. The answer names the copy it serves.
     */
    @PostMapping("/{mediaId}/access-url")
    public MediaAccessUrlResponse createAccessUrl(@PathVariable("mediaId") UUID mediaId,
                                                  @RequestParam(value = "variant", required = false)
                                                  MediaVariant variant,
                                                  @RequestBody(required = false) InternalAccessUrlRequest request) {
        MediaAccessUrl accessUrl = mediaService.createAccessUrlForInternalCaller(mediaId,
                variant == null ? MediaVariant.ORIGINAL : variant);
        log.info("Issued internal access URL for media {} (requester={}, purpose={}, variant={})",
                mediaId,
                request == null ? null : request.requesterUserId(),
                request == null ? null : request.purpose(),
                accessUrl.variant().wireName());
        return MediaAccessUrlResponse.from(accessUrl);
    }

    /**
     * Raw image bytes of a READY media object for internal vision analysis
     * (ai-validation-service). The response carries the stored content type and a
     * {@code no-store} cache directive; bytes are never logged. Non-READY, deleted
     * or unknown media → {@code 404 MEDIA_NOT_FOUND}.
     */
    @GetMapping("/{mediaId}/content")
    public ResponseEntity<byte[]> getContent(@PathVariable("mediaId") UUID mediaId) {
        MediaBinaryContent content = mediaService.getContentForInternalCaller(mediaId);
        log.info("Served internal media content for media {} ({} bytes)",
                mediaId, content.content().length);
        return ResponseEntity.ok()
                .contentType(MediaType.parseMediaType(content.contentType()))
                .cacheControl(CacheControl.noStore())
                .body(content.content());
    }

    /**
     * Metadata for trusted internal callers (claimed region for region-first vision).
     * Non-deleted media only; deleted/unknown → {@code 404 MEDIA_NOT_FOUND}.
     */
    @GetMapping("/{mediaId}/metadata")
    public InternalMediaMetadataResponse getMetadata(@PathVariable("mediaId") UUID mediaId) {
        return InternalMediaMetadataResponse.from(mediaService.getMetadataForInternalCaller(mediaId));
    }

    /**
     * Lifecycle status of a media object, used by parking-service to reject spot
     * creation that references non-{@code READY} media. Deleted/unknown media →
     * {@code 404 MEDIA_NOT_FOUND}.
     */
    @GetMapping("/{mediaId}/status")
    public InternalMediaStatusResponse getStatus(@PathVariable("mediaId") UUID mediaId,
                                                 @RequestParam(value = "ownerUserId", required = false)
                                                 UUID ownerUserId) {
        if (ownerUserId != null) {
            return InternalMediaStatusResponse.of(mediaId,
                    mediaService.getStatusForInternalAttachment(mediaId, ownerUserId),
                    ownerUserId);
        }
        return InternalMediaStatusResponse.of(mediaId, mediaService.getStatusForInternalCaller(mediaId));
    }
}
