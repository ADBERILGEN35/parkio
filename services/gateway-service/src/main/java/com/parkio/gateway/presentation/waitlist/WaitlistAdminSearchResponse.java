package com.parkio.gateway.presentation.waitlist;

import com.parkio.gateway.application.waitlist.WaitlistAdminEntry;

/** {@code entry} is null when no entry of the list holds the address. */
public record WaitlistAdminSearchResponse(WaitlistAdminEntry entry) {
}
