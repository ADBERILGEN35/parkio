package com.parkio.auth.infrastructure.security;

import com.parkio.auth.application.port.RefreshTokenSuccessors;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.util.Base64;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;

/**
 * HMAC-SHA256 of the presented token under a key derived from the access-token signing key with HKDF-SHA256
 * (RFC 5869, no salt, its own info label), so every instance derives the same successor and no further secret
 * has to be provisioned. Without the signing key the successor of a known token cannot be computed. After a
 * signing-key change a re-derived successor no longer matches the stored one, and the replay is treated as
 * reuse (it fails closed).
 */
@Component
public class HmacRefreshTokenSuccessors implements RefreshTokenSuccessors {

    private static final String ALGORITHM = "HmacSHA256";
    private static final byte[] LABEL = "parkio refresh successor v1".getBytes(StandardCharsets.US_ASCII);

    private final SecretKeySpec key;
    private final Base64.Encoder encoder = Base64.getUrlEncoder().withoutPadding();

    @Autowired
    public HmacRefreshTokenSuccessors(RsaKeyProvider keys) {
        this(keys.privateKey().getEncoded());
    }

    HmacRefreshTokenSuccessors(byte[] keyMaterial) {
        this.key = new SecretKeySpec(hkdf(keyMaterial, LABEL), ALGORITHM);
    }

    /** HKDF-SHA256 (RFC 5869) with an empty salt, 32 bytes of output: extract, then one expand block. */
    static byte[] hkdf(byte[] inputKeyMaterial, byte[] info) {
        try {
            Mac extract = Mac.getInstance(ALGORITHM);
            // An empty salt is HashLen zero bytes (RFC 5869, 2.2).
            extract.init(new SecretKeySpec(new byte[32], ALGORITHM));
            byte[] pseudoRandom = extract.doFinal(inputKeyMaterial);
            Mac expand = Mac.getInstance(ALGORITHM);
            expand.init(new SecretKeySpec(pseudoRandom, ALGORITHM));
            expand.update(info);
            expand.update((byte) 1);
            return expand.doFinal();
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("HmacSHA256 unavailable", e);
        }
    }

    @Override
    public String successorOf(String rawParentToken) {
        try {
            Mac mac = Mac.getInstance(ALGORITHM);
            mac.init(key);
            return encoder.encodeToString(mac.doFinal(rawParentToken.getBytes(StandardCharsets.UTF_8)));
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("HmacSHA256 unavailable", e);
        }
    }
}
