package com.parkio.notification.application.port;

import java.util.UUID;

/**
 * Locks that make the events about one thing wait for each other, held until the caller's transaction ends. Each
 * wait is for another consumer's short transaction.
 */
public interface NotificationLocks {

    /**
     * Every event of the decision waits here for the others (C16, review of #987). One at a time reads and writes
     * the decision's notice and the facts held for it, so a fact one of them holds is not missed by another that
     * creates the notice, and a notice one of them creates is not missed by another that would hold its fact.
     */
    void lockDecision(UUID decisionId);

    /**
     * Every change of the user's account status waits here for the others (D-B8, review of #987), so each reads the
     * notice the one before it wrote and the same change is told once.
     */
    void lockAccountStatus(UUID userId);
}
