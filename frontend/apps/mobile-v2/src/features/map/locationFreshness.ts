/** A fix older than this no longer describes where the user is ("near you"). */
export const LOCATION_FIX_CURRENT_MS = 10 * 60_000;

/** A map that stays open reads the position again once the last fix is older than this (MM-6). */
export const LOCATION_REREAD_AFTER_MS = 90_000;
