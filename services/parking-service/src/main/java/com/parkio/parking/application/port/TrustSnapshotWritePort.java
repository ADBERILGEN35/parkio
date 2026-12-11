package com.parkio.parking.application.port;

import com.parkio.parking.trust.TrustDomain;
import com.parkio.parking.trust.TrustSnapshot;
import com.parkio.parking.trust.TrustSubject;
import java.util.Optional;

/** Writes the derived trust snapshot projection. */
public interface TrustSnapshotWritePort {

    void upsert(TrustSnapshot snapshot);

    /**
     * Locks the subject's snapshot row for the rest of the transaction and returns it; empty when the
     * subject has none yet. A trust update takes this lock before it reads the ledger, so the snapshot
     * it then writes cannot overwrite a newer one, and it can start from the snapshot (PKDB-07).
     */
    Optional<TrustSnapshot> lock(TrustSubject subject, TrustDomain domain);
}
