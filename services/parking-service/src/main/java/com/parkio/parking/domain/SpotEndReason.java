package com.parkio.parking.domain;

/**
 * Why a spot ended before its time, on top of its final status. The status names stay as they are:
 * installed apps cannot show a status they do not know.
 */
public enum SpotEndReason {
    /** The owner took the spot back; only the owner and moderators still see it. Its status is EXPIRED. */
    WITHDRAWN_BY_OWNER
}
