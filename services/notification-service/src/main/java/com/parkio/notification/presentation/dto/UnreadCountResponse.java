package com.parkio.notification.presentation.dto;

/** How many of the caller's notifications are unread (any status but READ), all of them. */
public record UnreadCountResponse(long count) {
}
