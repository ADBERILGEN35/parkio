package com.parkio.auth.application.port;

/**
 * Derives the refresh token that replaces a presented one. Only the server can derive it, and it derives the
 * same value every time, so a rotated token replayed inside its grace window can be answered with the very
 * successor that was issued for it, although only hashes are stored.
 */
public interface RefreshTokenSuccessors {

    String successorOf(String rawParentToken);
}
