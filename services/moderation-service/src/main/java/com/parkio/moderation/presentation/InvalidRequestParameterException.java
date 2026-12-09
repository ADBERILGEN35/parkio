package com.parkio.moderation.presentation;

/** A query parameter outside its allowed range; answered as 400 MALFORMED_REQUEST. */
public class InvalidRequestParameterException extends RuntimeException {

    public InvalidRequestParameterException(String message) {
        super(message);
    }
}
