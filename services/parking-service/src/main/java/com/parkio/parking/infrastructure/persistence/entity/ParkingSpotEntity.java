package com.parkio.parking.infrastructure.persistence.entity;

import com.parkio.parking.domain.LegalStatus;
import com.parkio.parking.domain.ParkingContext;
import com.parkio.parking.domain.ParkingSpotStatus;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import jakarta.persistence.Version;
import java.time.Instant;
import java.util.UUID;

/**
 * JPA mapping for {@code parking_spots}. A persistence detail, not the domain.
 *
 * <p>The {@code location} geography column is intentionally not mapped here — it is
 * maintained by a DB trigger from {@code latitude}/{@code longitude} and used only
 * by the PostGIS radius query. Vehicle-type and violation-reason sets are stored as
 * comma-separated strings (the mapper splits/joins) to avoid extra tables.
 */
@Entity
@Table(name = "parking_spots")
public class ParkingSpotEntity {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "owner_user_id", nullable = false, updatable = false)
    private UUID ownerUserId;

    @Column(name = "media_id")
    private UUID mediaId;

    @Column(name = "latitude", nullable = false)
    private double latitude;

    @Column(name = "longitude", nullable = false)
    private double longitude;

    @Column(name = "address_text")
    private String addressText;

    @Column(name = "description")
    private String description;

    @Column(name = "manual_location_edited", nullable = false)
    private boolean manualLocationEdited;

    @Column(name = "suitable_vehicle_types", nullable = false)
    private String suitableVehicleTypes;

    @Enumerated(EnumType.STRING)
    @Column(name = "parking_context", nullable = false)
    private ParkingContext parkingContext;

    @Enumerated(EnumType.STRING)
    @Column(name = "legal_status", nullable = false)
    private LegalStatus legalStatus;

    @Column(name = "violation_reasons")
    private String violationReasons;

    @Enumerated(EnumType.STRING)
    @Column(name = "status", nullable = false)
    private ParkingSpotStatus status;

    @Column(name = "confidence_score", nullable = false)
    private double confidenceScore;

    @Column(name = "verification_count", nullable = false)
    private int verificationCount;

    @Column(name = "filled_report_count", nullable = false)
    private int filledReportCount;

    /** End of the advertised visibility window; null while pending moderation. */
    @Column(name = "expires_at")
    private Instant expiresAt;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    @Column(name = "updated_at", nullable = false)
    private Instant updatedAt;

    @Version
    @Column(name = "version", nullable = false)
    private Long version;

    /** Publication instant / TTL start; null while the spot is pending moderation. */
    @Column(name = "activated_at")
    private Instant activatedAt;

    @Column(name = "moderation_deadline_at", nullable = false)
    private Instant moderationDeadlineAt;

    @Column(name = "moderation_attempts", nullable = false)
    private int moderationAttempts;

    @Column(name = "moderation_decided_at")
    private Instant moderationDecidedAt;

    @Column(name = "moderation_request_id")
    private UUID moderationRequestId;

    @Column(name = "review_sla_breached_at")
    private Instant reviewSlaBreachedAt;

    @Column(name = "rejection_reason_code")
    private String rejectionReasonCode;

    @Column(name = "rejection_reason_text")
    private String rejectionReasonText;

    @Column(name = "rejection_source")
    private String rejectionSource;

    @Column(name = "rejected_at")
    private Instant rejectedAt;

    @Column(name = "rejected_by")
    private UUID rejectedBy;

    @Column(name = "rejection_policy_version")
    private String rejectionPolicyVersion;

    @Column(name = "last_ai_policy_version")
    private String lastAiPolicyVersion;

    /** Why the spot ended before its time (V66); null for every other end. */
    @Column(name = "end_reason")
    private String endReason;

    protected ParkingSpotEntity() {
        // for JPA
    }

    public ParkingSpotEntity(UUID id, UUID ownerUserId, UUID mediaId, double latitude, double longitude,
                             String addressText, String description, boolean manualLocationEdited,
                             String suitableVehicleTypes, ParkingContext parkingContext, LegalStatus legalStatus,
                             String violationReasons, ParkingSpotStatus status, double confidenceScore,
                             int verificationCount, int filledReportCount, Instant expiresAt,
                             Instant createdAt, Instant updatedAt, Long version,
                             Instant activatedAt, Instant moderationDeadlineAt, int moderationAttempts,
                             Instant moderationDecidedAt, UUID moderationRequestId,
                             Instant reviewSlaBreachedAt) {
        this(id, ownerUserId, mediaId, latitude, longitude, addressText, description, manualLocationEdited,
                suitableVehicleTypes, parkingContext, legalStatus, violationReasons, status, confidenceScore,
                verificationCount, filledReportCount, expiresAt, createdAt, updatedAt, version, activatedAt,
                moderationDeadlineAt, moderationAttempts, moderationDecidedAt, moderationRequestId,
                reviewSlaBreachedAt, null, null, null, null, null, null, null, null);
    }

    public ParkingSpotEntity(UUID id, UUID ownerUserId, UUID mediaId, double latitude, double longitude,
                             String addressText, String description, boolean manualLocationEdited,
                             String suitableVehicleTypes, ParkingContext parkingContext, LegalStatus legalStatus,
                             String violationReasons, ParkingSpotStatus status, double confidenceScore,
                             int verificationCount, int filledReportCount, Instant expiresAt,
                             Instant createdAt, Instant updatedAt, Long version,
                             Instant activatedAt, Instant moderationDeadlineAt, int moderationAttempts,
                             Instant moderationDecidedAt, UUID moderationRequestId,
                             Instant reviewSlaBreachedAt,
                             String rejectionReasonCode, String rejectionReasonText, String rejectionSource,
                             Instant rejectedAt, UUID rejectedBy, String rejectionPolicyVersion,
                             String lastAiPolicyVersion, String endReason) {
        this.id = id;
        this.ownerUserId = ownerUserId;
        this.mediaId = mediaId;
        this.latitude = latitude;
        this.longitude = longitude;
        this.addressText = addressText;
        this.description = description;
        this.manualLocationEdited = manualLocationEdited;
        this.suitableVehicleTypes = suitableVehicleTypes;
        this.parkingContext = parkingContext;
        this.legalStatus = legalStatus;
        this.violationReasons = violationReasons;
        this.status = status;
        this.confidenceScore = confidenceScore;
        this.verificationCount = verificationCount;
        this.filledReportCount = filledReportCount;
        this.expiresAt = expiresAt;
        this.createdAt = createdAt;
        this.updatedAt = updatedAt;
        this.version = version;
        this.activatedAt = activatedAt;
        this.moderationDeadlineAt = moderationDeadlineAt;
        this.moderationAttempts = moderationAttempts;
        this.moderationDecidedAt = moderationDecidedAt;
        this.moderationRequestId = moderationRequestId;
        this.reviewSlaBreachedAt = reviewSlaBreachedAt;
        this.rejectionReasonCode = rejectionReasonCode;
        this.rejectionReasonText = rejectionReasonText;
        this.rejectionSource = rejectionSource;
        this.rejectedAt = rejectedAt;
        this.rejectedBy = rejectedBy;
        this.rejectionPolicyVersion = rejectionPolicyVersion;
        this.lastAiPolicyVersion = lastAiPolicyVersion;
        this.endReason = endReason;
    }

    public UUID getId() {
        return id;
    }

    public UUID getOwnerUserId() {
        return ownerUserId;
    }

    public UUID getMediaId() {
        return mediaId;
    }

    public double getLatitude() {
        return latitude;
    }

    public double getLongitude() {
        return longitude;
    }

    public String getAddressText() {
        return addressText;
    }

    public String getDescription() {
        return description;
    }

    public boolean isManualLocationEdited() {
        return manualLocationEdited;
    }

    public String getSuitableVehicleTypes() {
        return suitableVehicleTypes;
    }

    public ParkingContext getParkingContext() {
        return parkingContext;
    }

    public LegalStatus getLegalStatus() {
        return legalStatus;
    }

    public String getViolationReasons() {
        return violationReasons;
    }

    public ParkingSpotStatus getStatus() {
        return status;
    }

    public double getConfidenceScore() {
        return confidenceScore;
    }

    public int getVerificationCount() {
        return verificationCount;
    }

    public int getFilledReportCount() {
        return filledReportCount;
    }

    public Instant getExpiresAt() {
        return expiresAt;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    public Instant getUpdatedAt() {
        return updatedAt;
    }

    public Long getVersion() {
        return version;
    }

    public Instant getActivatedAt() {
        return activatedAt;
    }

    public Instant getModerationDeadlineAt() {
        return moderationDeadlineAt;
    }

    public int getModerationAttempts() {
        return moderationAttempts;
    }

    public Instant getModerationDecidedAt() {
        return moderationDecidedAt;
    }

    public UUID getModerationRequestId() {
        return moderationRequestId;
    }

    public Instant getReviewSlaBreachedAt() {
        return reviewSlaBreachedAt;
    }

    public String getRejectionReasonCode() {
        return rejectionReasonCode;
    }

    public String getRejectionReasonText() {
        return rejectionReasonText;
    }

    public String getRejectionSource() {
        return rejectionSource;
    }

    public Instant getRejectedAt() {
        return rejectedAt;
    }

    public UUID getRejectedBy() {
        return rejectedBy;
    }

    public String getRejectionPolicyVersion() {
        return rejectionPolicyVersion;
    }

    public String getLastAiPolicyVersion() {
        return lastAiPolicyVersion;
    }

    public String getEndReason() {
        return endReason;
    }
}
