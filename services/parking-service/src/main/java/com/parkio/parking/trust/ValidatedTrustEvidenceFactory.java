package com.parkio.parking.trust;

import com.parkio.parking.outcome.OutcomeClassification;
import com.parkio.parking.outcome.OutcomeReason;
import com.parkio.parking.outcome.history.OutcomeHistoryRecord;
import java.nio.charset.StandardCharsets;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;

/** Repository-backed mapping from immutable validated outcomes to canonical trust evidence. */
public final class ValidatedTrustEvidenceFactory {

    public static final String ATTRIBUTION_MAPPING_VERSION = "trust-attribution-v1";

    /** trust-policy-v2 (owner decision D-C2): the evidence group is the spot, not the outcome row. */
    public static final String ATTRIBUTION_MAPPING_VERSION_V2 = "trust-attribution-v2";

    private ValidatedTrustEvidenceFactory() {}

    public static TrustEvidence reporterEvidence(OutcomeHistoryRecord outcome, UUID reporterUserId) {
        return reporterEvidence(outcome, reporterUserId, TrustPolicyConfig.POLICY_VERSION);
    }

    /**
     * Evidence for the given trust policy. Under trust-policy-v1 every outcome row is its own group; under
     * trust-policy-v2 the spot is the group, so the spot's latest evidence replaces its earlier ones (D-C2,
     * PKTRUST-07). The evidence id includes the policy version: a v2 evaluation is a new ledger row.
     */
    public static TrustEvidence reporterEvidence(
            OutcomeHistoryRecord outcome, UUID reporterUserId, String trustPolicyVersion) {
        Objects.requireNonNull(outcome, "outcome");
        Objects.requireNonNull(reporterUserId, "reporterUserId");
        if (!TrustPolicyConfig.isSupported(trustPolicyVersion)) {
            throw new UnsupportedTrustPolicyVersionException("Unsupported trust policy version: " + trustPolicyVersion);
        }
        boolean bySpot = TrustPolicyConfig.POLICY_VERSION_V2.equals(trustPolicyVersion);
        TrustSubject subject = new TrustSubject(TrustSubjectType.REPORTER, reporterUserId);
        TrustEvidence.AttributionQuality attributionQuality = attributionQuality(outcome.classification(), outcome.primaryReason());
        TrustEvidence.Eligibility eligibility = eligibility(outcome.classification(), outcome.primaryReason(), attributionQuality);
        UUID evidenceGroupId = bySpot ? outcome.parkingSpotId() : outcome.recordId();
        return new TrustEvidence(
                deterministicId(
                        "trust-evidence|reporter|" + outcome.recordId() + "|" + reporterUserId + "|"
                                + TrustDomain.PARKING_REPORT_ACCURACY + "|"
                                + trustPolicyVersion),
                evidenceGroupId,
                subject,
                TrustDomain.PARKING_REPORT_ACCURACY,
                TrustEvidence.Type.VALIDATED_OUTCOME_REPORTER,
                TrustEvidence.ContributionRole.REPORTER,
                attributionQuality,
                eligibility,
                outcome.classification(),
                outcome.confidence().value(),
                outcome.primaryReason(),
                Set.copyOf(outcome.snapshot().evaluation().reasons()),
                outcome.recordId(),
                outcome.evaluationId(),
                outcome.parkingSpotId(),
                outcome.snapshot().evaluation().timeline().publishedAt() == null
                        ? outcome.evaluatedAt()
                        : outcome.snapshot().evaluation().timeline().publishedAt(),
                outcome.evaluatedAt(),
                outcome.policyVersion().value(),
                bySpot ? ATTRIBUTION_MAPPING_VERSION_V2 : ATTRIBUTION_MAPPING_VERSION);
    }

    /** The trust policy an evidence was made for, read from its attribution mapping version. */
    public static String policyVersionOf(TrustEvidence evidence) {
        return ATTRIBUTION_MAPPING_VERSION_V2.equals(evidence.attributionMappingVersion())
                ? TrustPolicyConfig.POLICY_VERSION_V2
                : TrustPolicyConfig.POLICY_VERSION;
    }

    /**
     * Whether an outcome with this classification and primary reason becomes reporter trust
     * evidence. Every other outcome is skipped and so never gets a ledger row, which is the only
     * mark of a processed outcome: the claim must not hand those out again and again.
     */
    public static boolean isReporterEvidence(OutcomeClassification classification, OutcomeReason primaryReason) {
        return eligibility(classification, primaryReason, attributionQuality(classification, primaryReason))
                == TrustEvidence.Eligibility.ELIGIBLE;
    }

    private static TrustEvidence.AttributionQuality attributionQuality(
            OutcomeClassification classification,
            OutcomeReason primaryReason) {
        return switch (primaryReason) {
            case COMMUNITY_CLAIM_CONFIRMED, MULTIPLE_AVAILABLE_VERIFICATIONS -> TrustEvidence.AttributionQuality.DIRECT;
            case SINGLE_AVAILABLE_VERIFICATION -> TrustEvidence.AttributionQuality.STRONG;
            case NEGATIVE_VERIFICATION, MODERATOR_REJECTION -> TrustEvidence.AttributionQuality.DIRECT;
            case COMMUNITY_FILLED_REPORTS, TIME_EXPIRED, TIME_EXPIRED_NO_EVIDENCE,
                    VALIDATION_WINDOW_OPEN, INSUFFICIENT_EVIDENCE, TERMINAL_STATUS -> TrustEvidence.AttributionQuality.AMBIGUOUS;
            case AI_REJECTION, REVIEW_FAILED -> classification == OutcomeClassification.CONFIRMED_INCORRECT
                    ? TrustEvidence.AttributionQuality.PARTIAL
                    : TrustEvidence.AttributionQuality.NONE;
            case NOT_YET_PUBLISHED -> TrustEvidence.AttributionQuality.NONE;
        };
    }

    private static TrustEvidence.Eligibility eligibility(
            OutcomeClassification classification,
            OutcomeReason primaryReason,
            TrustEvidence.AttributionQuality attributionQuality) {
        if (attributionQuality == TrustEvidence.AttributionQuality.NONE) {
            return TrustEvidence.Eligibility.INSUFFICIENT_ATTRIBUTION;
        }
        if (attributionQuality == TrustEvidence.AttributionQuality.AMBIGUOUS) {
            return TrustEvidence.Eligibility.AMBIGUOUS_OUTCOME;
        }
        return switch (classification) {
            case CONFIRMED_CORRECT, LIKELY_CORRECT -> TrustEvidence.Eligibility.ELIGIBLE;
            case UNKNOWN, EXPIRED_WITHOUT_EVIDENCE -> TrustEvidence.Eligibility.OUTCOME_NEUTRAL;
            case LIKELY_INCORRECT -> primaryReason == OutcomeReason.NEGATIVE_VERIFICATION
                    ? TrustEvidence.Eligibility.ELIGIBLE
                    : TrustEvidence.Eligibility.AMBIGUOUS_OUTCOME;
            case CONFIRMED_INCORRECT -> switch (primaryReason) {
                case NEGATIVE_VERIFICATION, MODERATOR_REJECTION -> TrustEvidence.Eligibility.ELIGIBLE;
                case COMMUNITY_FILLED_REPORTS, TIME_EXPIRED, TIME_EXPIRED_NO_EVIDENCE -> TrustEvidence.Eligibility.AMBIGUOUS_OUTCOME;
                default -> TrustEvidence.Eligibility.INSUFFICIENT_ATTRIBUTION;
            };
        };
    }

    private static UUID deterministicId(String material) {
        return UUID.nameUUIDFromBytes(material.getBytes(StandardCharsets.UTF_8));
    }
}

