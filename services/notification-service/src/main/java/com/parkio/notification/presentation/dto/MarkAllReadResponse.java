package com.parkio.notification.presentation.dto;

/** How many of the caller's notifications "mark all read" marked; 0 when all were read already. */
public record MarkAllReadResponse(int markedRead) {
}
