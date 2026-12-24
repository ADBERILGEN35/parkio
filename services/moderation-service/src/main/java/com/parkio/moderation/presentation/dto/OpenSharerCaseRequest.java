package com.parkio.moderation.presentation.dto;

import com.parkio.moderation.domain.ModerationReason;
import jakarta.validation.constraints.NotNull;

/**
 * An administrator's request for a case about the account that shared a spot (PG-18). It names no account: the server
 * knows who shared the spot, and only the answer says so.
 */
public record OpenSharerCaseRequest(@NotNull ModerationReason reason) {
}
