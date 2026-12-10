package com.parkio.moderation.application.port;

import com.parkio.moderation.domain.Appeal;
import com.parkio.moderation.domain.AppealStatus;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/** Persistence port for {@link Appeal}. */
public interface AppealRepository {

    Appeal save(Appeal appeal);

    Optional<Appeal> findById(UUID id);

    boolean existsByCaseIdAndAppealUserId(UUID caseId, UUID appealUserId);

    /** One page of every appeal: the OPEN ones first, then the rest; newest first within each group. */
    List<Appeal> findRecent(int page, int size);

    /** One page of the appeals with the status, newest first. */
    List<Appeal> findByStatus(AppealStatus status, int page, int size);

    /** The user's appeals against the given cases. */
    List<Appeal> findByAppealUserIdAndCaseIdIn(UUID appealUserId, Collection<UUID> caseIds);
}
