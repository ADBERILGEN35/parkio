package com.parkio.parking.application.port;

import java.util.UUID;

/** The part of the place provider's requests that the searches of one account may use. */
public interface AccountSearchShare {

    /**
     * Takes one request of the account's share, and waits for it while the share is used up. Only the newest search
     * of an account waits: both apps search while somebody types and drop the older search.
     *
     * @param search the number of the search, higher for a newer one; a search may take more than one request
     * @return false when the account has a newer search
     */
    boolean take(UUID account, long search);
}
