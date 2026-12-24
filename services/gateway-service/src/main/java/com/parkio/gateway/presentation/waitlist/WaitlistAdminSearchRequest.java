package com.parkio.gateway.presentation.waitlist;

import jakarta.validation.constraints.Email;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

/** The address travels in the body: a URL ends up in access logs and browser histories. */
public record WaitlistAdminSearchRequest(
        @NotBlank @Email @Size(max = 254) String email) {
}
