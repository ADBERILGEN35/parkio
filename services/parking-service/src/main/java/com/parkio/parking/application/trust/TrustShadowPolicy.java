package com.parkio.parking.application.trust;

import com.parkio.parking.trust.TrustPolicyConfig;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * The trust policy the trust shadow job writes, from {@code parkio.lifecycle.trust-shadow.policy-version}
 * (owner decision D-C2). {@code trust-policy-v1}, the default, counts every outcome row of a spot;
 * {@code trust-policy-v2} counts each spot once, by its latest evidence, and a moderator's rejection is
 * the last word of its spot. The claim looks for outcomes without a ledger row of this version, so a
 * switch makes the job evaluate every evidence outcome again under the new version; the rows of the other
 * version stay, and the snapshot is replaced by the new version's fold. Any other value stops the start.
 */
@Component
public class TrustShadowPolicy {

    private final String version;

    public TrustShadowPolicy(
            @Value("${parkio.lifecycle.trust-shadow.policy-version:trust-policy-v1}") String version) {
        if (!TrustPolicyConfig.isSupported(version)) {
            throw new IllegalStateException("parkio.lifecycle.trust-shadow.policy-version must be "
                    + TrustPolicyConfig.POLICY_VERSION + " or " + TrustPolicyConfig.POLICY_VERSION_V2
                    + ", not '" + version + "'");
        }
        this.version = version;
    }

    public String version() {
        return version;
    }
}
