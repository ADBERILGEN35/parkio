package com.parkio.parking.application.port;

import com.parkio.parking.trust.TrustDomain;
import com.parkio.parking.trust.TrustLedgerEntry;
import com.parkio.parking.trust.TrustSubject;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/** Append-only ledger boundary for trust shadow. */
public interface TrustLedgerPort {

    void append(TrustLedgerEntry entry);

    Optional<TrustLedgerEntry> findByEvaluationId(UUID evaluationId);

    List<TrustLedgerEntry> findBySubject(TrustSubject subject);

    /** The subject's rows of one domain and trust policy version, ordered by evaluatedAt. */
    List<TrustLedgerEntry> findBySubject(TrustSubject subject, TrustDomain domain, String trustPolicyVersion);

    /** The latest evaluatedAt among those rows, without reading them; empty without rows. */
    Optional<Instant> latestEvaluatedAt(TrustSubject subject, TrustDomain domain, String trustPolicyVersion);

    /** Those of the rows that belong to one evidence group (under trust-policy-v2: one spot). */
    List<TrustLedgerEntry> findByGroup(
            TrustSubject subject, TrustDomain domain, String trustPolicyVersion, UUID evidenceGroupId);
}

