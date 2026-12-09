package com.parkio.moderation.application;

import com.parkio.moderation.domain.UserReport;

/**
 * A report in the staff list. {@code reporterWithheld}: who wrote it, and what they wrote, is not
 * shown to this viewer, who might own the reported spot.
 */
public record StaffListedReport(UserReport report, boolean reporterWithheld) {
}
