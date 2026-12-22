package com.parkio.auth.presentation.dto.admin;

import com.parkio.auth.domain.RoleName;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;

public record AdminRoleChangeRequest(
        @NotNull RoleName role,
        @NotNull RoleAction action,
        @NotBlank @Size(max = 512) String reason) {

    public enum RoleAction {
        GRANT,
        REVOKE
    }
}
