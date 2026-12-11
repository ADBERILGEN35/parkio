package com.parkio.parking.trust;

/**
 * What one evidence group contributes to a snapshot just before the next evidence of that group is
 * applied. Under {@code trust-policy-v2} the group is the spot (owner decision D-C2): its latest evidence
 * replaces the earlier ones, so the engine takes this contribution out before it adds the new one, and a
 * moderator's rejection closes the group, after which later evidence of the spot changes nothing.
 * {@code trust-policy-v1} counts every outcome on its own and always uses {@link #NONE}.
 *
 * @param signedWeight the group's contribution: positive evidence mass above zero, negative mass below
 * @param closed whether a moderator's rejection is the group's last word
 */
public record TrustGroupPrior(int signedWeight, boolean closed) {

    public static final TrustGroupPrior NONE = new TrustGroupPrior(0, false);
}
