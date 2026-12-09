package com.parkio.media.application.port;

import com.parkio.media.domain.MediaFile;
import java.time.Instant;
import java.util.Optional;
import java.util.UUID;

/** Persistence port for {@link MediaFile}. */
public interface MediaFileRepository {

    MediaFile save(MediaFile media);

    Optional<MediaFile> findById(UUID id);

    /**
     * The file of {@code ownerUserId} with this normalized checksum that is not deleted, if any.
     * Other owners' files and deleted files never count (CL-F38c). The owner's other uploads of
     * the same file wait at this call until the current transaction ends, so the later one finds
     * the file the earlier one committed. Must be called inside a transaction.
     */
    Optional<MediaFile> findLiveDuplicateForUpload(UUID ownerUserId, String checksum);

    /** Files {@code ownerUserId} uploaded after {@code since}, deleted ones included. */
    long countUploadedSince(UUID ownerUserId, Instant since);
}
