package com.parkio.parking.application.result;

import com.parkio.parking.domain.ParkingSpot;

/**
 * Result of a create-spot request: the spot of the submitted photo, and whether this request
 * created it ({@code false} when the owner had already made a spot from that photo).
 */
public record SpotSubmission(ParkingSpot spot, boolean created) {
}
