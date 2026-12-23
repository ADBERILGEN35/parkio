package com.parkio.auth.domain.exception;

/**
 * Another request rotated the same refresh token at the same moment, and this one can not be given its successor.
 * Answered like every refused refresh, except that a browser keeps its refresh cookie: by then it may hold the one
 * the other request was given.
 */
public class RefreshRaceLostException extends AuthException {

    public RefreshRaceLostException() {
        super(AuthErrorCode.INVALID_REFRESH_TOKEN);
    }
}
