package com.parkio.media.application;

import com.parkio.media.application.port.SpotMediaUsage;
import com.parkio.media.domain.exception.MediaErrorCode;
import com.parkio.media.domain.exception.MediaException;
import java.util.List;
import java.util.UUID;
import org.springframework.stereotype.Service;

/**
 * The owner's delete of a photo. A photo that belongs to a spot stays: refused with
 * {@link MediaErrorCode#MEDIA_IN_USE} (409) when this service knows a spot uses it, or when
 * parking-service says so; for photos stored before attachments were recorded parking-service is the
 * only source. Without a clear answer from parking-service nothing is deleted
 * ({@link MediaErrorCode#SERVICE_UNAVAILABLE}, 503). The question is asked between two short
 * transactions, never inside one. Account erasure does not use this path and still removes everything.
 */
@Service
public class MediaDeletion {

    private final MediaApplicationService media;
    private final SpotMediaUsage usage;

    public MediaDeletion(MediaApplicationService media, SpotMediaUsage usage) {
        this.media = media;
        this.usage = usage;
    }

    public void delete(UUID mediaId, UUID requesterUserId) {
        media.checkOwnerMayDelete(mediaId, requesterUserId);
        boolean used;
        try {
            used = usage.inUse(List.of(mediaId)).contains(mediaId);
        } catch (SpotMediaUsage.UsageUnknownException unknown) {
            throw new MediaException(MediaErrorCode.SERVICE_UNAVAILABLE,
                    "The photo cannot be deleted right now. Please try again shortly.");
        }
        if (used) {
            throw new MediaException(MediaErrorCode.MEDIA_IN_USE, "This photo is used by a parking spot.");
        }
        media.delete(mediaId, requesterUserId);
    }
}
