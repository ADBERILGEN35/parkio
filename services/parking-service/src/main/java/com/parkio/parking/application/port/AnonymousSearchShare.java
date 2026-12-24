package com.parkio.parking.application.port;

/** The part of the place provider's requests that searches without an account may use. */
public interface AnonymousSearchShare {

    /** Takes one request of the share; false when it is used up or the provider is taken by somebody else. */
    boolean take();
}
