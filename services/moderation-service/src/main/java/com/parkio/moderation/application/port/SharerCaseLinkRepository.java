package com.parkio.moderation.application.port;

import com.parkio.moderation.domain.SharerCaseLink;
import java.util.List;
import java.util.UUID;

/** Persistence port for {@link SharerCaseLink} (append-only). */
public interface SharerCaseLinkRepository {

    SharerCaseLink save(SharerCaseLink link);

    /** The steps that led to this case about an account, oldest first. */
    List<SharerCaseLink> findByCase(UUID caseId);

    /** The steps taken from this spot: from a case about it or its photo, or from its review; oldest first. */
    List<SharerCaseLink> findBySpot(UUID parkingSpotId);
}
