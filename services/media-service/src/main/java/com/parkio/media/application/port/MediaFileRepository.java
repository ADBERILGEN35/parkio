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

    /**
     * When {@code ownerUserId} uploaded {@code limit} files or more after {@code since}, deleted
     * ones included: the upload time of the {@code limit}-th newest of them, the one whose leaving
     * the window frees a place under the limit. Empty while there are fewer. The owner's other new
     * uploads wait at this call until the current transaction ends, so two of them cannot both
     * take the last place. Must be called inside a transaction.
     */
    Optional<Instant> findUploadFillingLimit(UUID ownerUserId, Instant since, int limit);
}
