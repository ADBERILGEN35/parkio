package com.parkio.parking.application.port;

/**
 * Deletes trust, fraud and reward shadow rows held under the shared erased-user id (D-C1). This build writes
 * none: its erasure deletes the user's rows and its claims leave the outcomes of erased owners' spots out.
 * An image before it, run again after V50 (a rollback), writes such rows anew; V50 does not run a second
 * time, so the shadow jobs delete them at the start of each run. The same run deletes the attempts rows of
 * those outcomes: no run writes them any more, so nothing else would clear a set-aside one.
 */
public interface ErasedUserShadowRowsPort {

    /**
     * Deletes up to a batch of such rows per table, with their calibration copies, in a transaction of its
     * own. Never throws: a failure is logged and the next run tries again, so it cannot stop the job's claim.
     *
     * @return the rows deleted, calibration copies not counted
     */
    int deleteBatch();
}
