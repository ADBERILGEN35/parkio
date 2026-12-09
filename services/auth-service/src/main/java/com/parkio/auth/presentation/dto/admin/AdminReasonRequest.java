package com.parkio.auth.presentation.dto.admin;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

public record AdminReasonRequest(@NotBlank @Size(max = 512) String reason) {
}
